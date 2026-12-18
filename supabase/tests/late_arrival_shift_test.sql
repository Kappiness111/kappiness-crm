-- Kappiness CRM: tests for Task 3, late arrival (supabase/proposed/20261218150000_late_arrival_shift.sql).
-- Owner: Aswathy (backend / database).
--
-- RUN ONLY ON A DISPOSABLE DATABASE. NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS
--   The production path (supabase/test-bootstrap/README.md, then every file in supabase/migrations in production
--   order: 202612040001 after 20261205120000), then supabase/proposed/20261218150000_late_arrival_shift.sql.
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
-- Every scenario uses its own clinic day (2-10 days ahead), so the appointments are always in the future.
--
-- WHAT IS COVERED
--   T0  catalog: function settings and grants, the two new columns and their pair rule
--   T1  client on time (arrived 30 s after the start): nothing moves, nothing recorded
--   T2  15 minutes late: the psychologist's later Scheduled and Confirmed appointments that day move 15 minutes
--       (same ids, statuses, confirmation and client), with their sessions and Pending reminders; the late
--       client's own appointment, its arrival, an earlier attended appointment, another psychologist's and another
--       day's appointments do not change
--   T3  the same arrival again: already_applied, nothing moves a second time
--   T4  a conflict (the last appointment would end after working hours): refused with every conflict named,
--       nothing moved, nothing recorded
--   T5  a blocked period (leave) in the way: refused, nothing moved
--   T6  arrival after the appointment's end time is refused; no arrival is refused; another psychologist and a
--       non-member cannot apply a shift
--   T7  a Completed appointment cannot trigger a shift, even with a late arrival recorded
--   T8  ticking "Client arrived" through update_session_checklist (the checklist path) moves nothing by itself:
--       only the "Arrived" button calls apply_late_arrival_shift (checked in tests/late-arrival.test.mjs)
-- Duplicate protection is T3; all-or-nothing on a conflict is T4 and T5.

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

/* T0. Catalog */
DO $$
BEGIN
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.apply_late_arrival_shift(uuid)'::regprocedure)
     OR (SELECT proconfig FROM pg_proc WHERE oid = 'public.apply_late_arrival_shift(uuid)'::regprocedure)
        IS DISTINCT FROM ARRAY['search_path=public']
     OR has_function_privilege('anon', 'public.apply_late_arrival_shift(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.apply_late_arrival_shift(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL T0: apply_late_arrival_shift must be SECURITY DEFINER, search_path=public, authenticated only';
  END IF;
  IF (SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY column_name) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'session_checklists' AND column_name LIKE 'late_shift%')
     IS DISTINCT FROM 'late_shift_applied_at:timestamp with time zone,late_shift_minutes:integer' THEN
    RAISE EXCEPTION 'FAIL T0: session_checklists late_shift columns';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.session_checklists'::regclass
                 AND conname = 'session_checklists_late_shift_pair') THEN
    RAISE EXCEPTION 'FAIL T0: session_checklists_late_shift_pair missing';
  END IF;
  RAISE NOTICE 'PASS T0: function settings and grants, columns, pair rule';
END
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (as the table owner, no JWT)
   --------------------------------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);

INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a300-000000000001', 'la-staff@test.invalid',     'authenticated', 'authenticated'),
  ('00000000-0000-4000-a300-000000000002', 'la-psych-a@test.invalid',   'authenticated', 'authenticated'),
  ('00000000-0000-4000-a300-000000000003', 'la-psych-b@test.invalid',   'authenticated', 'authenticated'),
  ('00000000-0000-4000-a300-000000000004', 'la-nonmember@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a300-000000000001', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b300-00000000000a', 'LA Psychologist A', '+910000300001', true, '00000000-0000-4000-a300-000000000002'),
  ('00000000-0000-4000-b300-00000000000b', 'LA Psychologist B', '+910000300002', true, '00000000-0000-4000-a300-000000000003');
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT p, d, '06:00', '22:00', true
FROM unnest(ARRAY['00000000-0000-4000-b300-00000000000a', '00000000-0000-4000-b300-00000000000b']::uuid[]) AS p,
     generate_series(1, 7) AS d;
-- A 50 + 10 session of its own, so the times below do not depend on the clinic's service lengths.
INSERT INTO public.services (name, duration_minutes, buffer_minutes, is_active) VALUES ('LA test session', 50, 10, true);

-- Clients come from Confirmed leads (the existing client sync), one per appointment slot used below.
INSERT INTO public.leads (full_name, phone, source, status, assigned_psychologist_id)
SELECT 'LA client ' || n, '+9177' || lpad(n::text, 8, '0'), 'Other', 'Confirmed',
       CASE WHEN n = 6 THEN '00000000-0000-4000-b300-00000000000b' ELSE '00000000-0000-4000-b300-00000000000a' END::uuid
FROM generate_series(1, 20) AS n;

-- Clinic-local time helper: day offset from today (Asia/Kolkata) and HH:MI.
CREATE FUNCTION pg_temp.at(p_day integer, p_time text) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + make_interval(days => p_day) + p_time::time)
          AT TIME ZONE 'Asia/Kolkata');
$$;
CREATE FUNCTION pg_temp.client(p_n integer) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT c.id FROM public.clients AS c WHERE c.full_name = 'LA client ' || p_n;
$$;

CREATE TEMP TABLE _la (key text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON _la TO authenticated;

-- Book as staff with the existing RPC (creates the session row and the reminders).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a300-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  svc uuid := (SELECT id FROM public.services WHERE name = 'LA test session');
  a uuid := '00000000-0000-4000-b300-00000000000a';
  b uuid := '00000000-0000-4000-b300-00000000000b';
  b_ record;
BEGIN
  FOR b_ IN SELECT * FROM (VALUES
      -- T1 on time (day 2)
      ('t1_late', a, 2, '10:00', 1), ('t1_next', a, 2, '11:00', 2),
      -- T2 15 minutes late (day 3), plus another psychologist that day and the same psychologist the next day
      ('t2_early', a, 3, '08:00', 3), ('t2_late', a, 3, '10:00', 4), ('t2_next', a, 3, '11:00', 5),
      ('t2_other_psych', b, 3, '11:00', 6), ('t2_after', a, 3, '13:00', 7), ('t2_next_day', a, 4, '11:00', 8),
      -- T4 conflict with working hours (day 5): 21:00 + 15 min ends 22:05, after 22:00
      ('t4_late', a, 5, '10:00', 9), ('t4_next', a, 5, '11:00', 10), ('t4_last', a, 5, '21:00', 11),
      -- T5 blocked period in the way (day 6)
      ('t5_late', a, 6, '10:00', 12), ('t5_next', a, 6, '11:00', 13),
      -- T6 arrival after the end (day 7), no arrival (day 8)
      ('t6_late', a, 7, '10:00', 14), ('t6_next', a, 7, '11:00', 15), ('t6_none', a, 8, '10:00', 16),
      -- T7 Completed appointment with a late arrival (day 9); T8 checklist tick (day 10)
      ('t7_done', a, 9, '10:00', 17), ('t7_next', a, 9, '11:00', 18),
      ('t8_late', a, 10, '10:00', 19), ('t8_next', a, 10, '11:00', 20)
    ) AS t(key, psych, day, at, n) LOOP
    INSERT INTO _la VALUES (b_.key,
      (public.book_appointment(pg_temp.client(b_.n), b_.psych, svc, pg_temp.at(b_.day, b_.at), NULL, NULL, NULL)).id);
  END LOOP;
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

-- Confirmed (with its confirmation details) and an attended earlier appointment, as the owner.
UPDATE public.appointments SET status = 'Confirmed', confirmed_at = now(), confirmed_by_name = 'LA staff'
WHERE id IN (SELECT id FROM _la WHERE key IN ('t2_next', 't4_next'));
UPDATE public.appointments SET status = 'Completed', attendance_marked_at = now(), attendance_marked_by_name = 'LA staff'
WHERE id IN (SELECT id FROM _la WHERE key IN ('t2_early', 't7_done'));
UPDATE public.sessions SET status = 'Completed' WHERE appointment_id IN (SELECT id FROM _la WHERE key IN ('t2_early', 't7_done'));

-- Arrivals (client_arrived_at as update_session_checklist would record it).
INSERT INTO public.session_checklists (appointment_id, client_id, psychologist_id, client_arrived, client_arrived_at)
SELECT a.id, a.client_id, a.psychologist_id, true, a.starts_at + x.late
FROM (VALUES ('t1_late', interval '30 seconds'), ('t2_late', interval '15 minutes 40 seconds'),
             ('t2_early', interval '0'), ('t4_late', interval '15 minutes'), ('t5_late', interval '20 minutes'),
             ('t6_late', interval '55 minutes'), ('t7_done', interval '15 minutes')) AS x(key, late)
JOIN _la USING (key) JOIN public.appointments AS a ON a.id = _la.id;

-- T5: a blocked period (as approved leave creates) from 11:55 to 12:30 on day 6.
INSERT INTO public.psychologist_availability_exceptions (psychologist_id, starts_at, ends_at, reason)
VALUES ('00000000-0000-4000-b300-00000000000a', pg_temp.at(6, '11:55'), pg_temp.at(6, '12:30'), 'Leave');

-- Snapshot of every fixture appointment, session, reminder and checklist before any shift.
CREATE TEMP TABLE _la_before ON COMMIT DROP AS
SELECT _la.key, to_jsonb(a) AS appt, to_jsonb(s) AS sess,
       (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.reminder_number) FROM public.appointment_reminders AS r WHERE r.appointment_id = a.id) AS rems,
       to_jsonb(k) AS chk
FROM _la JOIN public.appointments AS a ON a.id = _la.id
LEFT JOIN public.sessions AS s ON s.appointment_id = a.id
LEFT JOIN public.session_checklists AS k ON k.appointment_id = a.id;
GRANT SELECT ON _la_before TO authenticated;

-- What changed for one fixture since the snapshot: '' when nothing.
CREATE FUNCTION pg_temp.changed(p_key text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(' ',
    CASE WHEN to_jsonb(a) - 'updated_at' IS DISTINCT FROM b.appt - 'updated_at' THEN 'appointment' END,
    CASE WHEN to_jsonb(s) - 'updated_at' - 'updated_by' - 'updated_by_name'
              IS DISTINCT FROM b.sess - 'updated_at' - 'updated_by' - 'updated_by_name' THEN 'session' END,
    CASE WHEN (SELECT jsonb_agg(to_jsonb(r) - 'updated_at' ORDER BY r.reminder_number) FROM public.appointment_reminders AS r WHERE r.appointment_id = a.id)
              IS DISTINCT FROM (SELECT jsonb_agg(e - 'updated_at') FROM jsonb_array_elements(b.rems) AS e) THEN 'reminders' END,
    CASE WHEN to_jsonb(k) IS DISTINCT FROM b.chk THEN 'checklist' END)
  FROM _la_before AS b JOIN _la USING (key) JOIN public.appointments AS a ON a.id = _la.id
  LEFT JOIN public.sessions AS s ON s.appointment_id = a.id
  LEFT JOIN public.session_checklists AS k ON k.appointment_id = a.id
  WHERE b.key = p_key;
$$;
-- Moved by exactly p_minutes: appointment times, blocked_until, Scheduled session and Pending reminders; every
-- other appointment field unchanged. '' when right.
CREATE FUNCTION pg_temp.moved_by(p_key text, p_minutes integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(' ',
    CASE WHEN a.starts_at <> (b.appt->>'starts_at')::timestamptz + make_interval(mins => p_minutes)
           OR a.ends_at <> (b.appt->>'ends_at')::timestamptz + make_interval(mins => p_minutes)
           OR a.blocked_until <> (b.appt->>'blocked_until')::timestamptz + make_interval(mins => p_minutes) THEN 'times' END,
    CASE WHEN to_jsonb(a) - ARRAY['starts_at', 'ends_at', 'blocked_until', 'updated_at']
              IS DISTINCT FROM b.appt - ARRAY['starts_at', 'ends_at', 'blocked_until', 'updated_at'] THEN 'other-fields' END,
    CASE WHEN s.starts_at <> (b.sess->>'starts_at')::timestamptz + make_interval(mins => p_minutes)
           OR s.ends_at <> (b.sess->>'ends_at')::timestamptz + make_interval(mins => p_minutes)
           OR s.status <> 'Scheduled' THEN 'session' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.appointment_reminders AS r
      JOIN jsonb_array_elements(b.rems) AS e ON (e->>'id')::uuid = r.id
      WHERE r.due_at <> (e->>'due_at')::timestamptz
            + CASE WHEN e->>'delivery_status' = 'Pending' THEN make_interval(mins => p_minutes) ELSE interval '0' END
         OR r.delivery_status <> e->>'delivery_status') THEN 'reminders' END)
  FROM _la_before AS b JOIN _la USING (key) JOIN public.appointments AS a ON a.id = _la.id
  LEFT JOIN public.sessions AS s ON s.appointment_id = a.id
  WHERE b.key = p_key;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a300-000000000001","role":"authenticated"}', true);

/* T1. On time */
DO $$
DECLARE
  v jsonb := public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't1_late'));
BEGIN
  IF v->>'status' <> 'on_time' OR (v->>'moved')::int <> 0 THEN RAISE EXCEPTION 'FAIL T1: result %', v; END IF;
  IF pg_temp.changed('t1_next') <> '' OR pg_temp.changed('t1_late') <> '' THEN
    RAISE EXCEPTION 'FAIL T1: changed % / %', pg_temp.changed('t1_next'), pg_temp.changed('t1_late');
  END IF;
  RAISE NOTICE 'PASS T1: on time, nothing moved and nothing recorded';
END
$$;

/* T2. Fifteen minutes late */
DO $$
DECLARE
  v jsonb := public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't2_late'));
  k public.session_checklists%ROWTYPE;
  failures text := '';
  c record;
BEGIN
  -- The fixtures really have what is compared below: a session row and Pending reminders for each moved appointment.
  IF EXISTS (SELECT 1 FROM _la_before WHERE key IN ('t2_next', 't2_after')
             AND (sess IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rems) AS e WHERE e->>'delivery_status' = 'Pending'))) THEN
    RAISE EXCEPTION 'FAIL T2: fixture without a session or a Pending reminder';
  END IF;
  IF v->>'status' <> 'shifted' OR (v->>'delay_minutes')::int <> 15 OR (v->>'moved')::int <> 2
     OR v->'appointment_ids' <> jsonb_build_array((SELECT id FROM _la WHERE key = 't2_next'), (SELECT id FROM _la WHERE key = 't2_after')) THEN
    RAISE EXCEPTION 'FAIL T2: result %', v;
  END IF;
  FOR c IN SELECT * FROM (VALUES ('t2_next'), ('t2_after')) AS t(key) LOOP
    IF pg_temp.moved_by(c.key, 15) <> '' THEN failures := failures || format(E'\n  %s: %s', c.key, pg_temp.moved_by(c.key, 15)); END IF;
  END LOOP;
  FOR c IN SELECT * FROM (VALUES ('t2_early'), ('t2_other_psych'), ('t2_next_day')) AS t(key) LOOP
    IF pg_temp.changed(c.key) <> '' THEN failures := failures || format(E'\n  %s changed: %s', c.key, pg_temp.changed(c.key)); END IF;
  END LOOP;
  -- The late client's own appointment, session and reminders are untouched; its checklist only gains the record.
  IF pg_temp.moved_by('t2_late', 0) <> '' THEN failures := failures || E'\n  the late appointment changed'; END IF;
  SELECT * INTO k FROM public.session_checklists WHERE appointment_id = (SELECT id FROM _la WHERE key = 't2_late');
  IF k.late_shift_minutes IS DISTINCT FROM 15 OR k.late_shift_applied_at IS NULL
     OR to_jsonb(k) - 'late_shift_minutes' - 'late_shift_applied_at'
        IS DISTINCT FROM (SELECT chk FROM _la_before WHERE key = 't2_late') - 'late_shift_minutes' - 'late_shift_applied_at' THEN
    failures := failures || format(E'\n  late checklist: %s', to_jsonb(k));
  END IF;
  -- Confirmed stays Confirmed with its confirmation, and the attended appointment keeps its attendance.
  IF (SELECT status || '|' || coalesce(confirmed_by_name, '') FROM public.appointments WHERE id = (SELECT id FROM _la WHERE key = 't2_next'))
     <> 'Confirmed|LA staff'
     OR (SELECT status || '|' || (attendance_marked_at IS NOT NULL)::text FROM public.appointments WHERE id = (SELECT id FROM _la WHERE key = 't2_early'))
     <> 'Completed|true' THEN
    failures := failures || E'\n  status, confirmation or attendance changed';
  END IF;
  IF (SELECT count(*) FROM public.appointments WHERE id IN (SELECT id FROM _la)) <> (SELECT count(*) FROM _la) THEN
    failures := failures || E'\n  appointments were added or removed';
  END IF;
  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T2:%', failures; END IF;
  RAISE NOTICE 'PASS T2: 15 min late moved the two later appointments (ids, Confirmed, sessions, Pending reminders kept in step); late, earlier attended, other psychologist and next day unchanged';
END
$$;

/* T3. The same arrival cannot move the appointments again */
DO $$
DECLARE
  v jsonb := public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't2_late'));
BEGIN
  IF v->>'status' <> 'already_applied' OR (v->>'delay_minutes')::int <> 15 OR (v->>'moved')::int <> 0 THEN
    RAISE EXCEPTION 'FAIL T3: result %', v;
  END IF;
  IF pg_temp.moved_by('t2_next', 15) <> '' OR pg_temp.moved_by('t2_after', 15) <> '' THEN
    RAISE EXCEPTION 'FAIL T3: moved again';
  END IF;
  RAISE NOTICE 'PASS T3: a second call returns already_applied and moves nothing';
END
$$;

/* T4. A conflict anywhere stops every move */
DO $$
DECLARE
  v_msg text;
  v_state text;
BEGIN
  BEGIN
    PERFORM public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't4_late'));
    RAISE EXCEPTION 'FAIL T4: the shift was applied';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_msg LIKE 'FAIL T4%' THEN RAISE; END IF;
  END;
  IF v_msg NOT LIKE 'The client arrived 15 min late, but the later appointments were not moved: %'
     OR v_msg NOT LIKE '%21:00 LA client 11 (would be 21:15): That time is outside the psychologist''s working hours%'
     OR v_msg NOT LIKE '%Nothing was changed.' OR v_msg LIKE '%11:00%' THEN
    RAISE EXCEPTION 'FAIL T4: message %', v_msg;
  END IF;
  IF pg_temp.changed('t4_next') <> '' OR pg_temp.changed('t4_last') <> '' OR pg_temp.changed('t4_late') <> '' THEN
    RAISE EXCEPTION 'FAIL T4: partly applied: % / % / %', pg_temp.changed('t4_next'), pg_temp.changed('t4_last'), pg_temp.changed('t4_late');
  END IF;
  RAISE NOTICE 'PASS T4: working-hours conflict refused with the conflict named; nothing moved or recorded';
END
$$;

/* T5. A blocked period (leave) in the way */
DO $$
DECLARE
  v_msg text;
BEGIN
  BEGIN
    PERFORM public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't5_late'));
    RAISE EXCEPTION 'FAIL T5: the shift was applied';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg LIKE 'FAIL T5%' THEN RAISE; END IF;
  END;
  IF v_msg NOT LIKE '%11:00 LA client 13 (would be 11:20): The psychologist is unavailable at that time%' THEN
    RAISE EXCEPTION 'FAIL T5: message %', v_msg;
  END IF;
  IF pg_temp.changed('t5_next') <> '' OR pg_temp.changed('t5_late') <> '' THEN RAISE EXCEPTION 'FAIL T5: changed'; END IF;
  RAISE NOTICE 'PASS T5: a blocked period refuses the move; nothing changed';
END
$$;

/* T6. Arrival after the end, no arrival, and who may apply */
DO $$
DECLARE
  v_state text;
  c record;
  failures text := '';
BEGIN
  FOR c IN SELECT * FROM (VALUES ('t6_late', 'P0001'), ('t6_none', 'P0001')) AS t(key, expected) LOOP
    v_state := NULL;
    BEGIN
      PERFORM public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = c.key));
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    IF v_state IS DISTINCT FROM c.expected THEN failures := failures || format(E'\n  %s: %s', c.key, coalesce(v_state, 'applied')); END IF;
  END LOOP;
  IF pg_temp.changed('t6_next') <> '' THEN failures := failures || E'\n  t6_next changed'; END IF;

  FOR c IN SELECT * FROM (VALUES ('00000000-0000-4000-a300-000000000003'), ('00000000-0000-4000-a300-000000000004')) AS t(sub) LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', c.sub, 'role', 'authenticated')::text, true);
    v_state := NULL;
    BEGIN
      PERFORM public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't5_late'));
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    IF v_state IS DISTINCT FROM '42501' THEN failures := failures || format(E'\n  %s: %s', c.sub, coalesce(v_state, 'applied')); END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a300-000000000001","role":"authenticated"}', true);
  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T6:%', failures; END IF;
  RAISE NOTICE 'PASS T6: arrival after the end and no arrival refused; another psychologist and a non-member refused';
END
$$;

/* T7. A Completed appointment cannot trigger a shift */
DO $$
DECLARE
  v_msg text;
  v_state text;
BEGIN
  BEGIN
    PERFORM public.apply_late_arrival_shift((SELECT id FROM _la WHERE key = 't7_done'));
    RAISE EXCEPTION 'FAIL T7: the shift was applied';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_msg LIKE 'FAIL T7%' THEN RAISE; END IF;
  END;
  IF v_state <> 'P0001' OR v_msg <> 'A Completed appointment cannot move later appointments.' THEN
    RAISE EXCEPTION 'FAIL T7: % %', v_state, v_msg;
  END IF;
  IF pg_temp.changed('t7_next') <> '' OR pg_temp.changed('t7_done') <> '' THEN
    RAISE EXCEPTION 'FAIL T7: changed % / %', pg_temp.changed('t7_next'), pg_temp.changed('t7_done');
  END IF;
  RAISE NOTICE 'PASS T7: a Completed appointment is refused; nothing moved, nothing recorded';
END
$$;

/* T8. The checklist "Client arrived" tick does not move anything */
DO $$
DECLARE
  k public.session_checklists%ROWTYPE;
BEGIN
  k := public.update_session_checklist((SELECT id FROM _la WHERE key = 't8_late'), p_client_arrived => true);
  IF NOT k.client_arrived OR k.client_arrived_at IS NULL THEN RAISE EXCEPTION 'FAIL T8: the tick was not saved'; END IF;
  IF k.late_shift_minutes IS NOT NULL OR k.late_shift_applied_at IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL T8: the tick recorded a shift';
  END IF;
  IF pg_temp.changed('t8_next') <> '' OR pg_temp.moved_by('t8_late', 0) <> '' THEN
    RAISE EXCEPTION 'FAIL T8: moved % / %', pg_temp.changed('t8_next'), pg_temp.moved_by('t8_late', 0);
  END IF;
  RAISE NOTICE 'PASS T8: the checklist arrival tick is saved and moves nothing';
END
$$;

ROLLBACK;
