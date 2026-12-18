-- Kappiness CRM: tests for the Individual counselling configuration, 60 minutes + 10-minute gap (60 + 10).
-- Production has Individual counselling at 60 + 10 (checked in the production services table, Dec 2026), and so does a
-- fresh database: migrations/20261216120000_lead_statuses_will_inform_previous_client.sql sets 60 minutes (the gap
-- stays 10). The earlier 60 + 0 proposal (Task 2) was dropped. This file checks how the scheduling functions behave.
-- Owner: Aswathy (backend / database).
--
-- RUN ONLY ON A DISPOSABLE DATABASE. NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS
--   The production path (supabase/test-bootstrap/README.md, then every file in supabase/migrations in production
--   order: 202612040001 after 20261205120000). The configuration step below also sets 60 + 10 inside this
--   transaction, so the file works on an older database too (a no-op after 20261216120000).
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- WHAT IS COVERED
--   T0  services: Individual counselling is 60 + 10; every other service keeps its length and gap; no column
--       default, trigger function or view is changed
--   T1  book_appointment: ends_at = start + 60, buffer_minutes = 10, blocked_until = ends_at + 10; the session row too
--   T2  the gap is kept: after a 10:00 booking, 11:00 and 11:09 are refused (23P01), 11:10 books
--   T3  an existing 50 + 10 appointment keeps its own times; a 60 + 10 booking can start at its blocked_until
--   T4  the whole 60 minutes must fit: hours ending 12:50 refuse 12:00; leave in the last 10 minutes refuses too
--   T5  follow-ups: propose_follow_up_slot holds 60 + 10, confirm_follow_up_slot books 60 + 10; the next hourly
--       follow-up slot is shown as Booked and cannot be held; a hold can start once the gap has passed
--   T6  rescheduling an existing 50 + 10 appointment keeps 50 + 10 (reschedule workflow unchanged)
--   T7  other services: a Career guidance booking still holds its 10-minute gap
--   T8  the follow-up slot view's known limit: its grid is a fixed 50 + 10, so a slot whose last 10 minutes (the gap
--       of a 60 + 10 session) meet the next booking is shown Available, and propose_follow_up_slot refuses it.
--       The booking dialog checks this in the browser (followUpSlotClash in app/lib/followUpBooking.js); the
--       database stays the final check.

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

-- A clinic-time (Asia/Kolkata) moment p_days from today at p_hour:p_minute.
CREATE FUNCTION pg_temp.slot(p_days integer, p_hour integer, p_minute integer DEFAULT 0)
RETURNS timestamptz
LANGUAGE sql
STABLE
AS $$
  SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + make_interval(days => p_days, hours => p_hour, mins => p_minute))
         AT TIME ZONE 'Asia/Kolkata';
$$;

CREATE FUNCTION pg_temp.svc(p_name text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM public.services WHERE lower(btrim(name)) = lower(p_name); $$;
CREATE FUNCTION pg_temp.client() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c2c6-000000000001'; $$;
CREATE FUNCTION pg_temp.client2() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c2c6-000000000002'; $$;

/* ---------------------------------------------------------------------------------------------
   Configuration (as the owner): Individual counselling as production has it, 60 + 10.
   Only the session length changes here; the gap is already 10 on the migration path.
   --------------------------------------------------------------------------------------------- */
DO $$
BEGIN
  IF (SELECT count(*) FROM public.services WHERE lower(btrim(name)) = 'individual counselling') <> 1 THEN
    RAISE EXCEPTION 'FIXTURE: expected exactly one Individual counselling service';
  END IF;
  IF (SELECT format('%s+%s', duration_minutes, buffer_minutes) FROM public.services
      WHERE lower(btrim(name)) = 'individual counselling') NOT IN ('50+10', '60+10') THEN
    RAISE EXCEPTION 'FIXTURE: Individual counselling is neither 50 + 10 (migration path) nor 60 + 10 (production)';
  END IF;
END
$$;
UPDATE public.services SET duration_minutes = 60, buffer_minutes = 10
WHERE lower(btrim(name)) = 'individual counselling';

/* ---------------------------------------------------------------------------------------------
   T0. Services
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v text;
  failures text := '';
BEGIN
  SELECT format('%s+%s:%s', duration_minutes, buffer_minutes, is_active::text) INTO v
  FROM public.services WHERE lower(btrim(name)) = 'individual counselling';
  IF v IS DISTINCT FROM '60+10:true' THEN
    failures := failures || format(E'\n  Individual counselling is %s, expected 60+10:true', v);
  END IF;

  -- Every other service as the production path leaves it (20261211130000).
  SELECT string_agg(format('%s:%s+%s:%s', name, duration_minutes, buffer_minutes, is_active::text), ', ' ORDER BY name) INTO v
  FROM public.services WHERE lower(btrim(name)) <> 'individual counselling';
  IF v IS DISTINCT FROM 'Career guidance:60+10:true, Child & adolescent:60+10:true, Couples counselling:120+10:true, '
                        'Family counselling:120+10:true, Home counselling:120+10:true, Workshop / group session:90+15:false' THEN
    failures := failures || format(E'\n  other services changed: %s', v);
  END IF;

  -- No schema change: the column defaults and the scheduling functions are as the migrations leave them.
  IF (SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'services'
      AND column_name = 'duration_minutes') IS DISTINCT FROM '50'
     OR (SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'services'
      AND column_name = 'buffer_minutes') IS DISTINCT FROM '10' THEN
    failures := failures || E'\n  services column defaults changed';
  END IF;
  IF position('make_interval(mins => NEW.buffer_minutes)' IN
              (SELECT prosrc FROM pg_proc WHERE oid = 'public.appointments_before_write()'::regprocedure)) = 0 THEN
    failures := failures || E'\n  appointments_before_write no longer adds the stored buffer';
  END IF;
  IF position('follow_up_slot_grid(p.id, d.day::date, 50, 10)' IN pg_get_viewdef('public.follow_up_slot_status'::regclass)) = 0
     AND position('follow_up_slot_grid(p.id, (d.day)::date, 50, 10)' IN pg_get_viewdef('public.follow_up_slot_status'::regclass)) = 0 THEN
    failures := failures || E'\n  follow_up_slot_status view changed (T8 describes the unchanged view)';
  END IF;

  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T0:%', failures; END IF;
  RAISE NOTICE 'PASS T0: Individual counselling 60 + 10, other services unchanged, no schema change';
END
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (as the owner)
   --------------------------------------------------------------------------------------------- */
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a2c6-000000000001', 't2-staff@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a2c6-000000000002', 't2-psych1@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a2c6-000000000003', 't2-psych2@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a2c6-000000000001', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b2c6-000000000001', 'T2 Psychologist Full Day', '+910000026001', true, '00000000-0000-4000-a2c6-000000000002'),
  ('00000000-0000-4000-b2c6-000000000002', 'T2 Psychologist Ends 12:50', '+910000026002', true, '00000000-0000-4000-a2c6-000000000003');
-- P1 works 09:00-18:00 every day; P2 works 10:00-12:50 every day.
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT '00000000-0000-4000-b2c6-000000000001', d, '09:00', '18:00', true FROM generate_series(1, 7) AS d;
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT '00000000-0000-4000-b2c6-000000000002', d, '10:00', '12:50', true FROM generate_series(1, 7) AS d;
-- Two clients (Confirmed leads become clients).
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO public.leads (id, full_name, phone, source, status, assigned_psychologist_id) VALUES
  ('00000000-0000-4000-c2c6-000000000001', 'T2 Client One', '+91 98800 26001', 'Other', 'Confirmed',
   '00000000-0000-4000-b2c6-000000000001'),
  ('00000000-0000-4000-c2c6-000000000002', 'T2 Client Two', '+91 98800 26002', 'Other', 'Confirmed',
   '00000000-0000-4000-b2c6-000000000001');
-- An existing Individual counselling booking made while it was 50 + 10, in three days at 14:00.
INSERT INTO public.appointments (id, client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes, status)
VALUES ('00000000-0000-4000-d2c6-000000000001', pg_temp.client2(), '00000000-0000-4000-b2c6-000000000001',
        pg_temp.svc('Individual counselling'), 'Individual counselling',
        pg_temp.slot(3, 14), pg_temp.slot(3, 14) + interval '50 minutes', 10, 'Scheduled');
INSERT INTO public.sessions (appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
SELECT id, client_id, psychologist_id, starts_at, ends_at, 'Scheduled', 'Initial'
FROM public.appointments WHERE id = '00000000-0000-4000-d2c6-000000000001';

DO $$
BEGIN
  IF pg_temp.client() IS NULL OR pg_temp.client2() IS NULL THEN
    RAISE EXCEPTION 'FIXTURE: the Confirmed leads did not create clients';
  END IF;
  IF (SELECT blocked_until FROM public.appointments WHERE id = '00000000-0000-4000-d2c6-000000000001')
     IS DISTINCT FROM pg_temp.slot(3, 15) THEN
    RAISE EXCEPTION 'FIXTURE: the 50 + 10 appointment does not hold until 15:00';
  END IF;
END
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a2c6-000000000001","role":"authenticated"}', true);

/* ---------------------------------------------------------------------------------------------
   T1. book_appointment of Individual counselling
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
  s public.sessions;
BEGIN
  a := public.book_appointment(pg_temp.client(), '00000000-0000-4000-b2c6-000000000001',
                               pg_temp.svc('Individual counselling'), pg_temp.slot(3, 10));
  SELECT * INTO s FROM public.sessions WHERE appointment_id = a.id;
  IF a.ends_at IS DISTINCT FROM pg_temp.slot(3, 11) OR a.buffer_minutes IS DISTINCT FROM 10
     OR a.blocked_until IS DISTINCT FROM pg_temp.slot(3, 11, 10) OR a.service_type IS DISTINCT FROM 'Individual counselling'
     OR a.status IS DISTINCT FROM 'Scheduled' THEN
    RAISE EXCEPTION 'FAIL T1: booked % - % (buffer %, blocked until %, %)', a.starts_at, a.ends_at, a.buffer_minutes,
      a.blocked_until, a.service_type;
  END IF;
  IF s.id IS NULL OR s.starts_at IS DISTINCT FROM a.starts_at OR s.ends_at IS DISTINCT FROM pg_temp.slot(3, 11) THEN
    RAISE EXCEPTION 'FAIL T1: session row % - %', s.starts_at, s.ends_at;
  END IF;
  RAISE NOTICE 'PASS T1: Individual counselling books 60 minutes, buffer 10, blocked 10 minutes past the end; session matches';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T2. The gap is kept
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
BEGIN
  -- Inside the 10:00 booking's gap (it holds until 11:10): refused, and nothing is saved.
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.client2(),
    '00000000-0000-4000-b2c6-000000000001', pg_temp.svc('Individual counselling'), pg_temp.slot(3, 11)), '23P01', 'T2 at the end');
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.client2(),
    '00000000-0000-4000-b2c6-000000000001', pg_temp.svc('Individual counselling'), pg_temp.slot(3, 11, 9)), '23P01', 'T2 in the gap');
  -- Once the gap has passed: allowed.
  a := public.book_appointment(pg_temp.client2(), '00000000-0000-4000-b2c6-000000000001',
                               pg_temp.svc('Individual counselling'), pg_temp.slot(3, 11, 10));
  IF a.ends_at IS DISTINCT FROM pg_temp.slot(3, 12, 10) OR a.blocked_until IS DISTINCT FROM pg_temp.slot(3, 12, 20) THEN
    RAISE EXCEPTION 'FAIL T2: second booking % - %, blocked until %', a.starts_at, a.ends_at, a.blocked_until;
  END IF;
  IF (SELECT count(*) FROM public.appointments WHERE psychologist_id = '00000000-0000-4000-b2c6-000000000001'
        AND status = 'Scheduled' AND starts_at >= pg_temp.slot(3, 10) AND starts_at < pg_temp.slot(3, 12)) <> 2 THEN
    RAISE EXCEPTION 'FAIL T2: expected exactly two bookings, 10:00 and 11:10';
  END IF;
  RAISE NOTICE 'PASS T2: 11:00 and 11:09 are refused after a 10:00 booking; 11:10 books';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T3. An existing 50 + 10 appointment keeps its own times
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  old public.appointments;
  a public.appointments;
BEGIN
  SELECT * INTO old FROM public.appointments WHERE id = '00000000-0000-4000-d2c6-000000000001';
  IF old.ends_at - old.starts_at <> interval '50 minutes' OR old.buffer_minutes <> 10 OR old.blocked_until <> pg_temp.slot(3, 15) THEN
    RAISE EXCEPTION 'FAIL T3: the existing appointment changed: % - %, buffer %', old.starts_at, old.ends_at, old.buffer_minutes;
  END IF;
  IF (SELECT ends_at FROM public.sessions WHERE appointment_id = old.id) <> old.ends_at THEN
    RAISE EXCEPTION 'FAIL T3: the existing session changed';
  END IF;
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.client(),
    '00000000-0000-4000-b2c6-000000000001', pg_temp.svc('Individual counselling'), pg_temp.slot(3, 14, 55)), '23P01', 'T3 gap');
  a := public.book_appointment(pg_temp.client(), '00000000-0000-4000-b2c6-000000000001',
                               pg_temp.svc('Individual counselling'), pg_temp.slot(3, 15));
  IF a.ends_at IS DISTINCT FROM pg_temp.slot(3, 16) OR a.blocked_until IS DISTINCT FROM pg_temp.slot(3, 16, 10) THEN
    RAISE EXCEPTION 'FAIL T3: booking after the 50 + 10 appointment % - %, blocked until %', a.starts_at, a.ends_at, a.blocked_until;
  END IF;
  RAISE NOTICE 'PASS T3: the 50 + 10 appointment is unchanged and still holds its gap; 15:00 books straight after';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T4. The whole 60 minutes must fit working hours and avoid leave (the gap is not part of this check)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
BEGIN
  -- P2 works 10:00-12:50: 12:00 would end at 13:00.
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.client(),
    '00000000-0000-4000-b2c6-000000000002', pg_temp.svc('Individual counselling'), pg_temp.slot(3, 12)), 'P0001', 'T4 hours');
  a := public.book_appointment(pg_temp.client(), '00000000-0000-4000-b2c6-000000000002',
                               pg_temp.svc('Individual counselling'), pg_temp.slot(3, 11));
  IF a.ends_at IS DISTINCT FROM pg_temp.slot(3, 12) THEN
    RAISE EXCEPTION 'FAIL T4: 11:00 booking ends %', a.ends_at;
  END IF;
END
$$;
RESET ROLE;
-- Leave for P2 from 10:55 on day 4 (owner fixture): a 10:00 session would now run into it.
INSERT INTO public.psychologist_availability_exceptions (psychologist_id, starts_at, ends_at, reason)
VALUES ('00000000-0000-4000-b2c6-000000000002', pg_temp.slot(4, 10, 55), pg_temp.slot(4, 12), 'T2 leave');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.client(),
    '00000000-0000-4000-b2c6-000000000002', pg_temp.svc('Individual counselling'), pg_temp.slot(4, 10)), 'P0001', 'T4 leave');
  IF EXISTS (SELECT 1 FROM public.appointments WHERE psychologist_id = '00000000-0000-4000-b2c6-000000000002'
             AND starts_at IN (pg_temp.slot(3, 12), pg_temp.slot(4, 10))) THEN
    RAISE EXCEPTION 'FAIL T4: a refused booking was saved';
  END IF;
  RAISE NOTICE 'PASS T4: 12:00 refused when hours end 12:50, 11:00 allowed; leave in the last 10 minutes refuses';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T5. Follow-ups use the same 60 + 10
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  f public.follow_ups;
  f2 public.follow_ups;
  a public.appointments;
  v_state text;
BEGIN
  SELECT * INTO f FROM public.create_follow_up(pg_temp.client(), 'Type A');
  SELECT * INTO f FROM public.propose_follow_up_slot(f.id, pg_temp.slot(5, 10), pg_temp.svc('Individual counselling'),
                                                     '00000000-0000-4000-b2c6-000000000001', 'Pending Confirmation');
  IF f.proposed_ends_at IS DISTINCT FROM pg_temp.slot(5, 11) OR f.proposed_blocked_until IS DISTINCT FROM pg_temp.slot(5, 11, 10) THEN
    RAISE EXCEPTION 'FAIL T5: hold % - %, blocked until %', f.proposed_starts_at, f.proposed_ends_at, f.proposed_blocked_until;
  END IF;

  SELECT * INTO f FROM public.confirm_follow_up_slot(f.id);
  SELECT * INTO a FROM public.appointments WHERE id = f.appointment_id;
  IF a.id IS NULL OR a.starts_at IS DISTINCT FROM pg_temp.slot(5, 10) OR a.ends_at IS DISTINCT FROM pg_temp.slot(5, 11)
     OR a.buffer_minutes IS DISTINCT FROM 10 OR a.blocked_until IS DISTINCT FROM pg_temp.slot(5, 11, 10) THEN
    RAISE EXCEPTION 'FAIL T5: confirmed follow-up booked % - % (buffer %, blocked until %)', a.starts_at, a.ends_at,
      a.buffer_minutes, a.blocked_until;
  END IF;
  IF (SELECT ends_at FROM public.sessions WHERE appointment_id = a.id) IS DISTINCT FROM pg_temp.slot(5, 11) THEN
    RAISE EXCEPTION 'FAIL T5: follow-up session does not end at 11:00';
  END IF;

  -- The next hourly follow-up slot (11:00) overlaps the booking's gap: the view shows it Booked, and a hold there
  -- is refused. A hold at 11:10, after the gap, is accepted.
  SELECT slot_state INTO v_state FROM public.follow_up_slot_status
  WHERE psychologist_id = '00000000-0000-4000-b2c6-000000000001' AND slot_start = pg_temp.slot(5, 11);
  IF v_state IS DISTINCT FROM 'Booked' THEN
    RAISE EXCEPTION 'FAIL T5: the 11:00 follow-up slot is %, expected Booked', coalesce(v_state, 'missing');
  END IF;
  SELECT * INTO f2 FROM public.create_follow_up(pg_temp.client2(), 'Type A');
  PERFORM pg_temp.expect_error(format('SELECT public.propose_follow_up_slot(%L, %L, %L, %L, %L)', f2.id, pg_temp.slot(5, 11),
    pg_temp.svc('Individual counselling'), '00000000-0000-4000-b2c6-000000000001', 'Tentative'), '23P01', 'T5 hold in the gap');
  SELECT * INTO f2 FROM public.propose_follow_up_slot(f2.id, pg_temp.slot(5, 11, 10), pg_temp.svc('Individual counselling'),
                                                      '00000000-0000-4000-b2c6-000000000001', 'Tentative');
  IF f2.proposed_ends_at IS DISTINCT FROM pg_temp.slot(5, 12, 10) OR f2.proposed_blocked_until IS DISTINCT FROM pg_temp.slot(5, 12, 20) THEN
    RAISE EXCEPTION 'FAIL T5: follow-up hold after the gap % - %, blocked until %', f2.proposed_starts_at,
      f2.proposed_ends_at, f2.proposed_blocked_until;
  END IF;
  RAISE NOTICE 'PASS T5: follow-up holds and bookings are 60 + 10; the next hour is Booked; 11:10 can be held';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T6. Rescheduling an existing 50 + 10 appointment keeps 50 + 10
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
BEGIN
  a := public.reschedule_appointment('00000000-0000-4000-d2c6-000000000001', pg_temp.slot(6, 10));
  IF a.starts_at IS DISTINCT FROM pg_temp.slot(6, 10) OR a.ends_at - a.starts_at <> interval '50 minutes'
     OR a.buffer_minutes <> 10 OR a.blocked_until IS DISTINCT FROM pg_temp.slot(6, 11) THEN
    RAISE EXCEPTION 'FAIL T6: rescheduled to % - % (buffer %, blocked until %)', a.starts_at, a.ends_at, a.buffer_minutes,
      a.blocked_until;
  END IF;
  IF (SELECT status FROM public.appointments WHERE id = '00000000-0000-4000-d2c6-000000000001') <> 'Rescheduled' THEN
    RAISE EXCEPTION 'FAIL T6: the original appointment was not marked Rescheduled';
  END IF;
  RAISE NOTICE 'PASS T6: rescheduling a 50 + 10 appointment keeps its 50 + 10';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T7. Other services keep their gap
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
BEGIN
  a := public.book_appointment(pg_temp.client(), '00000000-0000-4000-b2c6-000000000001',
                               pg_temp.svc('Career guidance'), pg_temp.slot(7, 10));
  IF a.ends_at IS DISTINCT FROM pg_temp.slot(7, 11) OR a.buffer_minutes <> 10 OR a.blocked_until IS DISTINCT FROM pg_temp.slot(7, 11, 10) THEN
    RAISE EXCEPTION 'FAIL T7: Career guidance booked % - % (buffer %)', a.starts_at, a.ends_at, a.buffer_minutes;
  END IF;
  PERFORM pg_temp.expect_error(format('SELECT public.book_appointment(%L, %L, %L, %L)', pg_temp.client2(),
    '00000000-0000-4000-b2c6-000000000001', pg_temp.svc('Individual counselling'), pg_temp.slot(7, 11)), '23P01', 'T7 gap');
  a := public.book_appointment(pg_temp.client2(), '00000000-0000-4000-b2c6-000000000001',
                               pg_temp.svc('Individual counselling'), pg_temp.slot(7, 11, 10));
  IF a.ends_at IS DISTINCT FROM pg_temp.slot(7, 12, 10) THEN
    RAISE EXCEPTION 'FAIL T7: Individual after Career guidance ends %', a.ends_at;
  END IF;
  RAISE NOTICE 'PASS T7: Career guidance still holds 60 + 10; Individual counselling can start after its gap';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T8. The follow-up slot view's known limit (the view is unchanged; the booking dialog covers it)
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  a public.appointments;
  f public.follow_ups;
  v_state text;
BEGIN
  -- A booking at 12:00 on day 8. A 60 + 10 follow-up at 11:00 would hold until 12:10, into that booking.
  a := public.book_appointment(pg_temp.client(), '00000000-0000-4000-b2c6-000000000001',
                               pg_temp.svc('Individual counselling'), pg_temp.slot(8, 12));
  -- The view checks only 50 + 10 = [11:00, 12:00), which just touches the booking, so 11:00 shows Available ...
  SELECT slot_state INTO v_state FROM public.follow_up_slot_status
  WHERE psychologist_id = '00000000-0000-4000-b2c6-000000000001' AND slot_start = pg_temp.slot(8, 11);
  IF v_state IS DISTINCT FROM 'Available' THEN
    RAISE EXCEPTION 'FAIL T8: the 11:00 follow-up slot is % (the view''s 50 + 10 grid should show it Available)',
      coalesce(v_state, 'missing');
  END IF;
  -- ... and the database refuses it, so nothing wrong can be saved.
  SELECT * INTO f FROM public.create_follow_up(pg_temp.client2(), 'Type A');
  PERFORM pg_temp.expect_error(format('SELECT public.propose_follow_up_slot(%L, %L, %L, %L, %L)', f.id, pg_temp.slot(8, 11),
    pg_temp.svc('Individual counselling'), '00000000-0000-4000-b2c6-000000000001', 'Tentative'), '23P01', 'T8 hold into a booking');
  IF EXISTS (SELECT 1 FROM public.follow_ups WHERE id = f.id AND proposed_starts_at IS NOT NULL) THEN
    RAISE EXCEPTION 'FAIL T8: the refused hold was saved';
  END IF;
  RAISE NOTICE 'PASS T8: the view shows 11:00 Available before a 12:00 booking; propose_follow_up_slot refuses it';
END
$$;
RESET ROLE;

ROLLBACK;
