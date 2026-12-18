-- Kappiness CRM: access tests for the staff notification sources (app/lib/notifications.js, loadNotifications),
-- in particular "lead call-backs" (public.leads) and "new leads" (public.lead_activities + leads).
-- Owner: Aswathy (backend / security).
--
-- Why this exists: the browser reported  Notification source "lead call-backs" failed: permission denied for table
-- leads.  That SQLSTATE 42501 is a table-privilege refusal. It is what the `anon` role gets (anon has no grant on
-- leads or on any other notification table), i.e. a request sent WITHOUT a signed-in session. Signed-in roles are
-- never refused: RLS decides which rows they see. The fix is in the browser (NotificationCenter loads nothing without
-- a session); these tests pin the database side so it is not "fixed" by granting anon access.
--
-- RUN ONLY ON A DISPOSABLE DATABASE (fresh local stack or Supabase branch). NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
--   psql "<disposable database connection string>" -v ON_ERROR_STOP=1 \
--        -c "SET kappiness.test_env = 'disposable'" -f supabase/tests/notification_sources_access_test.sql
--
-- One transaction, ending in ROLLBACK: no fixture is kept. Any failed assertion raises an exception.
--
-- PRECONDITIONS: the production path in supabase/test-bootstrap/README.md (live leads / lead_activities grants and
-- policies, including 202611030001's restrictive staff-membership policies).
--
-- IDENTITIES
--   ...01 active staff (admin)   ...02 psychologist (no staff membership)   ...03 signed in, no membership
--   ...04 inactive staff membership
--   anon: no session at all
--
-- CHECKS
--   N1 grants: anon has no privilege on any notification source table; authenticated may SELECT each of them.
--   N2 anon: the exact "lead call-backs" and "new leads" queries are refused with 42501 (the reported error).
--   N3 active staff: sees the due call-back and the new-lead activity (existing behaviour kept).
--   N4 psychologist: no error, but sees no lead and no lead activity (no access to lead data).
--   N5 signed in without membership, and inactive membership: no error, no lead rows.
--   N6 psychologists cannot write leads either (restrictive policy also guards INSERT / UPDATE).

BEGIN;

-- Disposable-database guard.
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
   N1. Grants on every table loadNotifications reads
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.leads', 'public.lead_activities', 'public.appointments',
                           'public.appointment_status_history', 'public.appointment_reminders',
                           'public.follow_up_recommendations', 'public.activity_log', 'public.clients'] LOOP
    IF has_table_privilege('anon', t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
      RAISE EXCEPTION 'FAIL N1: anon has a privilege on %', t;
    END IF;
    IF NOT has_table_privilege('authenticated', t, 'SELECT') THEN
      RAISE EXCEPTION 'FAIL N1: authenticated cannot SELECT % (signed-in staff would get "permission denied")', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.leads'::regclass AND NOT polpermissive AND polcmd = '*'
      AND polname = 'Require active CRM staff membership'
  ) THEN
    RAISE EXCEPTION 'FAIL N1: the restrictive staff-membership policy on leads is missing';
  END IF;
  RAISE NOTICE 'PASS N1: grants and the leads membership policy';
END
$$;

-- Fixtures (as the owner).
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-f000-000000000001', 'n-staff@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-f000-000000000002', 'n-psy@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-f000-000000000003', 'n-none@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-f000-000000000004', 'n-inactive@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-f000-000000000001', 'admin', true),
  ('00000000-0000-4000-f000-000000000004', 'staff', false);
INSERT INTO public.psychologists (id, full_name, is_active, auth_user_id)
VALUES ('00000000-0000-4000-f100-000000000001', 'Notif P', true, '00000000-0000-4000-f000-000000000002');
-- A lead whose call-back is due (an hour ago), assigned to the psychologist, plus its "Lead created" activity.
INSERT INTO public.leads (id, full_name, phone, status, next_follow_up_at, assigned_psychologist_id)
VALUES ('00000000-0000-4000-f200-000000000001', 'Notif lead', '+910000009101', 'Will Inform', now() - interval '1 hour',
        '00000000-0000-4000-f100-000000000001');
INSERT INTO public.lead_activities (lead_id, activity_type, staff_member, occurred_at)
VALUES ('00000000-0000-4000-f200-000000000001', 'Lead created', 'Notif staff', now());

-- The two lead sources, as loadNotifications sends them (PostgREST: embedded lead -> LEFT JOIN).
CREATE FUNCTION pg_temp.lead_callbacks() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM (
    SELECT id, full_name, next_follow_up_at, status FROM public.leads
    WHERE next_follow_up_at IS NOT NULL AND next_follow_up_at < now() + interval '1 day'
      AND status NOT IN ('Confirmed', 'Lost')
    ORDER BY next_follow_up_at LIMIT 40) AS q $$;
CREATE FUNCTION pg_temp.new_leads() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM (
    SELECT la.id, l.full_name FROM public.lead_activities AS la LEFT JOIN public.leads AS l ON l.id = la.lead_id
    WHERE la.activity_type = 'Lead created' AND la.occurred_at >= now() - interval '48 hours' LIMIT 40) AS q $$;
CREATE FUNCTION pg_temp.lead_names_visible() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM public.leads WHERE id = '00000000-0000-4000-f200-000000000001' $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO anon, authenticated;

/* ---------------------------------------------------------------------------------------------
   N2. anon (no session): refused with 42501, as in the browser
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE anon;
DO $$
DECLARE
  refused integer := 0;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  BEGIN
    PERFORM pg_temp.lead_callbacks();
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE '%permission denied for table leads%' THEN RAISE EXCEPTION 'FAIL N2: unexpected message %', SQLERRM; END IF;
    refused := refused + 1;
  END;
  BEGIN
    PERFORM pg_temp.new_leads();
  EXCEPTION WHEN insufficient_privilege THEN
    refused := refused + 1;
  END;
  IF refused <> 2 THEN RAISE EXCEPTION 'FAIL N2: anon was not refused (% of 2)', refused; END IF;
  RAISE NOTICE 'PASS N2: anon is refused ("permission denied for table leads")';
END
$$;
RESET ROLE;

/* ---------------------------------------------------------------------------------------------
   N3. Active staff: the call-back and the new lead are visible
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-f000-000000000001","role":"authenticated"}', true);
  IF pg_temp.lead_callbacks() < 1 THEN RAISE EXCEPTION 'FAIL N3: staff does not see the due call-back'; END IF;
  IF pg_temp.new_leads() < 1 THEN RAISE EXCEPTION 'FAIL N3: staff does not see the new lead'; END IF;
  RAISE NOTICE 'PASS N3: active staff sees lead call-backs and new leads';
END
$$;

/* ---------------------------------------------------------------------------------------------
   N4 / N5. Psychologist, signed-in non-member, inactive member: no error and no lead data
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  who text;
BEGIN
  FOREACH who IN ARRAY ARRAY['00000000-0000-4000-f000-000000000002', '00000000-0000-4000-f000-000000000003',
                             '00000000-0000-4000-f000-000000000004'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    IF pg_temp.lead_callbacks() <> 0 OR pg_temp.new_leads() <> 0 OR pg_temp.lead_names_visible() <> 0 THEN
      RAISE EXCEPTION 'FAIL N4/N5: % can read lead data (even the lead assigned to them)', who;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS N4/N5: psychologist and non-staff accounts see no lead data and get no error';
END
$$;

/* ---------------------------------------------------------------------------------------------
   N6. A psychologist cannot write leads
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  n integer;
  refused boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-f000-000000000002","role":"authenticated"}', true);
  UPDATE public.leads SET notes = 'changed by psychologist' WHERE id = '00000000-0000-4000-f200-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL N6: psychologist updated a lead'; END IF;
  BEGIN
    INSERT INTO public.leads (full_name, phone, status) VALUES ('Psy lead', '+910000009102', 'Will Inform');
  EXCEPTION WHEN insufficient_privilege THEN
    refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'FAIL N6: psychologist inserted a lead'; END IF;
  RAISE NOTICE 'PASS N6: psychologist cannot insert or update leads';
END
$$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE 'ALL NOTIFICATION SOURCE ACCESS TESTS PASSED (rolling back fixtures)'; END $$;

ROLLBACK;
