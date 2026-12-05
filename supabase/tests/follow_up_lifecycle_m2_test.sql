-- Kappiness CRM: tests for follow-up lifecycle Milestone 2 part 1
-- (migration 20261206120000_follow_up_lifecycle_m2_part1.sql: a missed appointment reopens its recommendation).
-- Owner: Aswathy (client follow-up tracking).
--
-- RUN ONLY ON A DISPOSABLE DATABASE (fresh local stack, Supabase branch or in-memory PGlite). NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS: the production path from supabase/test-bootstrap/README.md, then 202611210001..05, 20261123161850,
--   20261123223548, 202611240001, 20261125120000, 20261205120000 and 20261206120000.
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- IDENTITIES  ...a1 staff S1   ...a2 staff S2   ...a3 psychologist P1   ...a4 psychologist P2   ...a5 signed-in non-member
-- COVERAGE
--   U0  catalog: sync replaced, trigger lists unchanged, no trigger on follow_ups / recommendations / decisions,
--       internals not callable, workflow function bodies unchanged, no unique index on follow_ups.appointment_id
--   U1  missed (requirement booked through the hold flow): recommendation reopened and logged once; missed appointment
--       keeps its recommendation_id; rebooking links the recommendation and creates reminders; a second miss repeats it
--   U2  missed on a recommendation booked directly (no follow-up row): reopened, bookable again with book_appointment
--   U3  idempotency: re-running the sync changes nothing and logs nothing; a manual full re-sync (owner only, never run
--       by the migration or triggers) would reconcile pre-existing missed data: documented, checked and rolled back
--   U4  only recommendations 'Scheduled' on THAT appointment change (other appointment, Completed, Dismissed, Open and
--       pre-existing missed rows untouched; no backfill)
--   U5  cancellation: unchanged (cancel_appointment reopens it; the sync writes no second reopen)
--   U6  reschedule keeps the recommendation Scheduled on the replacement; a later miss reopens it
--   U7  attended: recommendation row unchanged (Milestone 1 behaviour)
--   U8  permissions: own psychologist's miss reopens it; other psychologist / non-member refused, nothing changed;
--       the reopen log is visible to staff and the own psychologist only
--   U9  a "no follow-up needed" decision changes no follow-up or recommendation yet (no decision trigger in part 1)
--   U10 regression: an appointment without a recommendation missed / cancelled: no recommendation change, no log

BEGIN;

DO $$
BEGIN
  IF coalesce(current_setting('kappiness.test_env', true), '') <> 'disposable' THEN
    RAISE EXCEPTION 'Refusing to run: SET kappiness.test_env = ''disposable'' first, on a disposable database only.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_staff_members) THEN
    RAISE EXCEPTION 'Refusing to run: crm_staff_members already has rows, so this is not a disposable database.';
  END IF;
  IF to_regprocedure('public._sync_follow_ups_for_appointment(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261205120000 and 20261206120000 first.';
  END IF;
END
$$;

/* ---------------------------------------------------------------------------------------------
   Helpers (session-temporary)
   --------------------------------------------------------------------------------------------- */
CREATE FUNCTION pg_temp.expect_error(p_sql text, p_state text, p_label text)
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
END;
$$;

CREATE FUNCTION pg_temp.as_user(p_uid uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'email', 'm2-' || right(p_uid::text, 2) || '@test.invalid')::text, true);
END;
$$;

CREATE FUNCTION pg_temp.put(p_key text, p_value uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('m2.' || p_key, p_value::text, true); $$;
CREATE FUNCTION pg_temp.id(p_key text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('m2.' || p_key, true), '')::uuid; $$;

CREATE FUNCTION pg_temp.slot(p_days integer, p_hour integer)
RETURNS timestamptz
LANGUAGE sql
STABLE
AS $$
  SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + make_interval(days => p_days, hours => p_hour))
         AT TIME ZONE 'Asia/Kolkata';
$$;

-- Moves an active appointment into the past so attendance can be recorded (owner-only fixture step).
CREATE FUNCTION pg_temp.backdate(p_appointment uuid, p_hours_ago integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  UPDATE public.appointments
    SET starts_at = date_trunc('minute', now()) - make_interval(hours => p_hours_ago),
        ends_at = date_trunc('minute', now()) - make_interval(hours => p_hours_ago) + (ends_at - starts_at)
    WHERE id = p_appointment;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIXTURE: appointment % not found for backdate', p_appointment;
  END IF;
END;
$$;

-- Sariga's path, as the current user: create_follow_up -> propose_follow_up_slot -> confirm_follow_up_slot.
CREATE FUNCTION pg_temp.book_fu(p_client uuid, p_rec uuid, p_days integer, p_hour integer)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  f public.follow_ups;
BEGIN
  SELECT * INTO f FROM public.create_follow_up(p_client, 'Type A', p_rec);
  SELECT * INTO f FROM public.propose_follow_up_slot(f.id, pg_temp.slot(p_days, p_hour),
                                                     '00000000-0000-4000-f0e2-000000000001', NULL, 'Pending Confirmation');
  SELECT * INTO f FROM public.confirm_follow_up_slot(f.id);
  IF f.appointment_id IS NULL OR f.status <> 'Upcoming' THEN
    RAISE EXCEPTION 'FIXTURE: confirm_follow_up_slot did not link the appointment';
  END IF;
  RETURN f.id;
END;
$$;

CREATE FUNCTION pg_temp.fu(p_id uuid) RETURNS public.follow_ups LANGUAGE sql STABLE AS $$
  SELECT * FROM public.follow_ups WHERE id = p_id; $$;
CREATE FUNCTION pg_temp.rec(p_id uuid) RETURNS public.follow_up_recommendations LANGUAGE sql STABLE AS $$
  SELECT * FROM public.follow_up_recommendations WHERE id = p_id; $$;
CREATE FUNCTION pg_temp.rec_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-d2e2-0000000000' || lpad(n::text, 2, '0'))::uuid; $$;

-- Recommendation reopen log rows (entity_type 'recommendation') for one recommendation, optionally for one appointment.
CREATE FUNCTION pg_temp.reopen_logs(p_rec uuid, p_appointment uuid DEFAULT NULL) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM public.activity_log
  WHERE entity_type = 'recommendation' AND entity_id = p_rec AND action = 'Recommendation reopened: appointment missed'
    AND (p_appointment IS NULL OR details ->> 'previous_appointment_id' = p_appointment::text); $$;

-- Owner-only snapshot of every follow-up and recommendation row (for "nothing changed" checks).
CREATE FUNCTION pg_temp.state_hash() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT md5(coalesce((SELECT string_agg(f::text, '|' ORDER BY f.id) FROM public.follow_ups AS f), '') || '#' ||
             coalesce((SELECT string_agg(r::text, '|' ORDER BY r.id) FROM public.follow_up_recommendations AS r), '')); $$;

/* ---------------------------------------------------------------------------------------------
   U0. Catalog
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v text;
  r record;
BEGIN
  IF position('kappiness-m2p1:missed-reopens-recommendation' IN
              (SELECT prosrc FROM pg_proc WHERE oid = 'public._sync_follow_ups_for_appointment(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'FAIL U0: the part 1 sync is not installed';
  END IF;
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.appointments'::regclass AND NOT t.tgisinternal;
  -- Verified production trigger inventory (5 Dec 2026; Sariga's 202612040001 applied after 20261205120000).
  IF v IS DISTINCT FROM 'appointments_before_write,appointments_cancel_pending_reminders,appointments_create_reminders,appointments_log_status,appointments_respect_follow_up_holds,appointments_sync_follow_ups,appointments_sync_follow_ups_insert,appointments_sync_follow_ups_replacement' THEN
    RAISE EXCEPTION 'FAIL U0: appointments triggers are %', v;
  END IF;
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.sessions'::regclass AND NOT t.tgisinternal;
  IF v IS DISTINCT FROM 'sessions_audit_session_type,sessions_force_follow_up_type,sessions_link_follow_ups,sessions_log_status,sessions_log_status_insert,sessions_sync_follow_ups_insert,sessions_sync_follow_ups_status' THEN
    RAISE EXCEPTION 'FAIL U0: sessions triggers are %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger AS t WHERE t.tgrelid IN ('public.follow_ups'::regclass,
               'public.follow_up_recommendations'::regclass, 'public.session_follow_up_decisions'::regclass)
             AND NOT t.tgisinternal
             AND (t.tgrelid, t.tgname::text) NOT IN (('public.follow_ups'::regclass, 'follow_ups_mark_session_type'),
               ('public.session_follow_up_decisions'::regclass, 'session_follow_up_decisions_clear_reason'))) THEN
    RAISE EXCEPTION 'FAIL U0: unexpected trigger on follow_ups, follow_up_recommendations or session_follow_up_decisions';
  END IF;
  -- Each accepted extra trigger, and the trigger that runs the missed step on production, is pinned to its table,
  -- function and production body fingerprint.
  FOR r IN SELECT * FROM (VALUES
    ('public.appointments',                'appointments_sync_follow_ups',             'follow_ups_sync_from_appointment',         '22f12bbe8296d4f15f70a893748667de'),
    ('public.appointments',                'appointments_sync_follow_ups_insert',      'follow_ups_sync_from_appointment',         '22f12bbe8296d4f15f70a893748667de'),
    ('public.appointments',                'appointments_sync_follow_ups_replacement', 'follow_ups_lifecycle_trigger',             '4413cdff85328a6c0ed0063311a8299c'),
    ('public.sessions',                    'sessions_sync_follow_ups_status',          'follow_ups_lifecycle_trigger',             '4413cdff85328a6c0ed0063311a8299c'),
    ('public.sessions',                    'sessions_force_follow_up_type',            'sessions_force_follow_up_type',            '7b40ef88ff874debdb311a5b6a9f9058'),
    ('public.sessions',                    'sessions_link_follow_ups',                 'sessions_link_follow_ups',                 '43ecf4aefa76a6bd594d80ed3cbd436d'),
    ('public.follow_ups',                  'follow_ups_mark_session_type',             'follow_ups_mark_session_type',             'ba1bb4c02ad7ba3651b3760495282048'),
    ('public.session_follow_up_decisions', 'session_follow_up_decisions_clear_reason', 'session_follow_up_decisions_clear_reason', '0156b31d782ba19f93015f0e8c4ef08d')
  ) AS x(tbl, tg, fn, md5) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger AS t JOIN pg_proc AS p ON p.oid = t.tgfoid
                   WHERE t.tgrelid = r.tbl::regclass AND t.tgname = r.tg AND NOT t.tgisinternal
                     AND p.pronamespace = 'public'::regnamespace AND p.proname = r.fn
                     AND md5(replace(p.prosrc, E'\r', '')) = r.md5) THEN
      RAISE EXCEPTION 'FAIL U0: trigger % on % is missing or no longer calls public.% (md5 %)', r.tg, r.tbl, r.fn, r.md5;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public._sync_follow_ups_for_appointment(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._sync_follow_ups_for_appointment(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL U0: sync callable through the API';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index AS i JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
             WHERE i.indrelid = 'public.follow_ups'::regclass AND i.indisunique AND a.attname = 'appointment_id') THEN
    RAISE EXCEPTION 'FAIL U0: a unique index on follow_ups.appointment_id must not be added';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.record_attendance(uuid,boolean,text)',                           'b5acfeb14dad087caf5c38438d612a48'),
    ('public.book_appointment(uuid,uuid,uuid,timestamptz,text,uuid,text)',    '0c25ffb3cfa622fdeb53041a496b7ade'),
    ('public.cancel_appointment(uuid,text)',                                  'ac4778a4b105e7e242dc6db37bbdfd37'),
    ('public.reschedule_appointment(uuid,timestamptz,uuid,text)',             'b2dfe8c23125444174baece37fdc9bb1'),
    ('public.confirm_appointment(uuid)',                                      '885bf2ed11541f4bc5b51bbdb48da11f'),
    ('public.confirm_follow_up_slot(uuid)',                                   '4fd37a52584daf63cf721a5e3ca12790'),
    ('public.propose_follow_up_slot(uuid,timestamptz,uuid,uuid,text)',        'fb182d80349d53e70f370a7cb10be441'),
    ('public.release_follow_up_slot(uuid,boolean,text)',                      'bb8f7737a297f6453d2dfa3856b8e407'),
    ('public.close_follow_up(uuid,text,text)',                                'd7943afee87a8f9e9df83fd9513624ef'),
    ('public.create_follow_up(uuid,text,uuid,date,uuid,text)',                '87b0ff704035b98cd5de41ebefbaba7b'),
    ('public.record_session_follow_up_decision(uuid,boolean,text,date,text)', '6cacf78f0871f9351af70aabe5a1d475'),
    ('public.follow_ups_lifecycle_trigger()',                                 '4413cdff85328a6c0ed0063311a8299c'),
    ('public._log_follow_up_sync(public.follow_ups,text,jsonb)',              'eadb6afd4b472e8aaf9d4eb59cd9c580')
  ) AS x(sig, md5) LOOP
    IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure(r.sig)), E'\r', '')) <> r.md5 THEN
      RAISE EXCEPTION 'FAIL U0: % changed', r.sig;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS U0: sync replaced; triggers, grants, workflow functions unchanged; no decision trigger; no unique index';
END
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (as the table owner)
   --------------------------------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);

INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a0e2-0000000000a1', 'm2-a1@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e2-0000000000a2', 'm2-a2@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e2-0000000000a3', 'm2-a3@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e2-0000000000a4', 'm2-a4@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e2-0000000000a5', 'm2-a5@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a0e2-0000000000a1', 'staff', true),
  ('00000000-0000-4000-a0e2-0000000000a2', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b0e2-000000000001', 'M2 Psychologist One', '+910000520001', true, '00000000-0000-4000-a0e2-0000000000a3'),
  ('00000000-0000-4000-b0e2-000000000002', 'M2 Psychologist Two', '+910000520002', true, '00000000-0000-4000-a0e2-0000000000a4');
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT p, d, '06:00', '22:00', true
FROM unnest(ARRAY['00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-b0e2-000000000002']::uuid[]) AS p,
     generate_series(1, 7) AS d;
INSERT INTO public.services (id, name, duration_minutes, buffer_minutes)
VALUES ('00000000-0000-4000-f0e2-000000000001', 'M2 service', 50, 10);

-- Clients C01..C10 (Confirmed leads with P1 become clients), each with one Completed origin session in the past.
INSERT INTO public.leads (id, full_name, phone, status, assigned_psychologist_id)
SELECT ('00000000-0000-4000-c0e2-0000000000' || lpad(n::text, 2, '0'))::uuid, format('M2 Client %s', n),
       format('+9100006%s', lpad(n::text, 5, '0')), 'Confirmed', '00000000-0000-4000-b0e2-000000000001'
FROM generate_series(1, 10) AS n;

INSERT INTO public.appointments (id, client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes, status)
SELECT ('00000000-0000-4000-d0e2-0000000000' || lpad(n::text, 2, '0'))::uuid, c.id, c.primary_psychologist_id,
       '00000000-0000-4000-f0e2-000000000001', 'M2 service',
       date_trunc('hour', now()) - make_interval(days => 10, hours => n),
       date_trunc('hour', now()) - make_interval(days => 10, hours => n) + interval '50 minutes', 10, 'Completed'
FROM generate_series(1, 10) AS n
JOIN public.clients AS c ON c.lead_id = ('00000000-0000-4000-c0e2-0000000000' || lpad(n::text, 2, '0'))::uuid;

INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
SELECT ('00000000-0000-4000-e0e2-0000000000' || right(a.id::text, 2))::uuid, a.id, a.client_id, a.psychologist_id,
       a.starts_at, a.ends_at, 'Completed', 'Initial'
FROM public.appointments AS a WHERE a.id::text LIKE '00000000-0000-4000-d0e2-%';

-- Recommendations R01..R10 on the origin session of the client with the same number (Open);
-- R11..R14 are extra recommendations on C03's session (U4).
INSERT INTO public.follow_up_recommendations (id, session_id, client_id, psychologist_id, recommendation, recommended_date)
SELECT pg_temp.rec_id(n), s.id, s.client_id, s.psychologist_id, format('M2 recommendation %s', n), current_date + 7
FROM generate_series(1, 10) AS n
JOIN public.sessions AS s ON s.id = ('00000000-0000-4000-e0e2-0000000000' || lpad(n::text, 2, '0'))::uuid;
INSERT INTO public.follow_up_recommendations (id, session_id, client_id, psychologist_id, recommendation, recommended_date)
SELECT pg_temp.rec_id(n), s.id, s.client_id, s.psychologist_id, format('M2 extra recommendation %s', n), current_date + 7
FROM generate_series(11, 14) AS n
JOIN public.sessions AS s ON s.id = '00000000-0000-4000-e0e2-000000000003'::uuid;

DO $$
DECLARE
  n integer;
BEGIN
  FOR n IN 1..10 LOOP
    PERFORM pg_temp.put('c' || lpad(n::text, 2, '0'),
      (SELECT id FROM public.clients WHERE lead_id = ('00000000-0000-4000-c0e2-0000000000' || lpad(n::text, 2, '0'))::uuid));
    IF pg_temp.id('c' || lpad(n::text, 2, '0')) IS NULL THEN
      RAISE EXCEPTION 'FIXTURE: client % missing', n;
    END IF;
  END LOOP;
END
$$;

-- U4 fixture: a recommendation already Scheduled on an appointment that was Missed BEFORE part 1 existed
-- (inserted directly as Missed, so no status change fires the sync: it models pre-deployment data).
INSERT INTO public.appointments (id, client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes, status, recommendation_id)
VALUES ('00000000-0000-4000-d1e2-000000000001', pg_temp.id('c03'), '00000000-0000-4000-b0e2-000000000001',
        '00000000-0000-4000-f0e2-000000000001', 'M2 service',
        date_trunc('hour', now()) - interval '3 days', date_trunc('hour', now()) - interval '3 days' + interval '50 minutes',
        10, 'Missed', pg_temp.rec_id(14));
UPDATE public.follow_up_recommendations
  SET status = 'Scheduled', appointment_id = '00000000-0000-4000-d1e2-000000000001'
  WHERE id = pg_temp.rec_id(14);

/* ---------------------------------------------------------------------------------------------
   U1. Missed (requirement booked through the hold flow): recommendation reopened, rebooked with it
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  f public.follow_ups;
  rc public.follow_up_recommendations;
  v_fu uuid;
  v_appt uuid;
  v_new uuid;
  v_ses uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c01'), pg_temp.rec_id(1), 3, 9);
  f := pg_temp.fu(v_fu);
  v_appt := f.appointment_id;
  v_ses := f.session_id;
  rc := pg_temp.rec(pg_temp.rec_id(1));
  IF rc.status <> 'Scheduled' OR rc.appointment_id IS DISTINCT FROM v_appt THEN
    RAISE EXCEPTION 'FAIL U1: fixture booking did not schedule the recommendation (%)', rc.status;
  END IF;

  PERFORM pg_temp.backdate(v_appt, 5);
  PERFORM public.record_attendance(v_appt, false, 'No show');

  rc := pg_temp.rec(pg_temp.rec_id(1));
  IF rc.status <> 'Open' OR rc.appointment_id IS NOT NULL OR rc.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL U1: recommendation not reopened (status %, appointment %)', rc.status, rc.appointment_id;
  END IF;
  -- History: the missed appointment keeps its recommendation link; appointment and session stay Missed.
  IF (SELECT recommendation_id FROM public.appointments WHERE id = v_appt) IS DISTINCT FROM pg_temp.rec_id(1)
     OR (SELECT status FROM public.appointments WHERE id = v_appt) <> 'Missed'
     OR (SELECT status FROM public.sessions WHERE id = v_ses) <> 'Missed' THEN
    RAISE EXCEPTION 'FAIL U1: missed appointment history changed';
  END IF;
  IF pg_temp.reopen_logs(pg_temp.rec_id(1), v_appt) <> 1
     OR (SELECT actor FROM public.activity_log WHERE entity_type = 'recommendation' AND entity_id = pg_temp.rec_id(1))
        IS DISTINCT FROM '00000000-0000-4000-a0e2-0000000000a1'::uuid THEN
    RAISE EXCEPTION 'FAIL U1: reopen not logged once with the previous appointment and the actor';
  END IF;
  -- The requirement follows the production appointment trigger (Sariga's follow_ups_sync_from_appointment, confirmed
  -- 5 Dec 2026): a missed appointment sets the follow-up to Contact Needed with its links and slot cleared.
  f := pg_temp.fu(v_fu);
  IF f.status <> 'Contact Needed' OR f.appointment_id IS NOT NULL OR f.session_id IS NOT NULL OR f.confirmation_status <> 'Not Requested'
     OR f.recommendation_id IS DISTINCT FROM pg_temp.rec_id(1) THEN
    RAISE EXCEPTION 'FAIL U1: requirement not set to Contact Needed (status %)', f.status;
  END IF;
  IF EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = pg_temp.id('c01') AND id <> v_fu) THEN
    RAISE EXCEPTION 'FAIL U1: an extra follow-up (Type B or duplicate) was created';
  END IF;

  -- Rebook through the same requirement: the recommendation goes with it, and reminders are created.
  PERFORM public.propose_follow_up_slot(v_fu, pg_temp.slot(4, 10), '00000000-0000-4000-f0e2-000000000001', NULL, 'Tentative');
  f := public.confirm_follow_up_slot(v_fu);
  v_new := f.appointment_id;
  IF v_new IS NULL OR v_new = v_appt THEN RAISE EXCEPTION 'FAIL U1: rebooking did not link'; END IF;
  rc := pg_temp.rec(pg_temp.rec_id(1));
  IF (SELECT recommendation_id FROM public.appointments WHERE id = v_new) IS DISTINCT FROM pg_temp.rec_id(1)
     OR rc.status <> 'Scheduled' OR rc.appointment_id IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'FAIL U1: the rebooked appointment is not linked to the recommendation (%)', rc.status;
  END IF;
  IF (SELECT count(*) FROM public.appointment_reminders WHERE appointment_id = v_new) <> 2 THEN
    RAISE EXCEPTION 'FAIL U1: reminders not created for the rebooked follow-up';
  END IF;
  IF (SELECT recommendation_id FROM public.appointments WHERE id = v_appt) IS DISTINCT FROM pg_temp.rec_id(1) THEN
    RAISE EXCEPTION 'FAIL U1: rebooking changed the missed appointment';
  END IF;

  -- A second miss reopens it again; each miss is logged with its own appointment.
  PERFORM pg_temp.backdate(v_new, 2);
  PERFORM public.record_attendance(v_new, false, NULL);
  rc := pg_temp.rec(pg_temp.rec_id(1));
  IF rc.status <> 'Open' OR rc.appointment_id IS NOT NULL
     OR pg_temp.reopen_logs(pg_temp.rec_id(1)) <> 2 OR pg_temp.reopen_logs(pg_temp.rec_id(1), v_new) <> 1 THEN
    RAISE EXCEPTION 'FAIL U1: second miss not handled (status %)', rc.status;
  END IF;
  IF (SELECT count(*) FROM public.appointments WHERE recommendation_id = pg_temp.rec_id(1)) <> 2 THEN
    RAISE EXCEPTION 'FAIL U1: both missed appointments must keep their recommendation link';
  END IF;
  PERFORM pg_temp.put('u1_appt1', v_appt);
  PERFORM pg_temp.put('u1_appt2', v_new);
  RAISE NOTICE 'PASS U1: missed -> recommendation Open and logged; history kept; rebooking links it and creates reminders';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U2. Missed on a recommendation booked directly (no follow-up row)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
  b public.appointments;
  rc public.follow_up_recommendations;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a2');
  a := public.book_appointment(pg_temp.id('c02'), '00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(3, 11), NULL, pg_temp.rec_id(2));
  PERFORM pg_temp.backdate(a.id, 6);
  PERFORM public.record_attendance(a.id, false, NULL);
  rc := pg_temp.rec(pg_temp.rec_id(2));
  IF rc.status <> 'Open' OR rc.appointment_id IS NOT NULL OR pg_temp.reopen_logs(pg_temp.rec_id(2), a.id) <> 1 THEN
    RAISE EXCEPTION 'FAIL U2: directly booked recommendation not reopened (%)', rc.status;
  END IF;
  IF EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = pg_temp.id('c02')) THEN
    RAISE EXCEPTION 'FAIL U2: a follow-up was created automatically';
  END IF;
  b := public.book_appointment(pg_temp.id('c02'), '00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(5, 11), NULL, pg_temp.rec_id(2));
  rc := pg_temp.rec(pg_temp.rec_id(2));
  IF b.recommendation_id IS DISTINCT FROM pg_temp.rec_id(2) OR rc.status <> 'Scheduled' OR rc.appointment_id IS DISTINCT FROM b.id
     OR (SELECT recommendation_id FROM public.appointments WHERE id = a.id) IS DISTINCT FROM pg_temp.rec_id(2) THEN
    RAISE EXCEPTION 'FAIL U2: could not book the reopened recommendation again';
  END IF;
  RAISE NOTICE 'PASS U2: directly booked recommendation reopened after a miss and bookable again (no follow-up created)';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U3. Idempotency: re-running the sync on missed appointments changes nothing
   --------------------------------------------------------------------------------------------- */
RESET ROLE;
DO $$
DECLARE
  v_hash text := pg_temp.state_hash();
  v_logs integer := (SELECT count(*) FROM public.activity_log);
  v_changed integer;
BEGIN
  SELECT public._sync_follow_ups_for_appointment(pg_temp.id('u1_appt1')) + public._sync_follow_ups_for_appointment(pg_temp.id('u1_appt2'))
    INTO v_changed;
  IF v_changed <> 0 OR pg_temp.state_hash() <> v_hash OR (SELECT count(*) FROM public.activity_log) <> v_logs THEN
    RAISE EXCEPTION 'FAIL U3: re-running the sync changed % rows', v_changed;
  END IF;
  -- Documented property (not run by the migration or by any trigger): a MANUAL full re-sync by the database owner
  -- reconciles every appointment, so it would also reopen a recommendation left 'Scheduled' on an appointment missed
  -- before part 1 (R14). Checked inside a sub-block that is rolled back, so nothing here is backfilled.
  BEGIN
    SELECT coalesce(sum(public._sync_follow_ups_for_appointment(a.id)), 0) INTO v_changed FROM public.appointments AS a;
    IF v_changed <> 1 OR (pg_temp.rec(pg_temp.rec_id(14))).status <> 'Open' THEN
      RAISE EXCEPTION 'FAIL U3: a manual full re-sync changed % rows (expected only the pre-existing R14)', v_changed;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'KP001', MESSAGE = 'undo manual re-sync';
  EXCEPTION WHEN SQLSTATE 'KP001' THEN
    NULL;
  END;
  IF pg_temp.state_hash() <> v_hash OR (SELECT count(*) FROM public.activity_log) <> v_logs
     OR (pg_temp.rec(pg_temp.rec_id(14))).status <> 'Scheduled' THEN
    RAISE EXCEPTION 'FAIL U3: the rolled-back manual re-sync left changes behind';
  END IF;
  RAISE NOTICE 'PASS U3: re-running the sync changes nothing; only a manual full re-sync would touch pre-existing missed data';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U4. Only recommendations 'Scheduled' on THAT appointment change; no backfill
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  x public.appointments;
  y public.appointments;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  -- R03 booked on X (to be missed), R11 booked on Y (stays), R12 Open, R13 Dismissed, R14 pre-existing missed.
  x := public.book_appointment(pg_temp.id('c03'), '00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(3, 13), NULL, pg_temp.rec_id(3));
  y := public.book_appointment(pg_temp.id('c03'), '00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(6, 13), NULL, pg_temp.rec_id(11));
  PERFORM public.close_recommendation(pg_temp.rec_id(13), 'Dismissed', 'Not needed');
  PERFORM pg_temp.put('u4_x', x.id);
  PERFORM pg_temp.put('u4_y', y.id);
END
$$;
RESET ROLE;
-- A recommendation Completed while still pointing at X (owner fixture: such rows exist after a completed visit).
UPDATE public.follow_up_recommendations
  SET status = 'Completed', appointment_id = pg_temp.id('u4_x'), completed_at = now(), outcome = 'Done'
  WHERE id = pg_temp.rec_id(12);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_before_y text := (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(11));
  v_before_c text := (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(12));
  v_before_d text := (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(13));
  v_before_m text := (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(14));
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  PERFORM pg_temp.backdate(pg_temp.id('u4_x'), 4);
  PERFORM public.record_attendance(pg_temp.id('u4_x'), false, NULL);
  IF (pg_temp.rec(pg_temp.rec_id(3))).status <> 'Open' THEN RAISE EXCEPTION 'FAIL U4: R03 not reopened'; END IF;
  IF (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(11)) IS DISTINCT FROM v_before_y THEN
    RAISE EXCEPTION 'FAIL U4: a recommendation scheduled on another appointment changed';
  END IF;
  IF (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(12)) IS DISTINCT FROM v_before_c THEN
    RAISE EXCEPTION 'FAIL U4: a Completed recommendation on the missed appointment changed';
  END IF;
  IF (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(13)) IS DISTINCT FROM v_before_d THEN
    RAISE EXCEPTION 'FAIL U4: a Dismissed recommendation changed';
  END IF;
  IF (SELECT r::text FROM public.follow_up_recommendations AS r WHERE r.id = pg_temp.rec_id(14)) IS DISTINCT FROM v_before_m
     OR (pg_temp.rec(pg_temp.rec_id(14))).status <> 'Scheduled' THEN
    RAISE EXCEPTION 'FAIL U4: a pre-existing missed appointment was backfilled';
  END IF;
  IF pg_temp.reopen_logs(pg_temp.rec_id(3)) <> 1 OR pg_temp.reopen_logs(pg_temp.rec_id(11)) + pg_temp.reopen_logs(pg_temp.rec_id(12))
       + pg_temp.reopen_logs(pg_temp.rec_id(13)) + pg_temp.reopen_logs(pg_temp.rec_id(14)) <> 0 THEN
    RAISE EXCEPTION 'FAIL U4: reopen logs written for the wrong recommendations';
  END IF;
  RAISE NOTICE 'PASS U4: only the recommendation Scheduled on the missed appointment reopened; others and old data untouched';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U5. Cancellation unchanged
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
  rc public.follow_up_recommendations;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a2');
  a := public.book_appointment(pg_temp.id('c04'), '00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(3, 15), NULL, pg_temp.rec_id(4));
  PERFORM public.cancel_appointment(a.id, 'Client cancelled');
  rc := pg_temp.rec(pg_temp.rec_id(4));
  IF rc.status <> 'Open' OR rc.appointment_id IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL U5: cancel_appointment no longer reopens the recommendation (%)', rc.status;
  END IF;
  IF pg_temp.reopen_logs(pg_temp.rec_id(4)) <> 0
     OR EXISTS (SELECT 1 FROM public.activity_log WHERE entity_type = 'recommendation' AND entity_id = pg_temp.rec_id(4)) THEN
    RAISE EXCEPTION 'FAIL U5: the sync wrote a recommendation entry for a cancellation';
  END IF;
  RAISE NOTICE 'PASS U5: cancellation behaves as before (no second reopen, no new log)';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U6. Reschedule keeps it Scheduled on the replacement; a later miss reopens it
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  rc public.follow_up_recommendations;
  v_fu uuid;
  v_a uuid;
  b public.appointments;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c05'), pg_temp.rec_id(5), 3, 17);
  f := pg_temp.fu(v_fu);
  v_a := f.appointment_id;
  b := public.reschedule_appointment(v_a, pg_temp.slot(5, 17), NULL, 'Moved');
  rc := pg_temp.rec(pg_temp.rec_id(5));
  f := pg_temp.fu(v_fu);
  -- Production appointment trigger (Sariga's, confirmed 5 Dec 2026): the moved follow-up awaits the client's
  -- confirmation of the replacement, and becomes Confirmed when the replacement is confirmed.
  IF rc.status <> 'Scheduled' OR rc.appointment_id IS DISTINCT FROM b.id OR f.appointment_id IS DISTINCT FROM b.id
     OR f.confirmation_status IS DISTINCT FROM 'Awaiting Client' OR pg_temp.reopen_logs(pg_temp.rec_id(5)) <> 0 THEN
    RAISE EXCEPTION 'FAIL U6: reschedule changed (rec %, follow-up appointment %, confirmation %)', rc.status, f.appointment_id, f.confirmation_status;
  END IF;
  PERFORM public.confirm_appointment(b.id);
  IF (pg_temp.fu(v_fu)).confirmation_status IS DISTINCT FROM 'Confirmed' THEN
    RAISE EXCEPTION 'FAIL U6: confirming the replacement did not confirm the follow-up (%)', (pg_temp.fu(v_fu)).confirmation_status;
  END IF;
  PERFORM pg_temp.backdate(b.id, 3);
  PERFORM public.record_attendance(b.id, false, NULL);
  rc := pg_temp.rec(pg_temp.rec_id(5));
  IF rc.status <> 'Open' OR rc.appointment_id IS NOT NULL OR pg_temp.reopen_logs(pg_temp.rec_id(5), b.id) <> 1
     OR (SELECT status FROM public.appointments WHERE id = v_a) <> 'Rescheduled'
     OR (SELECT recommendation_id FROM public.appointments WHERE id = v_a) IS DISTINCT FROM pg_temp.rec_id(5) THEN
    RAISE EXCEPTION 'FAIL U6: miss after reschedule not handled (%)', rc.status;
  END IF;
  RAISE NOTICE 'PASS U6: reschedule moves the recommendation, follow-up Awaiting Client then Confirmed; a later miss reopens it';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U7. Attended: recommendation row unchanged (Milestone 1)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  v_fu uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c06'), pg_temp.rec_id(6), 3, 19);
  f := pg_temp.fu(v_fu);
  PERFORM pg_temp.backdate(f.appointment_id, 3);
  PERFORM public.record_attendance(f.appointment_id, true, 'Attended');
  IF (pg_temp.rec(pg_temp.rec_id(6))).status <> 'Scheduled' OR (pg_temp.rec(pg_temp.rec_id(6))).appointment_id IS DISTINCT FROM f.appointment_id
     OR (pg_temp.fu(v_fu)).status <> 'Completed' OR pg_temp.reopen_logs(pg_temp.rec_id(6)) <> 0 THEN
    RAISE EXCEPTION 'FAIL U7: attended follow-up changed the recommendation';
  END IF;
  RAISE NOTICE 'PASS U7: attended -> follow-up Completed, recommendation row unchanged';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U8. Permissions
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
  v_hash text;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  a := public.book_appointment(pg_temp.id('c07'), '00000000-0000-4000-b0e2-000000000001', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(3, 7), NULL, pg_temp.rec_id(7));
  PERFORM pg_temp.backdate(a.id, 2);
  RESET ROLE;
  v_hash := pg_temp.state_hash();
  SET LOCAL ROLE authenticated;

  -- Another psychologist and a signed-in non-member are refused; nothing changes.
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a4');
  PERFORM pg_temp.expect_error(format('SELECT public.record_attendance(%L, false)', a.id), '42501', 'U8 other psychologist');
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a5');
  PERFORM pg_temp.expect_error(format('SELECT public.record_attendance(%L, false)', a.id), '42501', 'U8 non-member');
  PERFORM pg_temp.expect_error(format('SELECT public._sync_follow_ups_for_appointment(%L)', a.id), '42501', 'U8 internal sync');
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  PERFORM pg_temp.expect_error(format('SELECT public._sync_follow_ups_for_appointment(%L)', a.id), '42501', 'U8 staff internal sync');
  PERFORM pg_temp.expect_error(format('UPDATE public.follow_up_recommendations SET status = %L WHERE id = %L', 'Open', pg_temp.rec_id(7)),
    '42501', 'U8 direct recommendation write');
  RESET ROLE;
  IF pg_temp.state_hash() <> v_hash THEN RAISE EXCEPTION 'FAIL U8: a refused call changed something'; END IF;
  SET LOCAL ROLE authenticated;

  -- The appointment's own psychologist records the miss: reopened, logged with that psychologist as actor.
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a3');
  PERFORM public.record_attendance(a.id, false, NULL);
  IF (pg_temp.rec(pg_temp.rec_id(7))).status <> 'Open' OR pg_temp.reopen_logs(pg_temp.rec_id(7), a.id) <> 1 THEN
    RAISE EXCEPTION 'FAIL U8: own psychologist miss did not reopen';
  END IF;
  -- Log visibility follows activity_log RLS: own psychologist and staff yes; other psychologist and non-member no.
  IF (SELECT actor FROM public.activity_log WHERE entity_type = 'recommendation' AND entity_id = pg_temp.rec_id(7))
     IS DISTINCT FROM '00000000-0000-4000-a0e2-0000000000a3'::uuid THEN
    RAISE EXCEPTION 'FAIL U8: own psychologist cannot see the reopen entry, or the actor is wrong';
  END IF;
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a2');
  IF pg_temp.reopen_logs(pg_temp.rec_id(7)) <> 1 THEN RAISE EXCEPTION 'FAIL U8: staff cannot see the reopen entry'; END IF;
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a4');
  IF pg_temp.reopen_logs(pg_temp.rec_id(7)) <> 0 THEN RAISE EXCEPTION 'FAIL U8: another psychologist can see the reopen entry'; END IF;
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a5');
  IF pg_temp.reopen_logs(pg_temp.rec_id(7)) <> 0 THEN RAISE EXCEPTION 'FAIL U8: a non-member can see the reopen entry'; END IF;
  RAISE NOTICE 'PASS U8: own psychologist allowed; others refused with nothing changed; internals not callable; log RLS kept';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U9. A "no follow-up needed" decision changes nothing yet (no decision trigger in part 1)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_fu uuid;
  v_hash text;
  v_logs integer;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a1');
  SELECT id INTO v_fu FROM public.create_follow_up(pg_temp.id('c08'), 'Type A', pg_temp.rec_id(8));
  RESET ROLE;
  v_hash := pg_temp.state_hash();
  v_logs := (SELECT count(*) FROM public.activity_log WHERE entity_type IN ('follow_up', 'recommendation'));
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a3');
  PERFORM public.record_session_follow_up_decision('00000000-0000-4000-e0e2-000000000008', false, NULL, NULL, NULL);
  RESET ROLE;
  IF pg_temp.state_hash() <> v_hash
     OR (SELECT count(*) FROM public.activity_log WHERE entity_type IN ('follow_up', 'recommendation')) <> v_logs THEN
    RAISE EXCEPTION 'FAIL U9: a follow-up decision changed follow-ups or recommendations (part 1 must not)';
  END IF;
  IF (SELECT status FROM public.follow_ups WHERE id = v_fu) <> 'Upcoming' THEN RAISE EXCEPTION 'FAIL U9: requirement closed'; END IF;
  SET LOCAL ROLE authenticated;
  RAISE NOTICE 'PASS U9: the decision is saved and nothing else changes (decision trigger not part of part 1)';
END
$$;

/* ---------------------------------------------------------------------------------------------
   U10. Regression: appointments without a recommendation
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
  b public.appointments;
  v_hash text;
  v_logs integer;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e2-0000000000a2');
  a := public.book_appointment(pg_temp.id('c09'), '00000000-0000-4000-b0e2-000000000002', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(3, 8));
  b := public.book_appointment(pg_temp.id('c10'), '00000000-0000-4000-b0e2-000000000002', '00000000-0000-4000-f0e2-000000000001',
                               pg_temp.slot(3, 10));
  PERFORM pg_temp.backdate(a.id, 2);
  RESET ROLE;
  v_hash := pg_temp.state_hash();
  v_logs := (SELECT count(*) FROM public.activity_log WHERE entity_type IN ('follow_up', 'recommendation'));
  SET LOCAL ROLE authenticated;
  PERFORM public.record_attendance(a.id, false, NULL);
  PERFORM public.cancel_appointment(b.id, 'Regression cancel');
  IF (SELECT status FROM public.appointments WHERE id = a.id) <> 'Missed'
     OR (SELECT status FROM public.sessions WHERE appointment_id = a.id) <> 'Missed'
     OR (SELECT status FROM public.appointments WHERE id = b.id) <> 'Cancelled' THEN
    RAISE EXCEPTION 'FAIL U10: attendance / cancellation behaviour changed';
  END IF;
  RESET ROLE;
  IF pg_temp.state_hash() <> v_hash
     OR (SELECT count(*) FROM public.activity_log WHERE entity_type IN ('follow_up', 'recommendation')) <> v_logs THEN
    RAISE EXCEPTION 'FAIL U10: a plain appointment changed follow-ups / recommendations or wrote sync entries';
  END IF;
  SET LOCAL ROLE authenticated;
  RAISE NOTICE 'PASS U10: missed / cancelled appointments without a recommendation change nothing else';
END
$$;

RESET ROLE;
ROLLBACK;
