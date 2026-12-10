-- Kappiness CRM: tests for psychologist incentives (migration 20261207120000_psychologist_incentives.sql).
-- Owner: Aswathy.
--
-- RUN ONLY ON A DISPOSABLE DATABASE (fresh local stack, Supabase branch or in-memory PGlite). NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS: the production path from supabase/test-bootstrap/README.md, 202611210001, then 20261207120000.
-- Fixture sessions are inserted by the database owner with session_replication_role = replica (no booking
-- triggers), so only the incentive logic is under test. Later "corrections" are plain owner UPDATEs of sessions.status.
-- CLOCK: public.incentive_clinic_today() is redefined inside this transaction (rolled back at the end) so months of
-- 2027 can be closed; the date is set with pg_temp.today('YYYY-MM-DD').
-- CONCURRENCY: this suite runs in ONE session, so it proves which locks each function takes and in which order, not two
-- sessions racing. supabase/tests/psychologist_incentives_concurrency.mjs runs the real two-session race.
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- IDENTITIES  ...b1 admin A   ...b2 staff S (not admin)   ...b3 psychologist P1   ...b4 psychologist P2
--             ...b5 psychologist P3 (active)   ...b6 psychologist P4 (inactive, no activity)
-- COVERAGE
--   I0  scheme start 1 Dec 2026: earlier sessions count for nothing (target, F5/F10 numbering, rows); no overtime or
--       closing before it; 30 Nov 23:30 IST excluded, 1 Dec 00:15 IST included
--   I1  F5/F10 numbered per psychologist-client pair; other psychologists' sessions and clinic-wide totals ignored;
--       scheduled, missed and cancelled sessions not counted; an 11th session earns no second F10
--   I2  month boundary in the clinic timezone (31 Dec 23:30 IST vs 1 Jan 00:15 IST)
--   I3  110-session threshold: 109 -> 0, 110 -> Rs 5000
--   I4  overtime: Rs 250/hour, fractional hours, 0 removes, validation, admin only
--   I5  visibility: admin all, psychologist own only, non-admin staff nothing; no direct writes
--   I6  closing: admin only, ended months only, in order, snapshot equals live, duplicate close refused, snapshot frozen,
--       overtime locked, closing / snapshot / ledger rows append-only
--   I7  DUPLICATE PAYMENT: a paid F5 whose earlier session is corrected so a later session becomes the 5th -> no second F5
--   I8  MISSED PAYMENT: a session of a closed month completed late becomes the 5th -> +1 adjustment in the next open month
--   I9  REVERSAL: a paid F5 that is no longer reached -> -1 adjustment in the next open month; reached again later -> paid
--       once more; the ledger total never leaves 0..1 (direct owner insert refused)
--   I11 CLOSING ORDER: December is closable with nothing before it closed; January needs December; each later month needs
--       the previous one; a closing row before December cannot exist
--   I10 LOCKS: overtime saves, the overtime trigger and closing take the same month lock (and closing the clinic-wide
--       lock) before they check or write

BEGIN;

DO $$
BEGIN
  IF coalesce(current_setting('kappiness.test_env', true), '') <> 'disposable' THEN
    RAISE EXCEPTION 'Refusing to run: SET kappiness.test_env = ''disposable'' first, on a disposable database only.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_staff_members) THEN
    RAISE EXCEPTION 'Refusing to run: crm_staff_members already has rows, so this is not a disposable database.';
  END IF;
  IF to_regprocedure('public.close_incentive_month(date)') IS NULL OR to_regclass('public.psychologist_incentive_milestones') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261207120000 first.';
  END IF;
END
$$;

-- Test clock (owner only, inside this transaction; ROLLBACK restores the real function).
CREATE OR REPLACE FUNCTION public.incentive_clinic_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT coalesce(nullif(current_setting('inc.today', true), '')::date, (now() AT TIME ZONE public.clinic_timezone())::date);
$$;

/* ---------------------------------------------------------------------------------------------
   Helpers (session-temporary)
   --------------------------------------------------------------------------------------------- */
CREATE FUNCTION pg_temp.today(p text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('inc.today', p, true); $$;

CREATE FUNCTION pg_temp.expect_error(p_sql text, p_state text, p_label text, p_message text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  got text;
  msg text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS got = RETURNED_SQLSTATE, msg = MESSAGE_TEXT;
  END;
  IF got IS NULL THEN
    RAISE EXCEPTION 'FAIL %: expected SQLSTATE %, but the statement succeeded', p_label, p_state;
  END IF;
  IF got <> p_state THEN
    RAISE EXCEPTION 'FAIL %: expected SQLSTATE %, got % (%)', p_label, p_state, got, msg;
  END IF;
  IF p_message IS NOT NULL AND position(p_message IN msg) = 0 THEN
    RAISE EXCEPTION 'FAIL %: expected message containing "%", got "%"', p_label, p_message, msg;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.as_user(p_uid uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'email', 'inc-' || right(p_uid::text, 2) || '@test.invalid')::text, true);
END;
$$;

CREATE FUNCTION pg_temp.uid(p_key text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-b000-0000000000' || p_key)::uuid; $$;
CREATE FUNCTION pg_temp.pid(p_key text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-b100-0000000000' || p_key)::uuid; $$;
CREATE FUNCTION pg_temp.cid(p_key text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-b200-0000000000' || p_key)::uuid; $$;

-- A client of p_psych (owner fixture; triggers and FK checks off).
CREATE FUNCTION pg_temp.add_client(p_psych uuid, p_name text, p_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v uuid := coalesce(p_id, gen_random_uuid());
BEGIN
  INSERT INTO public.clients (id, lead_id, full_name, primary_psychologist_id) VALUES (v, gen_random_uuid(), p_name, p_psych);
  RETURN v;
END;
$$;

-- An appointment and its session (owner fixture). p_status is the session status.
CREATE FUNCTION pg_temp.add_session(p_psych uuid, p_client uuid, p_start timestamptz, p_status text DEFAULT 'Completed')
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v_appt uuid := gen_random_uuid();
  v_sess uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.appointments (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
  VALUES (v_appt, p_client, p_psych, 'Test', p_start, p_start + interval '50 minutes', p_start + interval '50 minutes', p_status);
  INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
  VALUES (v_sess, v_appt, p_client, p_psych, p_start, p_start + interval '50 minutes', p_status, 'Regular');
  RETURN v_sess;
END;
$$;

-- n completed sessions for p_psych, each with a new client (no F5/F10), every 3 hours from p_from.
CREATE FUNCTION pg_temp.add_bulk(p_psych uuid, p_from timestamptz, p_n integer)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  FOR i IN 0 .. p_n - 1 LOOP
    PERFORM pg_temp.add_session(p_psych, pg_temp.add_client(p_psych, 'Bulk ' || i), p_from + make_interval(hours => 3 * i));
  END LOOP;
END;
$$;

-- k completed sessions of one pair, one a day from p_first (IST date), at p_hour.
CREATE FUNCTION pg_temp.add_series(p_psych uuid, p_client uuid, p_first date, p_k integer, p_hour integer DEFAULT 10)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  FOR i IN 0 .. p_k - 1 LOOP
    PERFORM pg_temp.add_session(p_psych, p_client, pg_temp.ist((p_first + i)::text || ' ' || p_hour || ':00'));
  END LOOP;
END;
$$;

CREATE FUNCTION pg_temp.ist(p text) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
  SELECT (p::timestamp) AT TIME ZONE 'Asia/Kolkata'; $$;

-- Owner fixture step: change a session's status (and its appointment's), as a later correction would.
CREATE FUNCTION pg_temp.set_status(p_psych uuid, p_client uuid, p_start timestamptz, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_appt uuid;
BEGIN
  UPDATE public.sessions SET status = p_status
  WHERE psychologist_id = p_psych AND client_id = p_client AND starts_at = p_start
  RETURNING appointment_id INTO v_appt;
  IF v_appt IS NULL THEN
    RAISE EXCEPTION 'FIXTURE: no session % for that pair', p_start;
  END IF;
  UPDATE public.appointments SET status = p_status WHERE id = v_appt;
END;
$$;

-- One row as the current caller (NULL when not visible / no activity).
CREATE FUNCTION pg_temp.live(p_psych uuid, p_month date) RETURNS public.psychologist_incentive_live LANGUAGE sql STABLE AS $$
  SELECT * FROM public.psychologist_incentive_live WHERE psychologist_id = p_psych AND month = p_month; $$;
CREATE FUNCTION pg_temp.months(p_psych uuid, p_month date) RETURNS public.psychologist_incentive_months LANGUAGE sql STABLE AS $$
  SELECT * FROM public.psychologist_incentive_months WHERE psychologist_id = p_psych AND month = p_month; $$;
-- Ledger total for a pair and milestone (owner).
CREATE FUNCTION pg_temp.net(p_psych uuid, p_client uuid, p_milestone integer) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(delta), 0)::integer FROM public.psychologist_incentive_milestones
  WHERE psychologist_id = p_psych AND client_id = p_client AND milestone = p_milestone; $$;
-- Whether this backend holds the advisory lock (classid, objid). PGlite (single backend) reports pid NULL.
CREATE FUNCTION pg_temp.holds(p_class integer, p_obj integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND (pid = pg_backend_pid() OR pid IS NULL) AND granted
                 AND classid::bigint = p_class AND objid::bigint = p_obj); $$;
CREATE FUNCTION pg_temp.month_key(p date) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT extract(year FROM p)::integer * 12 + extract(month FROM p)::integer - 1; $$;

CREATE FUNCTION pg_temp.check(p_ok boolean, p_label text, p_detail text DEFAULT '') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL %: %', p_label, p_detail;
  END IF;
END;
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (owner)
   --------------------------------------------------------------------------------------------- */
INSERT INTO auth.users (id, email, aud, role) VALUES
  (pg_temp.uid('b1'), 'inc-b1@test.invalid', 'authenticated', 'authenticated'),
  (pg_temp.uid('b2'), 'inc-b2@test.invalid', 'authenticated', 'authenticated'),
  (pg_temp.uid('b3'), 'inc-b3@test.invalid', 'authenticated', 'authenticated'),
  (pg_temp.uid('b4'), 'inc-b4@test.invalid', 'authenticated', 'authenticated'),
  (pg_temp.uid('b5'), 'inc-b5@test.invalid', 'authenticated', 'authenticated'),
  (pg_temp.uid('b6'), 'inc-b6@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  (pg_temp.uid('b1'), 'admin', true),
  (pg_temp.uid('b2'), 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  (pg_temp.pid('01'), 'Inc P1', NULL, true, pg_temp.uid('b3')),
  (pg_temp.pid('02'), 'Inc P2', NULL, true, pg_temp.uid('b4')),
  (pg_temp.pid('03'), 'Inc P3', NULL, true, pg_temp.uid('b5')),
  (pg_temp.pid('04'), 'Inc P4', NULL, false, pg_temp.uid('b6'));

SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  p1 uuid := pg_temp.pid('01');
  p2 uuid := pg_temp.pid('02');
  p3 uuid := pg_temp.pid('03');
  c1 uuid := pg_temp.add_client(p1, 'C1', pg_temp.cid('01'));
  c2 uuid := pg_temp.add_client(p1, 'C2', pg_temp.cid('02'));
  c3 uuid := pg_temp.add_client(p1, 'C3', pg_temp.cid('03'));
  c4 uuid := pg_temp.add_client(p1, 'C4', pg_temp.cid('04'));
  c5 uuid := pg_temp.add_client(p1, 'C5', pg_temp.cid('05'));
  c6 uuid := pg_temp.add_client(p1, 'C6', pg_temp.cid('06'));
  c7 uuid := pg_temp.add_client(p1, 'C7', pg_temp.cid('07'));
BEGIN
  -- I0: before the scheme. P2 110 completed in November 2026; C1 with P1: 8 in November plus 30 Nov 23:30 IST.
  PERFORM pg_temp.add_bulk(p2, pg_temp.ist('2026-11-01 08:00'), 110);
  PERFORM pg_temp.add_series(p1, c1, date '2026-11-01', 8);
  PERFORM pg_temp.add_session(p1, c1, pg_temp.ist('2026-11-30 23:30'));
  -- C1 with P1 from the scheme start: 1 Dec 00:15 IST (scheme session 1), 2-5 Dec (2..5) -> F5 in December only.
  PERFORM pg_temp.add_session(p1, c1, pg_temp.ist('2026-12-01 00:15'));
  PERFORM pg_temp.add_series(p1, c1, date '2026-12-02', 4);

  -- I1: C2 with P1: 9 completed 10-18 Dec (F5 on 14 Dec) with missed / cancelled / scheduled ones in between,
  -- the 10th on 10 Jan (F10), an 11th on 11 Jan (nothing more).
  PERFORM pg_temp.add_series(p1, c2, date '2026-12-10', 9, 12);
  PERFORM pg_temp.add_session(p1, c2, pg_temp.ist('2026-12-19 12:00'), 'Missed');
  PERFORM pg_temp.add_session(p1, c2, pg_temp.ist('2026-12-20 12:00'), 'Cancelled');
  PERFORM pg_temp.add_session(p1, c2, pg_temp.ist('2027-01-05 12:00'), 'Scheduled');
  PERFORM pg_temp.add_session(p1, c2, pg_temp.ist('2027-01-10 12:00'));
  PERFORM pg_temp.add_session(p1, c2, pg_temp.ist('2027-01-11 12:00'));
  -- C1 with P2: 4 completed in January (C1 has 14 with P1), the 5th with P2 in February.
  PERFORM pg_temp.add_series(p2, c1, date '2027-01-12', 4, 11);
  PERFORM pg_temp.add_session(p2, c1, pg_temp.ist('2027-02-03 11:00'));

  -- I2: C3 with P1: 4 in December, the 5th at 23:30 IST on 31 Dec (December). C4: 4 in December, the 5th at
  -- 00:15 IST on 1 Jan (= 18:45 UTC on 31 Dec) -> January.
  PERFORM pg_temp.add_series(p1, c3, date '2026-12-21', 4, 15);
  PERFORM pg_temp.add_session(p1, c3, pg_temp.ist('2026-12-31 23:30'));
  PERFORM pg_temp.add_series(p1, c4, date '2026-12-21', 4, 16);
  PERFORM pg_temp.add_session(p1, c4, pg_temp.ist('2027-01-01 00:15'));

  -- I7: C5 with P1: 5 completed 20-24 Dec (F5, paid when December closes) and a 6th on 20 Jan.
  PERFORM pg_temp.add_series(p1, c5, date '2026-12-20', 5, 17);
  PERFORM pg_temp.add_session(p1, c5, pg_temp.ist('2027-01-20 17:00'));
  -- I8: C6 with P1: 4 completed 26-29 Dec; 30 Dec still Scheduled (attendance not recorded before the close).
  PERFORM pg_temp.add_series(p1, c6, date '2026-12-26', 4, 18);
  PERFORM pg_temp.add_session(p1, c6, pg_temp.ist('2026-12-30 18:00'), 'Scheduled');
  -- I9: C7 with P1: 5 completed 6-10 Dec (F5, paid in December); a session on 15 Mar re-reaches the 5th later.
  PERFORM pg_temp.add_series(p1, c7, date '2026-12-06', 5, 19);
  PERFORM pg_temp.add_session(p1, c7, pg_temp.ist('2027-03-15 19:00'));

  -- I3: February. P1 109 completed (new clients), P3 110.
  PERFORM pg_temp.add_bulk(p1, pg_temp.ist('2027-02-01 06:00'), 109);
  PERFORM pg_temp.add_bulk(p3, pg_temp.ist('2027-02-01 06:00'), 110);
END
$$;
SET LOCAL session_replication_role = origin;
SELECT pg_temp.today('2027-06-15');

/* ---------------------------------------------------------------------------------------------
   I0-I3. Calculation (as admin)
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  p1 uuid := pg_temp.pid('01');
  p2 uuid := pg_temp.pid('02');
  r public.psychologist_incentive_live;
BEGIN
  -- I0 scheme start
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_live WHERE month < '2026-12-01')
    AND NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_months WHERE month < '2026-12-01')
    AND NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_sessions WHERE starts_at < pg_temp.ist('2026-12-01 00:00')),
    'I0 nothing before December 2026');
  PERFORM pg_temp.check((SELECT seq FROM public.psychologist_incentive_sessions WHERE psychologist_id = p1
      AND client_id = pg_temp.cid('01') AND starts_at = pg_temp.ist('2026-12-01 00:15')) = 1,
    'I0 1 Dec 00:15 IST is session 1 of the scheme (November sessions not numbered)');
  PERFORM pg_temp.check(pg_temp.live(p2, '2026-11-01') IS NULL, 'I0 November target not counted');

  -- I1/I2 December P1: C1 5 + C2 9 + C3 5 + C4 4 + C5 5 + C6 4 + C7 5 = 37; F5 = C1, C2, C3, C5, C7; no F10 for C1
  -- although C1 has 14 completed sessions with P1 in total.
  r := pg_temp.live(p1, '2026-12-01');
  PERFORM pg_temp.check(r.completed_sessions = 37 AND r.f5_clients = 5 AND r.f5_amount = 250 AND r.f10_clients = 0
    AND r.f5_adjustment = 0 AND r.adjustment_amount = 0 AND r.total_amount = 250, 'I1/I2 December P1', row_to_json(r)::text);
  -- January P1: C2 10th + 11th, C4 5th (00:15 IST 1 Jan), C5 6th = 4 completed; F5 C4, F10 C2 (once)
  r := pg_temp.live(p1, '2027-01-01');
  PERFORM pg_temp.check(r.completed_sessions = 4 AND r.f5_clients = 1 AND r.f10_clients = 1 AND r.total_amount = 150,
    'I1/I2 January P1', row_to_json(r)::text);
  -- P2: C1 has 14 with P1 but only 4 with P2 in January -> no F5; the 5th with P2 in February -> F5
  r := pg_temp.live(p2, '2027-01-01');
  PERFORM pg_temp.check(r.completed_sessions = 4 AND r.f5_clients = 0, 'I1 January P2 ignores P1 sessions', row_to_json(r)::text);
  r := pg_temp.live(p2, '2027-02-01');
  PERFORM pg_temp.check(r.completed_sessions = 1 AND r.f5_clients = 1 AND r.f5_amount = 50, 'I1 February P2 own 5th', row_to_json(r)::text);

  -- I3 threshold
  r := pg_temp.live(p1, '2027-02-01');
  PERFORM pg_temp.check(r.completed_sessions = 109 AND NOT r.goal_met AND r.base_amount = 0, 'I3 109 sessions', row_to_json(r)::text);
  r := pg_temp.live(pg_temp.pid('03'), '2027-02-01');
  PERFORM pg_temp.check(r.completed_sessions = 110 AND r.goal_met AND r.base_amount = 5000 AND r.total_amount = 5000,
    'I3 110 sessions', row_to_json(r)::text);
END
$$;

/* ---------------------------------------------------------------------------------------------
   I4. Overtime
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  p1 uuid := pg_temp.pid('01');
  r public.psychologist_incentive_live;
  o public.psychologist_overtime_entries;
BEGIN
  o := public.set_psychologist_overtime(p1, '2027-02-15', 2.5, '  Weekend camp  ');
  PERFORM pg_temp.check(o.month = '2027-02-01' AND o.hours = 2.5 AND o.note = 'Weekend camp' AND o.updated_by = pg_temp.uid('b1'),
    'I4 entry saved on the first of the month', row_to_json(o)::text);
  r := pg_temp.live(p1, '2027-02-01');
  PERFORM pg_temp.check(r.overtime_hours = 2.5 AND r.overtime_amount = 625 AND r.total_amount = 625, 'I4 2.5 h = 625', row_to_json(r)::text);
  o := public.set_psychologist_overtime(p1, '2027-02-01', 4, NULL);
  r := pg_temp.live(p1, '2027-02-01');
  PERFORM pg_temp.check(r.overtime_amount = 1000 AND (SELECT count(*) FROM public.psychologist_overtime_entries WHERE psychologist_id = p1) = 1,
    'I4 update replaces (one row per month)', row_to_json(r)::text);
  PERFORM public.set_psychologist_overtime(pg_temp.pid('03'), '2027-03-01', 1.25, NULL);
  r := pg_temp.live(pg_temp.pid('03'), '2027-03-01');
  PERFORM pg_temp.check(r.completed_sessions = 0 AND r.overtime_amount = 312.5 AND r.total_amount = 312.5, 'I4 overtime only', row_to_json(r)::text);
  PERFORM public.set_psychologist_overtime(pg_temp.pid('03'), '2027-03-01', 0, NULL);
  PERFORM pg_temp.check(pg_temp.live(pg_temp.pid('03'), '2027-03-01') IS NULL, 'I4 zero removes the entry');

  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, -1, NULL)', p1, '2027-02-01'), '22023', 'I4 negative');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 300.5, NULL)', p1, '2027-02-01'), '22023', 'I4 > 300');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 1.255, NULL)', p1, '2027-02-01'), '22023', 'I4 3 decimals');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 1, NULL)', p1, '2027-07-01'), '22023', 'I4 future month');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 1, NULL)', p1, '2026-11-01'), '22023',
    'I0 overtime before the scheme', 'scheme starts in December 2026');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 1, NULL)', gen_random_uuid(), '2027-02-01'), '22023', 'I4 unknown psychologist');
END
$$;

-- A future, open slot for the booking authorization checks below.
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT pg_temp.pid('01'), day_of_week, '09:00', '17:00', true
FROM generate_series(1, 7) AS day_of_week
ON CONFLICT (psychologist_id, day_of_week)
DO UPDATE SET start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, is_active = true;

/* ---------------------------------------------------------------------------------------------
   I5. Visibility and write access
   --------------------------------------------------------------------------------------------- */
SELECT pg_temp.as_user(pg_temp.uid('b3'));
DO $$
BEGIN
  PERFORM pg_temp.check((SELECT count(DISTINCT psychologist_id) FROM public.psychologist_incentive_live) = 1
    AND (SELECT bool_and(psychologist_id = pg_temp.pid('01')) FROM public.psychologist_incentive_months)
    AND (SELECT bool_and(psychologist_id = pg_temp.pid('01')) FROM public.psychologist_incentive_sessions)
    AND (SELECT bool_and(psychologist_id = pg_temp.pid('01')) FROM public.psychologist_incentive_milestones_due), 'I5 P1 sees only own rows');
  PERFORM pg_temp.check((SELECT f10_clients FROM pg_temp.live(pg_temp.pid('01'), '2027-01-01')) = 1
    AND (SELECT completed_sessions FROM pg_temp.live(pg_temp.pid('01'), '2026-12-01')) = 37, 'I5 P1 own figures match admin view');
  PERFORM pg_temp.check((SELECT count(*) FROM public.psychologist_overtime_entries WHERE psychologist_id <> pg_temp.pid('01')) = 0,
    'I5 P1 no other overtime');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 9, NULL)', pg_temp.pid('01'), '2027-02-01'), '42501', 'I5 P1 overtime');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2026-12-01'')', '42501', 'I5 P1 close');
  PERFORM pg_temp.expect_error(format('INSERT INTO public.psychologist_overtime_entries (psychologist_id, month, hours) VALUES (%L, %L, 9)',
    pg_temp.pid('01'), '2027-01-01'), '42501', 'I5 P1 direct insert');
  PERFORM pg_temp.expect_error('SELECT public.incentive_clinic_today()', '42501', 'I5 clock not callable');
END
$$;
SELECT pg_temp.as_user(pg_temp.uid('b4'));
DO $$
BEGIN
  PERFORM pg_temp.check((SELECT bool_and(psychologist_id = pg_temp.pid('02')) FROM public.psychologist_incentive_live)
    AND (SELECT count(*) FROM public.psychologist_overtime_entries) = 0, 'I5 P2 sees only own rows');
END
$$;
SELECT pg_temp.as_user(pg_temp.uid('b2'));
DO $$
BEGIN
  PERFORM pg_temp.check((SELECT count(*) FROM public.psychologist_incentive_live) = 0
    AND (SELECT count(*) FROM public.psychologist_incentive_months) = 0
    AND (SELECT count(*) FROM public.psychologist_incentive_sessions) = 0
    AND (SELECT count(*) FROM public.psychologist_incentive_milestones_due) = 0
    AND (SELECT count(*) FROM public.psychologist_overtime_entries) = 0, 'I5 staff sees nothing');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 9, NULL)', pg_temp.pid('01'), '2027-02-01'), '42501', 'I5 staff overtime');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2026-12-01'')', '42501', 'I5 staff close');
END
$$;
SELECT pg_temp.as_user(pg_temp.uid('b6'));
DO $$
BEGIN
  PERFORM pg_temp.check((SELECT count(*) FROM public.psychologist_incentive_months) = 0, 'I5 inactive psychologist sees nothing');
END
$$;
DO $$
DECLARE
  v_client uuid := pg_temp.cid('01');
  v_psych uuid := pg_temp.pid('01');
  v_service uuid;
  v_start timestamptz;
BEGIN
  SELECT id INTO v_service FROM public.services WHERE is_active ORDER BY name LIMIT 1;
  PERFORM pg_temp.check(v_service IS NOT NULL, 'I5 active booking service fixture');
  v_start := (
    ((now() AT TIME ZONE public.clinic_timezone())::date + 3650)::timestamp + time '11:00'
  ) AT TIME ZONE public.clinic_timezone();

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.uid('b3'), 'role', 'authenticated')::text, true);
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)',
    v_client, v_psych, v_service, v_start), '42501', 'I5 psychologist cannot book own appointment');

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.uid('b2'), 'role', 'authenticated')::text, true);
  PERFORM public.book_appointment(v_client, v_psych, v_service, v_start);
  PERFORM pg_temp.check(EXISTS (SELECT 1 FROM public.appointments WHERE client_id = v_client AND starts_at = v_start),
    'I5 active staff can book');

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', pg_temp.uid('b1'), 'role', 'authenticated')::text, true);
  PERFORM public.book_appointment(v_client, v_psych, v_service, v_start + interval '2 hours');
  PERFORM pg_temp.check(EXISTS (
      SELECT 1 FROM public.appointments
      WHERE client_id = v_client AND starts_at = v_start + interval '2 hours'),
    'I5 active admin can book');
END
$$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect_error('SELECT * FROM public.psychologist_incentive_months', '42501', 'I5 anon read');
RESET ROLE;

/* ---------------------------------------------------------------------------------------------
   I10. Locks (single session: which locks, and taken before the checks)
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  k integer := pg_temp.month_key('2027-04-01');
  had_month boolean;
  had_close boolean;
BEGIN
  PERFORM pg_temp.check(NOT pg_temp.holds(726001, k), 'I10 no April lock at the start');
  -- An aborted subtransaction releases its locks, so each call is checked on its own.
  BEGIN
    PERFORM public.set_psychologist_overtime(pg_temp.pid('01'), '2027-04-01', 1, NULL);
    had_month := pg_temp.holds(726001, k);
    RAISE EXCEPTION 'rollback-probe';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  PERFORM pg_temp.check(had_month AND NOT pg_temp.holds(726001, k), 'I10 overtime save takes the April month lock');
END
$$;
RESET ROLE;
DO $$
DECLARE
  v text;
BEGIN
  -- Lock before check, in the function bodies (the order cannot be observed in one session).
  SELECT prosrc INTO v FROM pg_proc WHERE oid = 'public.set_psychologist_overtime(uuid, date, numeric, text)'::regprocedure;
  PERFORM pg_temp.check(position('_incentive_month_lock(v_month)' IN v) > 0
    AND position('_incentive_month_lock(v_month)' IN v) < position('FROM public.incentive_month_closings' IN v),
    'I10 overtime: month lock before the closed check');
  SELECT prosrc INTO v FROM pg_proc WHERE oid = 'public.close_incentive_month(date)'::regprocedure;
  PERFORM pg_temp.check(position('pg_advisory_xact_lock(726002, 0)' IN v) > 0
    AND position('_incentive_month_lock(v_month)' IN v) > 0
    AND position('_incentive_month_lock(v_month)' IN v) < position('FROM public.incentive_month_closings' IN v),
    'I10 close: clinic lock and month lock before the closed check');
  SELECT prosrc INTO v FROM pg_proc WHERE oid = 'public.psychologist_overtime_guard_closed()'::regprocedure;
  PERFORM pg_temp.check(position('_incentive_month_lock' IN v) > 0
    AND position('_incentive_month_lock' IN v) < position('FROM public.incentive_month_closings' IN v),
    'I10 overtime trigger: month lock before the closed check');
  SELECT prosrc INTO v FROM pg_proc WHERE oid = 'public.psychologist_incentive_session_guard()'::regprocedure;
  PERFORM pg_temp.check(
    position('_incentive_lock_session_months(NULL, NEW.starts_at)' IN v) > 0
      AND position('_incentive_lock_session_months(NULL, NEW.starts_at)' IN v) < position('FROM public.incentive_month_closings' IN v)
      AND position('_incentive_lock_session_months(OLD.starts_at, NEW.starts_at)' IN v) > 0
      AND position('FROM public.incentive_month_closings' IN substring(v FROM position('_incentive_lock_session_months(OLD.starts_at, NEW.starts_at)' IN v))) > 0,
    'I10 session insert and update triggers: month locks before closed-month checks');
END
$$;
-- The owner path (trigger) takes the lock too.
DO $$
DECLARE
  k integer := pg_temp.month_key('2027-05-01');
  had boolean;
BEGIN
  BEGIN
    INSERT INTO public.psychologist_overtime_entries (psychologist_id, month, hours) VALUES (pg_temp.pid('02'), '2027-05-01', 1);
    had := pg_temp.holds(726001, k);
    RAISE EXCEPTION 'rollback-probe';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  PERFORM pg_temp.check(had, 'I10 overtime trigger takes the month lock on a direct write');
END
$$;

/* ---------------------------------------------------------------------------------------------
   I6. Closing December
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  n integer;
  had boolean;
  s public.psychologist_incentive_snapshots;
  m public.psychologist_incentive_months;
BEGIN
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2026-11-01'')', '22023', 'I0 close before the scheme', 'scheme starts');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-06-01'')', '22023', 'I6 current month', 'after it has ended');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-08-01'')', '22023', 'I6 future month');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-01-01'')', 'P0001', 'I6 in order', 'Close December 2026 first');
  -- I11 start boundary: nothing is closed, no month before December exists, and December is the first open month.
  PERFORM pg_temp.check((SELECT count(*) FROM public.incentive_month_closings) = 0
    AND public.incentive_first_open_month() = '2026-12-01', 'I11 December is the first open month with nothing closed');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-03-01'')', 'P0001', 'I11 March before December', 'Close December 2026 first');

  -- The Scheduled session inside December blocks closing, while a Scheduled session in January does not.
  PERFORM pg_temp.check(EXISTS (
      SELECT 1 FROM public.sessions
      WHERE client_id = pg_temp.cid('06') AND starts_at = pg_temp.ist('2026-12-30 18:00') AND status = 'Scheduled')
    AND EXISTS (
      SELECT 1 FROM public.sessions
      WHERE client_id = pg_temp.cid('02') AND starts_at = pg_temp.ist('2027-01-05 12:00') AND status = 'Scheduled'),
    'I6 Scheduled sessions exist in December and January');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2026-12-01'')', 'P0001',
    'I6 Scheduled session blocks December close', 'attendance must be recorded');
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.incentive_month_closings WHERE month = '2026-12-01')
    AND NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_snapshots WHERE month = '2026-12-01'),
    'I6 refused close wrote no closing or snapshot');
  PERFORM pg_temp.set_status(p1, pg_temp.cid('06'), pg_temp.ist('2026-12-30 18:00'), 'Missed');
  PERFORM pg_temp.check(EXISTS (
      SELECT 1 FROM public.sessions
      WHERE client_id = pg_temp.cid('06') AND starts_at = pg_temp.ist('2026-12-30 18:00') AND status = 'Missed'),
    'I6 attendance resolution records Missed');

  n := public.close_incentive_month('2026-12-20');
  had := pg_temp.holds(726001, pg_temp.month_key('2026-12-01')) AND pg_temp.holds(726002, 0);
  PERFORM pg_temp.check(had, 'I10 close holds the December month lock and the clinic-wide lock');
  -- P1, P2, P3 (active; P2 and P3 with zeros); not P4 (inactive, no activity)
  PERFORM pg_temp.check(n = 3, 'I6 three snapshots', n::text);
  SELECT * INTO s FROM public.psychologist_incentive_snapshots WHERE psychologist_id = pg_temp.pid('01') AND month = '2026-12-01';
  PERFORM pg_temp.check(s.completed_sessions = 37 AND s.f5_clients = 5 AND s.f5_amount = 250 AND s.total_amount = 250
    AND s.psychologist_name = 'Inc P1' AND (s.rates ->> 'scheme_start') = '2026-12-01' AND (s.rates ->> 'goal_sessions')::integer = 110,
    'I6 snapshot equals live', row_to_json(s)::text);
  PERFORM pg_temp.check((SELECT count(*) FROM public.psychologist_incentive_milestones WHERE month = '2026-12-01') = 5
    AND (SELECT bool_and(delta = 1 AND NOT is_adjustment AND milestone = 5 AND amount = 50)
         FROM public.psychologist_incentive_milestones WHERE month = '2026-12-01'), 'I6 ledger: the five December F5s');
  m := pg_temp.months(pg_temp.pid('01'), '2026-12-01');
  PERFORM pg_temp.check(m.is_closed AND m.total_amount = 250, 'I6 months view shows the snapshot', row_to_json(m)::text);
  PERFORM pg_temp.check((SELECT count(*) FROM public.psychologist_incentive_months WHERE month = '2026-12-01') = 3,
    'I6 no live duplicate for a closed month');

  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2026-12-01'')', 'P0001', 'I6 duplicate close', 'already closed');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2026-12-31'')', 'P0001', 'I6 duplicate close (other day)', 'already closed');
  PERFORM pg_temp.expect_error(format('SELECT public.set_psychologist_overtime(%L, %L, 9, NULL)', pg_temp.pid('01'), '2026-12-01'),
    'P0001', 'I6 overtime locked', 'closed');
  PERFORM pg_temp.expect_error('UPDATE public.psychologist_incentive_snapshots SET total_amount = 1', '42501', 'I6 admin direct update');
  PERFORM pg_temp.expect_error('DELETE FROM public.psychologist_incentive_milestones', '42501', 'I6 admin direct ledger delete');
END
$$;
RESET ROLE;

-- Corrections after December was closed (owner, as attendance / data fixes would be):
--   I7 C5's 21 Dec session was not attended after all -> its 20 Jan session is now its 5th.
--   I8 C6's 30 Dec session is marked attended late -> it is C6's 5th, in closed December.
SELECT pg_temp.set_status(pg_temp.pid('01'), pg_temp.cid('05'), pg_temp.ist('2026-12-21 17:00'), 'Missed');
SELECT pg_temp.set_status(pg_temp.pid('01'), pg_temp.cid('06'), pg_temp.ist('2026-12-30 18:00'), 'Completed');
-- The January Scheduled fixture proved it does not block December; resolve it before January is closed.
SELECT pg_temp.set_status(pg_temp.pid('01'), pg_temp.cid('02'), pg_temp.ist('2027-01-05 12:00'), 'Missed');
SELECT pg_temp.expect_error('UPDATE public.psychologist_incentive_snapshots SET total_amount = 1', 'P0001', 'I6 owner update snapshot', 'final');
SELECT pg_temp.expect_error('DELETE FROM public.psychologist_incentive_milestones', 'P0001', 'I6 owner delete ledger', 'final');
SELECT pg_temp.expect_error('TRUNCATE public.psychologist_incentive_milestones', 'P0001', 'I6 owner truncate ledger', 'final');
SELECT pg_temp.expect_error('DELETE FROM public.incentive_month_closings', 'P0001', 'I6 owner delete closing', 'final');
SELECT pg_temp.expect_error('INSERT INTO public.incentive_month_closings (month) VALUES (''2026-11-01'')', '23514', 'I11 no closing row before the scheme start');
SELECT pg_temp.expect_error(format('INSERT INTO public.psychologist_overtime_entries (psychologist_id, month, hours) VALUES (%L, %L, 1)',
  pg_temp.pid('02'), '2026-12-01'), 'P0001', 'I6 owner overtime insert into closed month', 'closed');

SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  r public.psychologist_incentive_live;
  s public.psychologist_incentive_snapshots;
BEGIN
  -- Closed December unchanged (live December would now be 37 - 1 + 1 = 37 too, so compare the snapshot itself).
  SELECT * INTO s FROM public.psychologist_incentive_snapshots WHERE psychologist_id = pg_temp.pid('01') AND month = '2026-12-01';
  PERFORM pg_temp.check(s.f5_clients = 5 AND s.total_amount = 250, 'I6 closed December snapshot unchanged', row_to_json(s)::text);
  -- I7: no second F5 for C5 (its January session is now the 5th, but its F5 was paid in December)
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_milestones_due WHERE client_id = pg_temp.cid('05')),
    'I7 nothing due for C5');
  -- I8: C6's F5 reached in closed December, unpaid -> +1 adjustment in January (the first open month)
  PERFORM pg_temp.check((SELECT pay_month = '2027-01-01' AND is_adjustment AND due = 1 AND reached_month = '2026-12-01'
                         FROM public.psychologist_incentive_milestones_due WHERE client_id = pg_temp.cid('06')), 'I8 C6 due in January as adjustment');
  r := pg_temp.live(pg_temp.pid('01'), '2027-01-01');
  PERFORM pg_temp.check(r.completed_sessions = 4 AND r.f5_clients = 1 AND r.f10_clients = 1 AND r.f5_adjustment = 1
    AND r.adjustment_amount = 50 AND r.total_amount = 200, 'I7/I8 January P1: F5 C4, F10 C2, +1 adjustment C6, nothing for C5', row_to_json(r)::text);

  PERFORM pg_temp.check(public.incentive_first_open_month() = '2027-01-01', 'I11 after December, January is the first open month');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-02-01'')', 'P0001', 'I11 February before January', 'Close January 2027 first');
  PERFORM public.close_incentive_month('2027-01-01');
  PERFORM pg_temp.check(pg_temp.net(pg_temp.pid('01'), pg_temp.cid('05'), 5) = 1
    AND (SELECT count(*) FROM public.psychologist_incentive_milestones WHERE client_id = pg_temp.cid('05')) = 1, 'I7 C5 F5 paid exactly once');
  PERFORM pg_temp.check((SELECT is_adjustment AND delta = 1 AND amount = 50 AND session_starts_at = pg_temp.ist('2026-12-30 18:00')
                         FROM public.psychologist_incentive_milestones WHERE client_id = pg_temp.cid('06') AND month = '2027-01-01'),
    'I8 C6 adjustment recorded in January');
  PERFORM pg_temp.check((SELECT f5_adjustment = 1 AND adjustment_amount = 50 AND total_amount = 200
                         FROM public.psychologist_incentive_snapshots WHERE psychologist_id = pg_temp.pid('01') AND month = '2027-01-01'),
    'I8 January snapshot carries the adjustment');
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_milestones_due WHERE client_id IN (pg_temp.cid('05'), pg_temp.cid('06'))),
    'I7/I8 nothing more due');
END
$$;
RESET ROLE;

-- I9: after January is closed, C7's 7 Dec session is found not to have happened -> only 4 sessions until 15 Mar.
SELECT pg_temp.set_status(pg_temp.pid('01'), pg_temp.cid('07'), pg_temp.ist('2026-12-07 19:00'), 'Cancelled');
-- ...and C2's F10 cannot be paid twice by a direct owner write.
SELECT pg_temp.expect_error(format(
  'INSERT INTO public.psychologist_incentive_milestones (month, psychologist_id, client_id, milestone, delta, is_adjustment, amount) VALUES (%L, %L, %L, 10, 1, true, 100)',
  '2026-12-01', pg_temp.pid('01'), pg_temp.cid('02')), 'P0001', 'I9 ledger refuses a second F10 payment', 'already paid');

SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  r public.psychologist_incentive_live;
BEGIN
  -- 15 Mar is now C7's 5th session (open March): the paid F5 is still "reached", so nothing is due.
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_milestones_due WHERE client_id = pg_temp.cid('07')),
    'I9 C7 still reached (15 Mar is the 5th): nothing due');
  -- Remove the 15 Mar session too: C7 has 4 -> the paid F5 is reversed in February (first open month).
END
$$;
RESET ROLE;
SELECT pg_temp.set_status(pg_temp.pid('01'), pg_temp.cid('07'), pg_temp.ist('2027-03-15 19:00'), 'Cancelled');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  r public.psychologist_incentive_live;
BEGIN
  PERFORM pg_temp.check((SELECT due = -1 AND is_adjustment AND pay_month = '2027-02-01' FROM public.psychologist_incentive_milestones_due
                         WHERE client_id = pg_temp.cid('07')), 'I9 C7 reversal due in February');
  r := pg_temp.live(pg_temp.pid('01'), '2027-02-01');
  PERFORM pg_temp.check(r.completed_sessions = 109 AND r.f5_adjustment = -1 AND r.adjustment_amount = -50 AND r.overtime_amount = 1000
    AND r.total_amount = 950, 'I9 February P1: -Rs 50 adjustment', row_to_json(r)::text);
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-03-01'')', 'P0001', 'I11 March before February', 'Close February 2027 first');
  PERFORM public.close_incentive_month('2027-02-01');
  PERFORM pg_temp.check(pg_temp.net(pg_temp.pid('01'), pg_temp.cid('07'), 5) = 0
    AND (SELECT delta = -1 AND amount = -50 AND session_id IS NULL FROM public.psychologist_incentive_milestones
         WHERE client_id = pg_temp.cid('07') AND month = '2027-02-01'), 'I9 reversal recorded in February');
  PERFORM pg_temp.check((SELECT total_amount = 5000 AND goal_met FROM public.psychologist_incentive_snapshots
                         WHERE psychologist_id = pg_temp.pid('03') AND month = '2027-02-01'), 'I3 February snapshot P3 Rs 5000');
END
$$;
RESET ROLE;
-- C7 attends again on 15 Mar after all: the 5th is reached in open March -> a normal F5 there; paid once more in total.
SELECT pg_temp.set_status(pg_temp.pid('01'), pg_temp.cid('07'), pg_temp.ist('2027-03-15 19:00'), 'Completed');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(pg_temp.uid('b1'));
DO $$
DECLARE
  r public.psychologist_incentive_live;
BEGIN
  r := pg_temp.live(pg_temp.pid('01'), '2027-03-01');
  PERFORM pg_temp.check(r.completed_sessions = 1 AND r.f5_clients = 1 AND r.f5_adjustment = 0 AND r.total_amount = 50,
    'I9 March P1: C7 reached again, normal F5', row_to_json(r)::text);
  PERFORM public.close_incentive_month('2027-03-01');
  PERFORM pg_temp.check(public.incentive_first_open_month() = '2027-04-01'
    AND (SELECT array_agg(month ORDER BY month) FROM public.incentive_month_closings)
        = ARRAY['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01']::date[], 'I11 months closed in order, April next');
  PERFORM pg_temp.expect_error('SELECT public.close_incentive_month(''2027-01-01'')', 'P0001', 'I11 re-close an earlier month', 'already closed');
  PERFORM pg_temp.check(pg_temp.net(pg_temp.pid('01'), pg_temp.cid('07'), 5) = 1, 'I9 C7 ledger total back to 1');
  PERFORM pg_temp.check(NOT EXISTS (
      SELECT 1 FROM public.psychologist_incentive_milestones GROUP BY psychologist_id, client_id, milestone
      HAVING sum(delta) NOT IN (0, 1)), 'I9 every ledger total is 0 or 1');
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.psychologist_incentive_milestones_due), 'I9 nothing left due');
  -- Ledger and snapshots agree for every closed month
  PERFORM pg_temp.check(NOT EXISTS (
      SELECT 1 FROM public.incentive_month_closings AS c
      WHERE (SELECT coalesce(sum(s.f5_amount + s.f10_amount + s.adjustment_amount), 0) FROM public.psychologist_incentive_snapshots AS s WHERE s.month = c.month)
         <> (SELECT coalesce(sum(m.amount), 0) FROM public.psychologist_incentive_milestones AS m WHERE m.month = c.month)),
    'I6 F5/F10 amounts in every snapshot equal the ledger');
END
$$;
SELECT pg_temp.as_user(pg_temp.uid('b3'));
DO $$
BEGIN
  PERFORM pg_temp.check((SELECT count(*) FROM public.psychologist_incentive_snapshots) = 4
    AND (SELECT bool_and(psychologist_id = pg_temp.pid('01')) FROM public.psychologist_incentive_milestones)
    AND (SELECT count(*) FROM public.psychologist_incentive_milestones) > 0, 'I5 P1 sees own snapshots and ledger only');
END
$$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE 'psychologist_incentives_test: all checks passed'; END $$;

ROLLBACK;
