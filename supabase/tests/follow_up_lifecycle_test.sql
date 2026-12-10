-- Kappiness CRM: tests for the follow-up lifecycle synchronisation (Milestone 1,
-- migration 20261205120000_follow_up_lifecycle_sync.sql).
-- Owner: Aswathy (client follow-up tracking).
--
-- RUN ONLY ON A DISPOSABLE DATABASE (fresh local stack, Supabase branch or in-memory PGlite). NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS: the production path from supabase/test-bootstrap/README.md, then 202611210001..05, 20261123161850,
--   20261123223548, 202611240001, 20261125120000 and 20261205120000.
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- IDENTITIES  ...a1 staff S1   ...a2 staff S2   ...a3 psychologist P1   ...a4 psychologist P2   ...a5 signed-in non-member
-- COVERAGE
--   T0  catalog: triggers, grants, security_invoker views, unchanged appointment / follow-up function bodies
--   T1  booked follow-up is scheduled, not done; start passed without attendance stays open
--   T2  completed linked Follow-up session closes the follow-up (recommendation row unchanged, effective Completed);
--       reminder history: a Sent reminder stays Sent, the pending one is cancelled by the existing trigger only
--   T3  missed: requirement reopened, links cleared, history kept, NO Type B, can be booked again
--   T4  cancelled: reopened, stale links cleared; recommendation reopened by cancel_appointment as before
--   T5  rescheduled: moved to the replacement appointment and session; chain A -> B -> C incl. psychologist change
--   T6  reschedule then cancel: reopened
--   T7  completed session that is not 'Follow-up': not satisfied, logged once for review; session type audit
--   T8  closed follow-ups and Type B contact tasks are never touched
--   T9  several open follow-ups on one appointment (legacy data): all handled, none deleted
--   T10 permissions: psychologist records own attendance -> synced; other psychologist refused; internals not callable;
--       views not readable by anon; follow_ups still not writable directly; every staff member can schedule
--   T11 retries / idempotency: repeated attendance refused with nothing changed; re-running the sync changes nothing
--   T12 create_recommendation: exact repeat returns the existing row; different ones allowed; legacy duplicates kept
--   T13 recommendation effective state view
--   T14 follow-up session counts: strictly session_type = 'Follow-up', completed / scheduled / awaiting / missed / cancelled
--   T15 regression: normal booking, rescheduling, cancellation, attendance, overlap and hold protections unchanged
--   T16 session type audit records real changes only (same type re-sent: no row)

BEGIN;

DO $$
BEGIN
  IF coalesce(current_setting('kappiness.test_env', true), '') <> 'disposable' THEN
    RAISE EXCEPTION 'Refusing to run: SET kappiness.test_env = ''disposable'' first, on a disposable database only.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_staff_members) THEN
    RAISE EXCEPTION 'Refusing to run: crm_staff_members already has rows, so this is not a disposable database.';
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
    jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'email', 'm1-' || right(p_uid::text, 2) || '@test.invalid')::text, true);
END;
$$;

CREATE FUNCTION pg_temp.put(p_key text, p_value uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('m1.' || p_key, p_value::text, true); $$;
CREATE FUNCTION pg_temp.id(p_key text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('m1.' || p_key, true), '')::uuid; $$;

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
CREATE FUNCTION pg_temp.book_fu(p_client uuid, p_rec uuid, p_days integer, p_hour integer, p_psych uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  f public.follow_ups;
BEGIN
  SELECT * INTO f FROM public.create_follow_up(p_client, 'Type A', p_rec);
  SELECT * INTO f FROM public.propose_follow_up_slot(f.id, pg_temp.slot(p_days, p_hour),
                                                     '00000000-0000-4000-f0e1-000000000001', p_psych, 'Pending Confirmation');
  SELECT * INTO f FROM public.confirm_follow_up_slot(f.id);
  IF f.appointment_id IS NULL OR f.session_id IS NULL OR f.status <> 'Upcoming' THEN
    RAISE EXCEPTION 'FIXTURE: confirm_follow_up_slot did not link the appointment';
  END IF;
  RETURN f.id;
END;
$$;

CREATE FUNCTION pg_temp.fu(p_id uuid) RETURNS public.follow_ups LANGUAGE sql STABLE AS $$
  SELECT * FROM public.follow_ups WHERE id = p_id; $$;

CREATE FUNCTION pg_temp.sync_logs(p_follow_up uuid, p_like text) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM public.activity_log
  WHERE entity_type = 'follow_up' AND entity_id = p_follow_up AND action LIKE p_like; $$;

/* ---------------------------------------------------------------------------------------------
   T0. Catalog
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v text;
  r record;
BEGIN
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.appointments'::regclass AND NOT t.tgisinternal;
  IF v IS DISTINCT FROM 'appointments_before_write,appointments_cancel_pending_reminders,appointments_create_reminders,appointments_log_status,appointments_respect_follow_up_holds,appointments_sync_follow_ups,appointments_sync_follow_ups_replacement' THEN
    RAISE EXCEPTION 'FAIL T0: appointments triggers are %', v;
  END IF;
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.sessions'::regclass AND NOT t.tgisinternal;
  IF v IS DISTINCT FROM 'sessions_audit_session_type,sessions_log_status,sessions_log_status_insert,sessions_sync_follow_ups_insert,sessions_sync_follow_ups_status' THEN
    RAISE EXCEPTION 'FAIL T0: sessions triggers are %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger AS t WHERE t.tgrelid IN ('public.follow_ups'::regclass, 'public.follow_up_recommendations'::regclass)
             AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION 'FAIL T0: no trigger may be added to follow_ups or follow_up_recommendations';
  END IF;
  -- No unique constraint was introduced on recommendations or on follow_ups.appointment_id.
  IF EXISTS (SELECT 1 FROM pg_index AS i WHERE i.indrelid = 'public.follow_up_recommendations'::regclass AND i.indisunique
             AND NOT i.indisprimary)
     OR EXISTS (SELECT 1 FROM pg_index AS i WHERE i.indrelid = 'public.follow_ups'::regclass AND i.indisunique
                AND i.indkey::int2[] = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.follow_ups'::regclass
                                              AND attname = 'appointment_id')]) THEN
    RAISE EXCEPTION 'FAIL T0: an unexpected unique index exists';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public._sync_follow_ups_for_appointment(uuid)'), ('public._log_follow_up_sync(public.follow_ups,text,jsonb)'),
    ('public.follow_ups_lifecycle_trigger()'), ('public.sessions_audit_session_type()')) AS x(sig) LOOP
    IF has_function_privilege('authenticated', r.sig, 'EXECUTE') OR has_function_privilege('anon', r.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL T0: % is executable through the API', r.sig;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.create_recommendation(uuid,text,date,time,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.create_recommendation(uuid,text,date,time,text)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.follow_up_recommendations_with_state', 'SELECT')
     OR has_table_privilege('anon', 'public.client_follow_up_session_counts', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.client_follow_up_session_counts', 'SELECT')
     OR has_table_privilege('authenticated', 'public.follow_ups', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'FAIL T0: grants';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.follow_up_recommendations_with_state'::regclass
                 AND 'security_invoker=true' = ANY (reloptions))
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.client_follow_up_session_counts'::regclass
                    AND 'security_invoker=true' = ANY (reloptions)) THEN
    RAISE EXCEPTION 'FAIL T0: views must be security_invoker';
  END IF;
  -- Existing workflow functions are byte-identical (the sync is triggers only).
  FOR r IN SELECT * FROM (VALUES
    ('public.book_appointment(uuid,uuid,uuid,timestamptz,text,uuid,text)', '0c25ffb3cfa622fdeb53041a496b7ade'),
    ('public.cancel_appointment(uuid,text)',                               'ac4778a4b105e7e242dc6db37bbdfd37'),
    ('public.reschedule_appointment(uuid,timestamptz,uuid,text)',          'b2dfe8c23125444174baece37fdc9bb1'),
    ('public.record_attendance(uuid,boolean,text)',                        'b5acfeb14dad087caf5c38438d612a48'),
    ('public.update_session(uuid,text,text,text,timestamptz,timestamptz)', '53e2ee09014f5649bfdbcff1823d8e94'),
    ('public.confirm_follow_up_slot(uuid)',                                '4fd37a52584daf63cf721a5e3ca12790'),
    ('public.propose_follow_up_slot(uuid,timestamptz,uuid,uuid,text)',     'fb182d80349d53e70f370a7cb10be441'),
    ('public.close_follow_up(uuid,text,text)',                             'd7943afee87a8f9e9df83fd9513624ef'),
    ('public.create_follow_up(uuid,text,uuid,date,uuid,text)',             '87b0ff704035b98cd5de41ebefbaba7b'),
    ('public.record_session_follow_up_decision(uuid,boolean,text,date,text)', '6cacf78f0871f9351af70aabe5a1d475'),
    ('public.appointment_reminders_on_appointment_status()',               'd35c48a7cbc0ff50bb557911c8987b51')
  ) AS x(sig, md5) LOOP
    IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure(r.sig)), E'\r', '')) <> r.md5 THEN
      RAISE EXCEPTION 'FAIL T0: % changed', r.sig;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS T0: catalog, grants, unchanged workflow functions, no new unique constraint';
END
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (as the table owner)
   --------------------------------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);

INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a0e1-0000000000a1', 'm1-a1@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e1-0000000000a2', 'm1-a2@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e1-0000000000a3', 'm1-a3@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e1-0000000000a4', 'm1-a4@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a0e1-0000000000a5', 'm1-a5@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a0e1-0000000000a1', 'staff', true),
  ('00000000-0000-4000-a0e1-0000000000a2', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b0e1-000000000001', 'M1 Psychologist One', '+910000510001', true, '00000000-0000-4000-a0e1-0000000000a3'),
  ('00000000-0000-4000-b0e1-000000000002', 'M1 Psychologist Two', '+910000510002', true, '00000000-0000-4000-a0e1-0000000000a4');
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT p, d, '06:00', '22:00', true
FROM unnest(ARRAY['00000000-0000-4000-b0e1-000000000001', '00000000-0000-4000-b0e1-000000000002']::uuid[]) AS p,
     generate_series(1, 7) AS d;
INSERT INTO public.services (id, name, duration_minutes, buffer_minutes)
VALUES ('00000000-0000-4000-f0e1-000000000001', 'M1 service', 50, 10);

-- Clients C01..C14 (Confirmed leads with P1 become clients), each with one Completed origin session in the past.
INSERT INTO public.leads (id, full_name, phone, status, assigned_psychologist_id)
SELECT ('00000000-0000-4000-c0e1-0000000000' || lpad(n::text, 2, '0'))::uuid, format('M1 Client %s', n),
       format('+9100005%s', lpad(n::text, 5, '0')), 'Confirmed', '00000000-0000-4000-b0e1-000000000001'
FROM generate_series(1, 14) AS n;

INSERT INTO public.appointments (id, client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes, status)
SELECT ('00000000-0000-4000-d0e1-0000000000' || lpad(n::text, 2, '0'))::uuid, c.id, c.primary_psychologist_id,
       '00000000-0000-4000-f0e1-000000000001', 'M1 service',
       date_trunc('hour', now()) - make_interval(days => 10, hours => n),
       date_trunc('hour', now()) - make_interval(days => 10, hours => n) + interval '50 minutes', 10, 'Completed'
FROM generate_series(1, 14) AS n
JOIN public.clients AS c ON c.lead_id = ('00000000-0000-4000-c0e1-0000000000' || lpad(n::text, 2, '0'))::uuid;

INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
SELECT ('00000000-0000-4000-e0e1-0000000000' || right(a.id::text, 2))::uuid, a.id, a.client_id, a.psychologist_id,
       a.starts_at, a.ends_at, 'Completed', 'Initial'
FROM public.appointments AS a WHERE a.id::text LIKE '00000000-0000-4000-d0e1-%';

-- Recommendations R01..R04 on the origin sessions of C01..C04 (Open).
INSERT INTO public.follow_up_recommendations (id, session_id, client_id, psychologist_id, recommendation, recommended_date)
SELECT ('00000000-0000-4000-d2e1-0000000000' || lpad(n::text, 2, '0'))::uuid, s.id, s.client_id, s.psychologist_id,
       format('M1 recommendation %s', n), current_date + 7
FROM generate_series(1, 4) AS n
JOIN public.sessions AS s ON s.id = ('00000000-0000-4000-e0e1-0000000000' || lpad(n::text, 2, '0'))::uuid;

DO $$
DECLARE
  n integer;
BEGIN
  FOR n IN 1..14 LOOP
    PERFORM pg_temp.put('c' || lpad(n::text, 2, '0'),
      (SELECT id FROM public.clients WHERE lead_id = ('00000000-0000-4000-c0e1-0000000000' || lpad(n::text, 2, '0'))::uuid));
    IF pg_temp.id('c' || lpad(n::text, 2, '0')) IS NULL THEN
      RAISE EXCEPTION 'FIXTURE: client % missing', n;
    END IF;
  END LOOP;
END
$$;

/* ---------------------------------------------------------------------------------------------
   T1 + T2. Booked is not done; completed linked Follow-up session closes the follow-up (C01, with R01)
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  f public.follow_ups;
  v_fu uuid;
  v_appt uuid;
  v_r1 uuid;
  v_logs integer;
  st record;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c01'), '00000000-0000-4000-d2e1-000000000001', 2, 9);
  PERFORM pg_temp.put('fu01', v_fu);
  f := pg_temp.fu(v_fu);
  v_appt := f.appointment_id;

  -- T1: booked = scheduled, not done.
  IF f.status <> 'Upcoming' OR f.closed_at IS NOT NULL THEN RAISE EXCEPTION 'FAIL T1: booked follow-up must stay open'; END IF;
  SELECT * INTO st FROM public.follow_up_recommendations_with_state WHERE id = '00000000-0000-4000-d2e1-000000000001';
  IF st.status <> 'Scheduled' OR st.effective_status <> 'Scheduled' OR st.attendance_pending THEN
    RAISE EXCEPTION 'FAIL T1: recommendation effective state %/%/%', st.status, st.effective_status, st.attendance_pending;
  END IF;
  IF (SELECT scheduled FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c01')) <> 1
     OR (SELECT completed FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c01')) <> 0 THEN
    RAISE EXCEPTION 'FAIL T1: counts after booking';
  END IF;

  -- Reminder 1 is sent before the session; reminder 2 is still pending.
  SELECT id INTO v_r1 FROM public.appointment_reminders WHERE appointment_id = v_appt AND reminder_number = 1;
  PERFORM public.record_reminder_delivery(v_r1, 'Sent');

  -- Start passes without attendance: still open, still linked.
  PERFORM pg_temp.backdate(v_appt, 3);
  f := pg_temp.fu(v_fu);
  IF f.status <> 'Upcoming' OR f.appointment_id IS DISTINCT FROM v_appt THEN RAISE EXCEPTION 'FAIL T1: started, no attendance'; END IF;
  SELECT * INTO st FROM public.follow_up_recommendations_with_state WHERE id = '00000000-0000-4000-d2e1-000000000001';
  IF st.effective_status <> 'Scheduled' OR NOT st.attendance_pending THEN RAISE EXCEPTION 'FAIL T1: attendance_pending'; END IF;
  IF (SELECT awaiting_attendance FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c01')) <> 1 THEN
    RAISE EXCEPTION 'FAIL T1: awaiting_attendance count';
  END IF;
  RAISE NOTICE 'PASS T1: a booked follow-up (also after its start time) is scheduled, not completed';

  -- T2: attended.
  PERFORM public.record_attendance(v_appt, true, 'Attended');
  f := pg_temp.fu(v_fu);
  IF f.status <> 'Completed' OR f.closed_at IS NULL OR f.closed_by IS DISTINCT FROM '00000000-0000-4000-a0e1-0000000000a1'::uuid
     OR f.appointment_id IS DISTINCT FROM v_appt
     OR f.session_id IS DISTINCT FROM (SELECT id FROM public.sessions WHERE appointment_id = v_appt)
     OR position('Closed automatically' IN f.notes) = 0 THEN
    RAISE EXCEPTION 'FAIL T2: follow-up not closed correctly (status %, closed_by %)', f.status, f.closed_by;
  END IF;
  IF pg_temp.sync_logs(v_fu, 'Follow-up completed:%') <> 1 THEN RAISE EXCEPTION 'FAIL T2: completion not logged once'; END IF;
  -- Recommendation row untouched; effective Completed.
  SELECT * INTO st FROM public.follow_up_recommendations_with_state WHERE id = '00000000-0000-4000-d2e1-000000000001';
  IF st.status <> 'Scheduled' OR st.appointment_id IS DISTINCT FROM v_appt OR st.effective_status <> 'Completed' OR st.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL T2: recommendation % / effective %', st.status, st.effective_status;
  END IF;
  -- History intact; reminders: Sent stays Sent, pending one cancelled by the existing trigger.
  IF (SELECT status FROM public.appointments WHERE id = v_appt) <> 'Completed'
     OR (SELECT status FROM public.sessions WHERE appointment_id = v_appt) <> 'Completed'
     OR (SELECT delivery_status FROM public.appointment_reminders WHERE id = v_r1) <> 'Sent'
     OR (SELECT delivery_status FROM public.appointment_reminders WHERE appointment_id = v_appt AND reminder_number = 2) <> 'Cancelled' THEN
    RAISE EXCEPTION 'FAIL T2: history or reminders changed unexpectedly';
  END IF;
  IF EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = pg_temp.id('c01') AND follow_up_type = 'Type B') THEN
    RAISE EXCEPTION 'FAIL T2: a Type B was created';
  END IF;
  IF (SELECT completed FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c01')) <> 1 THEN
    RAISE EXCEPTION 'FAIL T2: completed count';
  END IF;

  -- T11 (retry): attendance again is refused and changes nothing.
  v_logs := (SELECT count(*) FROM public.activity_log);
  PERFORM pg_temp.expect_error(format('SELECT public.record_attendance(%L, true)', v_appt), 'P0001', 'T11 repeat attendance');
  IF (SELECT updated_at FROM public.follow_ups WHERE id = v_fu) <> f.updated_at OR (SELECT count(*) FROM public.activity_log) <> v_logs THEN
    RAISE EXCEPTION 'FAIL T11: repeat attendance changed something';
  END IF;
  RAISE NOTICE 'PASS T2: attended linked Follow-up session closes the follow-up; recommendation row and reminder history untouched';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T3. Missed (C02, with R02): reopened, links cleared, no Type B, bookable again
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  v_fu uuid;
  v_appt uuid;
  v_ses uuid;
  v_new uuid;
  st record;
  -- Milestone 2 part 1 (20261206120000) closes the documented gap below: a miss reopens the recommendation.
  v_part1 boolean := position('kappiness-m2p1:missed-reopens-recommendation' IN
    (SELECT prosrc FROM pg_proc WHERE oid = 'public._sync_follow_ups_for_appointment(uuid)'::regprocedure)) > 0;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c02'), '00000000-0000-4000-d2e1-000000000002', 2, 11);
  f := pg_temp.fu(v_fu);
  v_appt := f.appointment_id;
  v_ses := f.session_id;
  PERFORM pg_temp.backdate(v_appt, 5);
  PERFORM public.record_attendance(v_appt, false, NULL);

  f := pg_temp.fu(v_fu);
  IF f.status <> 'Upcoming' OR f.closed_at IS NOT NULL OR f.appointment_id IS NOT NULL OR f.session_id IS NOT NULL
     OR f.proposed_starts_at IS NOT NULL OR f.proposed_service_id IS NOT NULL OR f.confirmation_status <> 'Not Requested'
     OR f.recommendation_id IS DISTINCT FROM '00000000-0000-4000-d2e1-000000000002'::uuid THEN
    RAISE EXCEPTION 'FAIL T3: not reopened (status %, appt %, conf %)', f.status, f.appointment_id, f.confirmation_status;
  END IF;
  IF (SELECT status FROM public.appointments WHERE id = v_appt) <> 'Missed'
     OR (SELECT status FROM public.sessions WHERE id = v_ses) <> 'Missed' THEN
    RAISE EXCEPTION 'FAIL T3: missed appointment / session history changed';
  END IF;
  IF (SELECT count(*) FROM public.activity_log WHERE entity_type = 'follow_up' AND entity_id = v_fu
        AND action = 'Follow-up reopened: appointment missed'
        AND details ->> 'previous_appointment_id' = v_appt::text AND details ->> 'previous_session_id' = v_ses::text) <> 1 THEN
    RAISE EXCEPTION 'FAIL T3: reopen not logged with the previous links';
  END IF;
  IF EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = pg_temp.id('c02') AND follow_up_type = 'Type B') THEN
    RAISE EXCEPTION 'FAIL T3: a Type B was created automatically';
  END IF;
  SELECT * INTO st FROM public.follow_up_recommendations_with_state WHERE id = '00000000-0000-4000-d2e1-000000000002';
  IF v_part1 THEN
    -- Part 1: the row itself is reopened (as cancel_appointment does); the missed appointment keeps its link.
    IF st.status <> 'Open' OR st.appointment_id IS NOT NULL OR st.effective_status <> 'Open' OR NOT st.needs_scheduling
       OR (SELECT recommendation_id FROM public.appointments WHERE id = v_appt) IS DISTINCT FROM '00000000-0000-4000-d2e1-000000000002'::uuid THEN
      RAISE EXCEPTION 'FAIL T3 (part 1): recommendation % / % / appointment %', st.status, st.effective_status, st.appointment_id;
    END IF;
  ELSIF st.status <> 'Scheduled' OR st.appointment_id IS DISTINCT FROM v_appt OR st.effective_status <> 'Open' OR NOT st.needs_scheduling THEN
    RAISE EXCEPTION 'FAIL T3: recommendation effective state % / %', st.status, st.effective_status;
  END IF;
  IF (SELECT missed FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c02')) <> 1 THEN
    RAISE EXCEPTION 'FAIL T3: missed count';
  END IF;

  -- Bookable again through Sariga's path (it refused before the sync, because appointment_id stayed set).
  PERFORM public.propose_follow_up_slot(v_fu, pg_temp.slot(4, 9), '00000000-0000-4000-f0e1-000000000001', NULL, 'Tentative');
  f := public.confirm_follow_up_slot(v_fu);
  v_new := f.appointment_id;
  IF v_new IS NULL OR v_new = v_appt OR f.session_id IS NULL THEN RAISE EXCEPTION 'FAIL T3: rebooking did not link'; END IF;
  IF v_part1 THEN
    -- Part 1: the reopened recommendation is passed to book_appointment, so the new appointment carries it.
    IF (SELECT recommendation_id FROM public.appointments WHERE id = v_new) IS DISTINCT FROM '00000000-0000-4000-d2e1-000000000002'::uuid
       OR (SELECT status FROM public.follow_up_recommendations WHERE id = '00000000-0000-4000-d2e1-000000000002') <> 'Scheduled'
       OR (SELECT appointment_id FROM public.follow_up_recommendations WHERE id = '00000000-0000-4000-d2e1-000000000002') IS DISTINCT FROM v_new THEN
      RAISE EXCEPTION 'FAIL T3 (part 1): the rebooked appointment is not linked to the reopened recommendation';
    END IF;
  -- Milestone 1 only, documented gap: the recommendation is not Open, so the new appointment is not linked to it.
  ELSIF (SELECT recommendation_id FROM public.appointments WHERE id = v_new) IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL T3: expected the rebooked appointment to carry no recommendation_id (unchanged behaviour)';
  END IF;
  RAISE NOTICE 'PASS T3: missed -> reopened, links cleared, history kept, no Type B, bookable again';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T4. Cancelled (C03, with R03)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  v_fu uuid;
  v_appt uuid;
  st record;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a2'); -- the second staff member
  v_fu := pg_temp.book_fu(pg_temp.id('c03'), '00000000-0000-4000-d2e1-000000000003', 2, 13);
  v_appt := (pg_temp.fu(v_fu)).appointment_id;
  PERFORM public.cancel_appointment(v_appt, 'Client travelling');
  f := pg_temp.fu(v_fu);
  IF f.status <> 'Upcoming' OR f.appointment_id IS NOT NULL OR f.session_id IS NOT NULL OR f.proposed_starts_at IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL T4: not reopened';
  END IF;
  IF pg_temp.sync_logs(v_fu, 'Follow-up reopened: appointment cancelled') <> 1 THEN RAISE EXCEPTION 'FAIL T4: log'; END IF;
  IF (SELECT status FROM public.appointments WHERE id = v_appt) <> 'Cancelled'
     OR (SELECT cancellation_reason FROM public.appointments WHERE id = v_appt) <> 'Client travelling' THEN
    RAISE EXCEPTION 'FAIL T4: cancelled appointment changed';
  END IF;
  SELECT * INTO st FROM public.follow_up_recommendations_with_state WHERE id = '00000000-0000-4000-d2e1-000000000003';
  IF st.status <> 'Open' OR st.appointment_id IS NOT NULL OR st.effective_status <> 'Open' THEN
    RAISE EXCEPTION 'FAIL T4: cancel_appointment behaviour for the recommendation changed';
  END IF;
  IF (SELECT cancelled FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c03')) <> 1 THEN
    RAISE EXCEPTION 'FAIL T4: cancelled count';
  END IF;
  RAISE NOTICE 'PASS T4: cancelled -> reopened, stale links cleared, cancelled record kept';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T5 + T6. Rescheduled (C04, chain A -> B -> C with psychologist change) and reschedule then cancel (C05)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  v_fu uuid;
  a1 uuid;
  a2 uuid;
  a3 uuid;
  s1 uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c04'), NULL, 2, 15);
  f := pg_temp.fu(v_fu);
  a1 := f.appointment_id;
  s1 := f.session_id;

  a2 := (public.reschedule_appointment(a1, pg_temp.slot(3, 15), NULL, 'Client asked')).id;
  f := pg_temp.fu(v_fu);
  IF f.appointment_id IS DISTINCT FROM a2 OR f.session_id IS DISTINCT FROM (SELECT id FROM public.sessions WHERE appointment_id = a2)
     OR f.proposed_starts_at <> pg_temp.slot(3, 15) OR f.due_on <> (pg_temp.slot(3, 15) AT TIME ZONE 'Asia/Kolkata')::date
     OR f.status <> 'Upcoming' THEN
    RAISE EXCEPTION 'FAIL T5: not moved to the replacement (appt %, session %)', f.appointment_id, f.session_id;
  END IF;
  IF (SELECT status FROM public.appointments WHERE id = a1) <> 'Rescheduled'
     OR (SELECT status FROM public.sessions WHERE id = s1) <> 'Cancelled' THEN
    RAISE EXCEPTION 'FAIL T5: original appointment / session history changed';
  END IF;
  IF (SELECT count(*) FROM public.activity_log WHERE entity_type = 'follow_up' AND entity_id = v_fu
        AND action = 'Follow-up moved to rescheduled appointment' AND details ->> 'previous_appointment_id' = a1::text) <> 1 THEN
    RAISE EXCEPTION 'FAIL T5: move not logged';
  END IF;

  -- Second reschedule, to psychologist P2.
  a3 := (public.reschedule_appointment(a2, pg_temp.slot(5, 10), '00000000-0000-4000-b0e1-000000000002', NULL)).id;
  f := pg_temp.fu(v_fu);
  IF f.appointment_id IS DISTINCT FROM a3 OR f.psychologist_id <> '00000000-0000-4000-b0e1-000000000002'
     OR f.session_id IS DISTINCT FROM (SELECT id FROM public.sessions WHERE appointment_id = a3) THEN
    RAISE EXCEPTION 'FAIL T5: chain / psychologist not followed';
  END IF;
  IF (SELECT session_type FROM public.sessions WHERE appointment_id = a3) <> 'Follow-up' THEN
    RAISE EXCEPTION 'FAIL T5: reschedule_appointment no longer keeps the session type';
  END IF;
  PERFORM pg_temp.backdate(a3, 7);
  PERFORM public.record_attendance(a3, true, NULL);
  IF (pg_temp.fu(v_fu)).status <> 'Completed' THEN RAISE EXCEPTION 'FAIL T5: completing the replacement'; END IF;
  -- Only the attended replacement counts; the rescheduled originals are not counted anywhere.
  IF (SELECT row(completed, scheduled, awaiting_attendance, missed, cancelled)::text FROM public.client_follow_up_session_counts
      WHERE client_id = pg_temp.id('c04')) <> '(1,0,0,0,0)' THEN
    RAISE EXCEPTION 'FAIL T5: counts after reschedule chain';
  END IF;
  RAISE NOTICE 'PASS T5: rescheduled -> moved to replacement appointment/session along the chain, history kept';

  -- T6: reschedule then cancel.
  v_fu := pg_temp.book_fu(pg_temp.id('c05'), NULL, 2, 17);
  a1 := (pg_temp.fu(v_fu)).appointment_id;
  a2 := (public.reschedule_appointment(a1, pg_temp.slot(3, 17), NULL, NULL)).id;
  PERFORM public.cancel_appointment(a2, 'No longer needed this week');
  f := pg_temp.fu(v_fu);
  IF f.appointment_id IS NOT NULL OR f.session_id IS NOT NULL OR f.status <> 'Upcoming' THEN
    RAISE EXCEPTION 'FAIL T6: reschedule then cancel did not reopen';
  END IF;
  RAISE NOTICE 'PASS T6: reschedule then cancel -> reopened';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T7 + T16. Completed session that is not 'Follow-up' (C06); session type audit
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  v_fu uuid;
  v_appt uuid;
  v_ses uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c06'), NULL, 2, 19);
  f := pg_temp.fu(v_fu);
  v_appt := f.appointment_id;
  v_ses := f.session_id;

  -- T16: re-sending the same type (SessionEditor does) and an outcome-only edit write no audit row.
  PERFORM public.update_session(v_ses, 'Follow-up', 'Booked', NULL, NULL, NULL);
  PERFORM public.update_session(v_ses, NULL, 'Booked again', NULL, NULL, NULL);
  IF EXISTS (SELECT 1 FROM public.activity_log WHERE entity_type = 'session' AND entity_id = v_ses) THEN
    RAISE EXCEPTION 'FAIL T16: audit row without a type change';
  END IF;
  PERFORM public.update_session(v_ses, 'Regular', NULL, NULL, NULL, NULL);
  IF (SELECT count(*) FROM public.activity_log WHERE entity_type = 'session' AND entity_id = v_ses
        AND action = 'Session type changed' AND details ->> 'from' = 'Follow-up' AND details ->> 'to' = 'Regular'
        AND actor = '00000000-0000-4000-a0e1-0000000000a1'::uuid AND client_id = pg_temp.id('c06')) <> 1 THEN
    RAISE EXCEPTION 'FAIL T16: type change not audited';
  END IF;
  IF (SELECT session_type FROM public.sessions WHERE id = v_ses) <> 'Regular' THEN
    RAISE EXCEPTION 'FAIL T16: update_session behaviour changed';
  END IF;
  RAISE NOTICE 'PASS T16: session type changes are audited; unchanged re-sends are not';

  PERFORM pg_temp.backdate(v_appt, 9);
  PERFORM public.record_attendance(v_appt, true, NULL);
  f := pg_temp.fu(v_fu);
  IF f.status <> 'Upcoming' OR f.closed_at IS NOT NULL OR f.appointment_id IS DISTINCT FROM v_appt THEN
    RAISE EXCEPTION 'FAIL T7: a non-Follow-up session satisfied the follow-up';
  END IF;
  IF pg_temp.sync_logs(v_fu, 'Follow-up needs review:%') <> 1 THEN RAISE EXCEPTION 'FAIL T7: review not logged once'; END IF;
  IF EXISTS (SELECT 1 FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c06')) THEN
    RAISE EXCEPTION 'FAIL T7: a Regular session was counted as a follow-up session';
  END IF;
  RAISE NOTICE 'PASS T7: completed non-Follow-up session does not satisfy; flagged once for review';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T8. Closed follow-ups and Type B are never touched (C07)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  before_row public.follow_ups;
  v_fu uuid;
  v_b uuid;
  v_appt uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c07'), NULL, 6, 9);
  v_appt := (pg_temp.fu(v_fu)).appointment_id;
  -- A Type B contact task through Sariga's 'No Response' rule.
  PERFORM public.set_follow_up_communication_status(v_fu, 'No Response', 'No answer');
  SELECT id INTO v_b FROM public.follow_ups WHERE client_id = pg_temp.id('c07') AND follow_up_type = 'Type B';
  PERFORM public.close_follow_up(v_fu, 'No Follow-up Required', 'Psychologist decided no follow-up');
  before_row := pg_temp.fu(v_fu);
  PERFORM public.cancel_appointment(v_appt, 'Not needed');
  f := pg_temp.fu(v_fu);
  IF f IS DISTINCT FROM before_row THEN RAISE EXCEPTION 'FAIL T8: a closed follow-up was changed'; END IF;
  IF (SELECT status FROM public.follow_ups WHERE id = v_b) <> 'Contact Needed'
     OR (SELECT count(*) FROM public.follow_ups WHERE client_id = pg_temp.id('c07') AND follow_up_type = 'Type B') <> 1 THEN
    RAISE EXCEPTION 'FAIL T8: Type B changed or duplicated';
  END IF;
  RAISE NOTICE 'PASS T8: closed follow-ups and Type B contact tasks untouched';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T9. Two open follow-ups linked to one appointment (legacy rows inserted outside the functions, C08)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_fu uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_fu := pg_temp.book_fu(pg_temp.id('c08'), NULL, 6, 11);
  PERFORM pg_temp.put('fu08', v_fu);
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO public.follow_ups (follow_up_type, status, appointment_id, session_id, client_id, psychologist_id, due_on, created_by)
SELECT 'Type A', 'Upcoming', f.appointment_id, f.session_id, f.client_id, f.psychologist_id, f.due_on, NULL
FROM public.follow_ups AS f WHERE f.id = pg_temp.id('fu08');
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_appt uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  v_appt := (pg_temp.fu(pg_temp.id('fu08'))).appointment_id;
  PERFORM pg_temp.backdate(v_appt, 11);
  PERFORM public.record_attendance(v_appt, false, NULL);
  IF (SELECT count(*) FROM public.follow_ups WHERE client_id = pg_temp.id('c08')) <> 2
     OR EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = pg_temp.id('c08') AND (appointment_id IS NOT NULL OR session_id IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = pg_temp.id('c08') AND status <> 'Upcoming') THEN
    RAISE EXCEPTION 'FAIL T9: both legacy follow-ups must be reopened and kept';
  END IF;
  RAISE NOTICE 'PASS T9: several open follow-ups on one appointment are all reopened; nothing deleted';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T10. Permissions (C09)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_fu uuid;
  v_appt uuid;
BEGIN
  -- Every active staff member (not only admins) can schedule: S2 is plain 'staff'.
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a2');
  v_fu := pg_temp.book_fu(pg_temp.id('c09'), NULL, 6, 13);
  v_appt := (pg_temp.fu(v_fu)).appointment_id;
  PERFORM pg_temp.backdate(v_appt, 13);

  -- Another psychologist is refused by record_attendance itself; nothing synced.
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a4');
  PERFORM pg_temp.expect_error(format('SELECT public.record_attendance(%L, true)', v_appt), '42501', 'T10 other psychologist');
  -- A signed-in non-member cannot book or call the internals.
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a5');
  PERFORM pg_temp.expect_error(format('SELECT public.record_attendance(%L, false)', v_appt), '42501', 'T10 non-member attendance');
  PERFORM pg_temp.expect_error(format('SELECT public._sync_follow_ups_for_appointment(%L)', v_appt), '42501', 'T10 internal sync');
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  PERFORM pg_temp.expect_error(format('SELECT public._sync_follow_ups_for_appointment(%L)', v_appt), '42501', 'T10 staff internal sync');
  PERFORM pg_temp.expect_error(format('UPDATE public.follow_ups SET status = %L WHERE id = %L', 'Completed', v_fu), '42501', 'T10 direct update');
  IF (pg_temp.fu(v_fu)).status <> 'Upcoming' THEN RAISE EXCEPTION 'FAIL T10: changed by a refused call'; END IF;

  -- The appointment's own psychologist records attendance: the follow-up closes (system action inside record_attendance).
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a3');
  PERFORM public.record_attendance(v_appt, true, NULL);
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  IF (pg_temp.fu(v_fu)).status <> 'Completed' OR (pg_temp.fu(v_fu)).closed_by <> '00000000-0000-4000-a0e1-0000000000a3'::uuid THEN
    RAISE EXCEPTION 'FAIL T10: psychologist-recorded attendance did not sync';
  END IF;
  RAISE NOTICE 'PASS T10: permissions unchanged; internals not callable; every staff member schedules';
END
$$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
BEGIN
  PERFORM pg_temp.expect_error('SELECT 1 FROM public.client_follow_up_session_counts', '42501', 'T10 anon counts');
  PERFORM pg_temp.expect_error('SELECT 1 FROM public.follow_up_recommendations_with_state', '42501', 'T10 anon recommendations');
  RAISE NOTICE 'PASS T10b: anon cannot read the new views';
END
$$;
RESET ROLE;

/* ---------------------------------------------------------------------------------------------
   T10c. Psychologist sees only own rows through the security_invoker views
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a4'); -- P2: only C04's replacement session is theirs
  IF EXISTS (SELECT 1 FROM public.client_follow_up_session_counts WHERE client_id <> pg_temp.id('c04'))
     OR NOT EXISTS (SELECT 1 FROM public.client_follow_up_session_counts WHERE client_id = pg_temp.id('c04')) THEN
    RAISE EXCEPTION 'FAIL T10c: psychologist scope of counts';
  END IF;
  IF EXISTS (SELECT 1 FROM public.follow_up_recommendations_with_state) THEN
    RAISE EXCEPTION 'FAIL T10c: P2 must not see P1 recommendations';
  END IF;
  RAISE NOTICE 'PASS T10c: views follow the caller''s RLS';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T12 + T13. create_recommendation repeats; legacy duplicates kept (C11)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  r1 public.follow_up_recommendations;
  r2 public.follow_up_recommendations;
  r3 public.follow_up_recommendations;
  v_ses uuid := '00000000-0000-4000-e0e1-000000000011';
  v_lead uuid := '00000000-0000-4000-c0e1-000000000011';
  v_acts integer;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1'); -- staff can read lead history
  v_acts := (SELECT count(*) FROM public.lead_activities WHERE lead_id = v_lead);
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a3'); -- P1, the session's psychologist
  r1 := public.create_recommendation(v_ses, 'Review sleep plan', current_date + 5, '10:00', 'High');
  r2 := public.create_recommendation(v_ses, '  review SLEEP plan ', current_date + 5, '10:00', 'High'); -- retry
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  IF r2.id <> r1.id OR (SELECT count(*) FROM public.follow_up_recommendations WHERE session_id = v_ses) <> 1
     OR (SELECT count(*) FROM public.lead_activities WHERE lead_id = v_lead) <> v_acts + 1 THEN
    RAISE EXCEPTION 'FAIL T12: exact repeat created a duplicate';
  END IF;
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a3');
  r3 := public.create_recommendation(v_ses, 'Review sleep plan', current_date + 6, '10:00', 'High'); -- other date
  IF r3.id = r1.id THEN RAISE EXCEPTION 'FAIL T12: a different recommendation was merged'; END IF;
  r3 := public.create_recommendation(v_ses, 'Parent session', current_date + 5, NULL, 'Normal');
  IF (SELECT count(*) FROM public.follow_up_recommendations WHERE session_id = v_ses) <> 3 THEN
    RAISE EXCEPTION 'FAIL T12: different recommendations must be allowed';
  END IF;
  -- Existing validations unchanged.
  PERFORM pg_temp.expect_error(format('SELECT public.create_recommendation(%L, %L, current_date - 1)', v_ses, 'Late'), '22023', 'T12 past date');
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  PERFORM pg_temp.expect_error(format('SELECT public.create_recommendation(%L, %L, current_date + 3)', v_ses, 'Staff'), '42501', 'T12 staff');

  -- Once booked (no longer Open), the same text again is a new recommendation (only Open ones are merged).
  PERFORM public.book_appointment(pg_temp.id('c11'), '00000000-0000-4000-b0e1-000000000001', '00000000-0000-4000-f0e1-000000000001',
                                  pg_temp.slot(7, 9), NULL, r1.id, NULL);
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a3');
  r2 := public.create_recommendation(v_ses, 'Review sleep plan', current_date + 5, '10:00', 'High');
  IF r2.id = r1.id THEN RAISE EXCEPTION 'FAIL T12: a Scheduled recommendation was returned as a repeat'; END IF;

  -- T13: effective state and duplicate visibility.
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  IF (SELECT effective_status FROM public.follow_up_recommendations_with_state WHERE id = r1.id) <> 'Scheduled'
     OR (SELECT open_or_scheduled_on_session FROM public.follow_up_recommendations_with_state WHERE id = r1.id) <> 4 THEN
    RAISE EXCEPTION 'FAIL T13: effective state / duplicate count';
  END IF;
  RAISE NOTICE 'PASS T12: exact repeats return the existing Open recommendation; different ones are allowed';
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
-- Legacy exact duplicates (as in production report row 84) are kept and only reported.
INSERT INTO public.follow_up_recommendations (id, session_id, client_id, psychologist_id, recommendation, recommended_date)
SELECT ('00000000-0000-4000-d2e1-0000000000' || n)::uuid, s.id, s.client_id, s.psychologist_id, 'Legacy duplicate', current_date + 9
FROM public.sessions AS s, unnest(ARRAY['51', '52']) AS n WHERE s.id = '00000000-0000-4000-e0e1-000000000012';
INSERT INTO public.follow_up_recommendations (id, session_id, client_id, psychologist_id, recommendation, recommended_date, status, completed_at)
SELECT '00000000-0000-4000-d2e1-000000000053', s.id, s.client_id, s.psychologist_id, 'Not needed', current_date + 9, 'Dismissed', now()
FROM public.sessions AS s WHERE s.id = '00000000-0000-4000-e0e1-000000000012';
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  r public.follow_up_recommendations;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a3');
  r := public.create_recommendation('00000000-0000-4000-e0e1-000000000012', 'Legacy duplicate', current_date + 9);
  IF r.id NOT IN ('00000000-0000-4000-d2e1-000000000051', '00000000-0000-4000-d2e1-000000000052')
     OR (SELECT count(*) FROM public.follow_up_recommendations WHERE session_id = '00000000-0000-4000-e0e1-000000000012') <> 3 THEN
    RAISE EXCEPTION 'FAIL T12: legacy duplicates must be kept and reused, never deleted';
  END IF;
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  IF (SELECT array_agg(effective_status || ':' || open_or_scheduled_on_session ORDER BY id)::text
      FROM public.follow_up_recommendations_with_state WHERE session_id = '00000000-0000-4000-e0e1-000000000012')
     <> '{Open:2,Open:2,Dismissed:2}' THEN
    RAISE EXCEPTION 'FAIL T13: legacy duplicate reporting';
  END IF;
  RAISE NOTICE 'PASS T13: effective state view; legacy duplicates visible, kept, not deleted';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T14. Follow-up session counts (C12): only session_type = 'Follow-up'
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  c uuid := pg_temp.id('c12');
  p uuid := '00000000-0000-4000-b0e1-000000000001';
  svc uuid := '00000000-0000-4000-f0e1-000000000001';
  a uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a1');
  a := (public.book_appointment(c, p, svc, pg_temp.slot(8, 9), NULL, NULL, 'Follow-up')).id;   -- attended
  PERFORM pg_temp.backdate(a, 15);
  PERFORM public.record_attendance(a, true, NULL);
  a := (public.book_appointment(c, p, svc, pg_temp.slot(8, 11), NULL, NULL, 'Regular')).id;    -- Regular attended: never counted
  PERFORM pg_temp.backdate(a, 17);
  PERFORM public.record_attendance(a, true, NULL);
  a := (public.book_appointment(c, p, svc, pg_temp.slot(8, 13), NULL, NULL, 'Follow-up')).id;  -- missed
  PERFORM pg_temp.backdate(a, 19);
  PERFORM public.record_attendance(a, false, NULL);
  a := (public.book_appointment(c, p, svc, pg_temp.slot(8, 15), NULL, NULL, 'Follow-up')).id;  -- cancelled
  PERFORM public.cancel_appointment(a, 'Cancelled by client');
  a := (public.book_appointment(c, p, svc, pg_temp.slot(8, 17), NULL, NULL, 'Follow-up')).id;  -- rescheduled -> scheduled
  PERFORM public.reschedule_appointment(a, pg_temp.slot(9, 17), NULL, NULL);
  a := (public.book_appointment(c, p, svc, pg_temp.slot(8, 19), NULL, NULL, 'Follow-up')).id;  -- start passed, no attendance
  PERFORM pg_temp.backdate(a, 21);
  IF (SELECT row(completed, scheduled, awaiting_attendance, missed, cancelled)::text
      FROM public.client_follow_up_session_counts WHERE client_id = c) <> '(1,1,1,1,1)' THEN
    RAISE EXCEPTION 'FAIL T14: counts are %', (SELECT row(completed, scheduled, awaiting_attendance, missed, cancelled)::text
      FROM public.client_follow_up_session_counts WHERE client_id = c);
  END IF;
  IF (SELECT next_scheduled_at FROM public.client_follow_up_session_counts WHERE client_id = c) <> pg_temp.slot(9, 17)
     OR (SELECT last_completed_at FROM public.client_follow_up_session_counts WHERE client_id = c) IS NULL THEN
    RAISE EXCEPTION 'FAIL T14: next / last dates';
  END IF;
  -- The Initial origin session is not counted either, and nothing was reclassified.
  IF (SELECT session_type FROM public.sessions WHERE id = '00000000-0000-4000-e0e1-000000000012') <> 'Initial' THEN
    RAISE EXCEPTION 'FAIL T14: a historical session was reclassified';
  END IF;
  -- No follow_ups row existed for these bookings: the sync changed none and logged nothing.
  IF EXISTS (SELECT 1 FROM public.follow_ups WHERE client_id = c)
     OR EXISTS (SELECT 1 FROM public.activity_log WHERE entity_type = 'follow_up' AND client_id = c) THEN
    RAISE EXCEPTION 'FAIL T14: unexpected follow-up rows';
  END IF;
  RAISE NOTICE 'PASS T14: counts by session_type = Follow-up only (completed / scheduled / awaiting / missed / cancelled)';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T15. Regression: normal booking / rescheduling / cancellation / protections (C13, C14)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  p uuid := '00000000-0000-4000-b0e1-000000000001';
  svc uuid := '00000000-0000-4000-f0e1-000000000001';
  a public.appointments;
  b public.appointments;
  v_logs integer := (SELECT count(*) FROM public.activity_log WHERE entity_type = 'follow_up');
  v_hold uuid;
BEGIN
  PERFORM pg_temp.as_user('00000000-0000-4000-a0e1-0000000000a2');
  a := public.book_appointment(pg_temp.id('c13'), p, svc, pg_temp.slot(10, 9));
  IF a.status <> 'Scheduled' OR (SELECT session_type FROM public.sessions WHERE appointment_id = a.id) <> 'Regular' THEN
    RAISE EXCEPTION 'FAIL T15: default booking changed';
  END IF;
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.id('c14'), p, svc, pg_temp.slot(10, 9)),
    '23P01', 'T15 double booking');
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, now() - interval ''1 hour'')', pg_temp.id('c14'), p, svc),
    'P0001', 'T15 past booking');
  b := public.reschedule_appointment(a.id, pg_temp.slot(10, 11), NULL, 'Moved');
  IF b.rescheduled_from_id <> a.id OR (SELECT status FROM public.appointments WHERE id = a.id) <> 'Rescheduled'
     OR (SELECT status FROM public.sessions WHERE appointment_id = b.id) <> 'Scheduled' THEN
    RAISE EXCEPTION 'FAIL T15: rescheduling changed';
  END IF;
  PERFORM public.confirm_appointment(b.id);
  PERFORM public.cancel_appointment(b.id, 'Regression cancel');
  IF (SELECT status FROM public.sessions WHERE appointment_id = b.id) <> 'Cancelled' THEN RAISE EXCEPTION 'FAIL T15: cancel'; END IF;
  -- A held follow-up slot still blocks a normal booking (Sariga's hold trigger unchanged).
  SELECT id INTO v_hold FROM public.create_follow_up(pg_temp.id('c14'), 'Type A', NULL);
  PERFORM public.propose_follow_up_slot(v_hold, pg_temp.slot(11, 9), svc, NULL, 'Tentative');
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.id('c13'), p, svc, pg_temp.slot(11, 9)),
    'P0001', 'T15 held slot');
  PERFORM public.release_follow_up_slot(v_hold, false, NULL);
  IF (SELECT count(*) FROM public.activity_log WHERE entity_type = 'follow_up') <> v_logs THEN
    RAISE EXCEPTION 'FAIL T15: normal appointment work wrote follow-up sync rows';
  END IF;
  RAISE NOTICE 'PASS T15: booking, rescheduling, confirmation, cancellation, overlap and hold protections unchanged';
END
$$;
RESET ROLE;

/* ---------------------------------------------------------------------------------------------
   T11. Idempotency: re-running the sync for every appointment changes nothing and logs nothing (owner)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_logs integer := (SELECT count(*) FROM public.activity_log);
  v_snapshot text := (SELECT string_agg(f::text, '|' ORDER BY f.id) FROM public.follow_ups AS f);
  v_changed integer;
BEGIN
  SELECT coalesce(sum(public._sync_follow_ups_for_appointment(a.id)), 0) INTO v_changed FROM public.appointments AS a;
  IF v_changed <> 0 OR (SELECT count(*) FROM public.activity_log) <> v_logs
     OR (SELECT string_agg(f::text, '|' ORDER BY f.id) FROM public.follow_ups AS f) <> v_snapshot THEN
    RAISE EXCEPTION 'FAIL T11: sync is not idempotent (% changed)', v_changed;
  END IF;
  RAISE NOTICE 'PASS T11: re-running the sync changes nothing';
END
$$;

ROLLBACK;
