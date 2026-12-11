-- Kappiness CRM: regression test. Psychologists can still mark their own sessions attended once the incentive
-- migration (supabase/migrations/20261211184322_psychologist_incentives.sql) is applied, and the existing appointment
-- permissions still hold. An earlier draft of that migration added a staff-only appointment trigger that refused
-- record_attendance for psychologists; this test fails if anything like it comes back.
--
-- RUN ONLY ON A DISPOSABLE POSTGRES DATABASE that has the production migration path applied, with or without
-- 20261211184322 (without it, the incentive-view check is skipped and every permission check must give the same
-- result). Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
-- Everything runs in one transaction and is rolled back.
--
-- Checks, as a psychologist who is not CRM staff:
--   A1  record_attendance(own past appointment, attended) is allowed; appointment and session become Completed
--   A2  the completed session counts in the psychologist's own incentive month (when the incentive views exist)
--   B1  marking their own appointment Missed is refused (reception only, 20261204120000)
--   B2  recording attendance on another psychologist's appointment is refused
--   B3  confirming an appointment is refused (staff only)
--   C1  changing starts_at / status directly on the table is refused (only notes is granted)
--   C2  inserting an appointment directly is refused
--   C3  editing the notes of their own appointment is still allowed

BEGIN;

DO $$
BEGIN
  IF coalesce(current_setting('kappiness.test_env', true), '') <> 'disposable' THEN
    RAISE EXCEPTION 'Refusing to run: SET kappiness.test_env = ''disposable'' first (disposable databases only).';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_staff_members) THEN
    RAISE EXCEPTION 'Refusing to run: crm_staff_members already has rows, so this is not a disposable database.';
  END IF;
END
$$;

-- Runs p_sql and checks it is refused with SQLSTATE p_code (and, when given, a message containing p_text).
CREATE FUNCTION pg_temp.expect_refused(p_label text, p_sql text, p_code text, p_text text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_code OR (p_text IS NOT NULL AND position(p_text IN SQLERRM) = 0) THEN
      RAISE EXCEPTION '%: refused with % "%", expected % "%"', p_label, SQLSTATE, SQLERRM, p_code, coalesce(p_text, '');
    END IF;
    RAISE NOTICE 'ok   %', p_label;
    RETURN;
  END;
  RAISE EXCEPTION '%: was allowed, expected it to be refused (%)', p_label, p_code;
END;
$$;

/* Fixtures, inserted by the owner without triggers or foreign-key checks (no leads are needed for this test).
   P1 (psychologist, not staff) has two Scheduled appointments yesterday; P2 has one. */
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-b000-0000000000f1', 'att-p1@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-b000-0000000000f2', 'att-p2@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-a000-0000000000f1', 'Att P1', NULL, true, '00000000-0000-4000-b000-0000000000f1'),
  ('00000000-0000-4000-a000-0000000000f2', 'Att P2', NULL, true, '00000000-0000-4000-b000-0000000000f2');
INSERT INTO public.clients (id, lead_id, full_name, primary_psychologist_id) VALUES
  ('00000000-0000-4000-c000-0000000000f1', gen_random_uuid(), 'Att Client 1', '00000000-0000-4000-a000-0000000000f1'),
  ('00000000-0000-4000-c000-0000000000f2', gen_random_uuid(), 'Att Client 2', '00000000-0000-4000-a000-0000000000f2');
INSERT INTO public.appointments (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
SELECT v.id, v.client_id, v.psychologist_id, 'Test', v.starts_at, v.starts_at + interval '50 minutes',
       v.starts_at + interval '50 minutes', 'Scheduled'
FROM (VALUES
  ('00000000-0000-4000-d000-0000000000f1'::uuid, '00000000-0000-4000-c000-0000000000f1'::uuid,
   '00000000-0000-4000-a000-0000000000f1'::uuid, now() - interval '1 day'),
  ('00000000-0000-4000-d000-0000000000f2'::uuid, '00000000-0000-4000-c000-0000000000f1'::uuid,
   '00000000-0000-4000-a000-0000000000f1'::uuid, now() - interval '1 day' + interval '2 hours'),
  ('00000000-0000-4000-d000-0000000000f3'::uuid, '00000000-0000-4000-c000-0000000000f2'::uuid,
   '00000000-0000-4000-a000-0000000000f2'::uuid, now() - interval '1 day')
) AS v (id, client_id, psychologist_id, starts_at);
INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
SELECT gen_random_uuid(), a.id, a.client_id, a.psychologist_id, a.starts_at, a.ends_at, 'Scheduled', 'Regular'
FROM public.appointments AS a
WHERE a.id IN ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-d000-0000000000f2',
               '00000000-0000-4000-d000-0000000000f3');
SET LOCAL session_replication_role = origin;

-- From here on: signed in as P1, through the same role and policies the app uses.
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-b000-0000000000f1","role":"authenticated","email":"att-p1@test.invalid"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_appt text;
  v_sess text;
  v_completed integer;
BEGIN
  IF public.is_crm_staff() OR public.current_psychologist_id() IS DISTINCT FROM '00000000-0000-4000-a000-0000000000f1' THEN
    RAISE EXCEPTION 'setup: expected to be signed in as psychologist P1, not as staff';
  END IF;

  -- A1
  PERFORM public.record_attendance('00000000-0000-4000-d000-0000000000f1', true);
  SELECT a.status INTO v_appt FROM public.appointments AS a WHERE a.id = '00000000-0000-4000-d000-0000000000f1';
  SELECT s.status INTO v_sess FROM public.sessions AS s WHERE s.appointment_id = '00000000-0000-4000-d000-0000000000f1';
  IF v_appt IS DISTINCT FROM 'Completed' OR v_sess IS DISTINCT FROM 'Completed' THEN
    RAISE EXCEPTION 'A1: after record_attendance the appointment is % and the session %, expected Completed', v_appt, v_sess;
  END IF;
  RAISE NOTICE 'ok   A1 psychologist marks their own session attended';

  -- A2
  IF to_regclass('public.psychologist_incentive_months') IS NULL THEN
    RAISE NOTICE 'skip A2 incentive views not present (20261211184322 not applied)';
  ELSE
    EXECUTE $q$
      SELECT m.completed_sessions FROM public.psychologist_incentive_months AS m
      WHERE m.psychologist_id = '00000000-0000-4000-a000-0000000000f1'
        AND m.month = date_trunc('month', ((now() - interval '1 day') AT TIME ZONE public.clinic_timezone()))::date
    $q$ INTO v_completed;
    IF v_completed IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'A2: the psychologist sees % completed sessions in their incentive month, expected 1', v_completed;
    END IF;
    RAISE NOTICE 'ok   A2 the attended session counts in their own incentive month';
  END IF;
END
$$;

SELECT pg_temp.expect_refused('B1 marking their own appointment Missed',
  $q$SELECT public.record_attendance('00000000-0000-4000-d000-0000000000f2', false)$q$, '42501', 'Only reception');
SELECT pg_temp.expect_refused('B2 attendance on another psychologist''s appointment',
  $q$SELECT public.record_attendance('00000000-0000-4000-d000-0000000000f3', true)$q$, '42501');
SELECT pg_temp.expect_refused('B3 confirming an appointment',
  $q$SELECT public.confirm_appointment('00000000-0000-4000-d000-0000000000f2')$q$, '42501');
SELECT pg_temp.expect_refused('C1 moving their own appointment directly',
  $q$UPDATE public.appointments SET starts_at = starts_at + interval '1 hour' WHERE id = '00000000-0000-4000-d000-0000000000f2'$q$,
  '42501');
SELECT pg_temp.expect_refused('C1 changing the status directly',
  $q$UPDATE public.appointments SET status = 'Completed' WHERE id = '00000000-0000-4000-d000-0000000000f2'$q$, '42501');
SELECT pg_temp.expect_refused('C2 inserting an appointment directly',
  $q$INSERT INTO public.appointments (client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
     VALUES ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000f1', 'Test',
             now() + interval '1 day', now() + interval '1 day 50 minutes', now() + interval '1 day 50 minutes', 'Scheduled')$q$,
  '42501');

DO $$
DECLARE
  v_rows integer;
BEGIN
  -- C3
  UPDATE public.appointments SET notes = 'Brought the worksheet.' WHERE id = '00000000-0000-4000-d000-0000000000f2';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'C3: notes update changed % rows, expected 1', v_rows;
  END IF;
  RAISE NOTICE 'ok   C3 psychologist edits the notes of their own appointment';
  RAISE NOTICE 'psychologist_attendance_permissions_test: all checks passed';
END
$$;

ROLLBACK;
