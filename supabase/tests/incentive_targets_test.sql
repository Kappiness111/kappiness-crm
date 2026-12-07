-- Tests for 20261204130000_incentive_targets.sql. DISPOSABLE DATABASE ONLY; ends in ROLLBACK.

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

DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.incentive_targets'::regclass)
     OR has_table_privilege('anon', 'public.incentive_targets', 'SELECT')
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'incentive_targets') <> 4
     OR has_function_privilege('authenticated', 'public._touch_incentive_target()', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL T0: RLS, grants or policies';
  END IF;
END
$$;

SELECT set_config('request.jwt.claims', '', true);
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a130-000000000001', 'it-admin@test.invalid',  'authenticated', 'authenticated'),
  ('00000000-0000-4000-a130-000000000002', 'it-staff@test.invalid',  'authenticated', 'authenticated'),
  ('00000000-0000-4000-a130-000000000003', 'it-psych1@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a130-000000000004', 'it-psych2@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a130-000000000001', 'admin', true),
  ('00000000-0000-4000-a130-000000000002', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b130-000000000001', 'IT Psych One', '+910000130001', true, '00000000-0000-4000-a130-000000000003'),
  ('00000000-0000-4000-b130-000000000002', 'IT Psych Two', '+910000130002', true, '00000000-0000-4000-a130-000000000004');

SET LOCAL ROLE authenticated;

-- Admin sets targets; who/when is recorded by the trigger, not by the client.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a130-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  r public.incentive_targets%ROWTYPE;
BEGIN
  INSERT INTO public.incentive_targets (psychologist_id, sessions_target, updated_by, updated_by_name)
  VALUES ('00000000-0000-4000-b130-000000000001', 40, '00000000-0000-4000-a130-000000000004', 'spoofed')
  RETURNING * INTO r;
  IF r.updated_by <> '00000000-0000-4000-a130-000000000001' OR r.updated_by_name = 'spoofed' OR r.period <> 'month' THEN
    RAISE EXCEPTION 'FAIL T1: insert row %', to_jsonb(r);
  END IF;
  INSERT INTO public.incentive_targets (psychologist_id, period, sessions_target)
  VALUES ('00000000-0000-4000-b130-000000000002', 'week', 12);
  UPDATE public.incentive_targets SET sessions_target = 45, period = 'quarter'
   WHERE psychologist_id = '00000000-0000-4000-b130-000000000001';
  BEGIN
    INSERT INTO public.incentive_targets (psychologist_id, period, sessions_target) VALUES ('00000000-0000-4000-b130-000000000002', 'year', 5);
    RAISE EXCEPTION 'FAIL T1: invalid period accepted';
  EXCEPTION WHEN check_violation OR unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.incentive_targets SET sessions_target = 0 WHERE psychologist_id = '00000000-0000-4000-b130-000000000002';
    RAISE EXCEPTION 'FAIL T1: zero target accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM public.incentive_targets) <> 2 THEN RAISE EXCEPTION 'FAIL T1: admin cannot see all targets'; END IF;
  RAISE NOTICE 'PASS T1: admin manages targets';
END
$$;

-- Psychologist One sees only their own target and cannot change anything.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a130-000000000003","role":"authenticated"}', true);
DO $$
DECLARE
  n int;
BEGIN
  IF (SELECT count(*) FROM public.incentive_targets) <> 1
     OR (SELECT sessions_target FROM public.incentive_targets) <> 45 THEN
    RAISE EXCEPTION 'FAIL T2: psychologist sees the wrong targets';
  END IF;
  UPDATE public.incentive_targets SET sessions_target = 1;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL T2: psychologist changed a target'; END IF;
  DELETE FROM public.incentive_targets;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL T2: psychologist deleted a target'; END IF;
  BEGIN
    INSERT INTO public.incentive_targets (psychologist_id, sessions_target) VALUES ('00000000-0000-4000-b130-000000000001', 1);
    RAISE EXCEPTION 'FAIL T2: psychologist inserted a target';
  EXCEPTION WHEN insufficient_privilege OR unique_violation THEN NULL;
  END;
  RAISE NOTICE 'PASS T2: psychologist reads own target only';
END
$$;

-- Non-admin staff: sees nothing, changes nothing.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a130-000000000002","role":"authenticated"}', true);
DO $$
DECLARE
  n int;
BEGIN
  IF (SELECT count(*) FROM public.incentive_targets) <> 0 THEN RAISE EXCEPTION 'FAIL T3: staff can see targets'; END IF;
  BEGIN
    INSERT INTO public.incentive_targets (psychologist_id, sessions_target) VALUES ('00000000-0000-4000-b130-000000000002', 3);
    RAISE EXCEPTION 'FAIL T3: staff inserted a target';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.incentive_targets SET sessions_target = 1;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL T3: staff changed a target'; END IF;
  RAISE NOTICE 'PASS T3: non-admin staff have no access';
END
$$;

RESET ROLE;
SELECT 'incentive_targets_test: all checks passed' AS result;
ROLLBACK;
