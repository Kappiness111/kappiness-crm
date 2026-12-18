-- Kappiness CRM: tests for adding a lead directly as Confirmed (Add Lead form).
-- There is NO migration for this feature: these tests prove that the existing triggers on leads already do the work.
--   leads_enforce_workflow  BEFORE INSERT OR UPDATE ...  (20261123161850)  needs an active psychologist
--   leads_sync_client       AFTER  INSERT OR UPDATE ...  (202611040001, body 20261125120000)  creates the one client
--
-- RUN ONLY ON A DISPOSABLE DATABASE (fresh local stack, Supabase branch or in-memory PGlite). NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS: the same as client_management_day24_test.sql (everything up to and including 20261125120000).
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- The inserts run as a signed-in staff member with the columns the form sends (newLeadPayload in app/lib/newLead.js).
--
-- WHAT IS COVERED
--   T0  catalog: both triggers run on INSERT, reviewed function bodies, clients.lead_id is UNIQUE
--   T1  default status: New Lead, no client (existing behaviour)
--   T2  Confirmed + active psychologist: succeeds, exactly one correct client, no appointment / session / history row
--   T3  Confirmed without a psychologist, with an inactive one or with an unknown one: refused, nothing saved
--   T4  shared phone number: a separate client; the existing one is unchanged; nothing is linked, and a direct
--       Confirmed lead cannot be linked afterwards
--   T5  repeats: the same lead id again (form retry), updates and a second client for the lead never duplicate it
--   T6  Day 21 transitions still apply
--   T7  Day 23 and Day 24 conversions still work; a direct Confirmed lead is booked separately, never converted
--   T8  RLS alone stops non-members, psychologist logins and deactivated staff from inserting leads (42501 from the
--       membership policy; the psychologist check never runs), each with a control that succeeds; Confirmed and anon
--   T9  history retry: the same row ids are refused by lead_activities_pkey, and nothing is added
-- NOT COVERED: truly simultaneous sessions (one connection only). The unique keys checked in T0 and used in T5 are
-- what decides those races.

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
DECLARE
  v_text text;
BEGIN
  SELECT string_agg(t.tgname::text || ':' || t.tgenabled::text, ',' ORDER BY t.tgname) INTO v_text
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.leads'::regclass AND NOT t.tgisinternal;
  -- 20261210120000 added leads_assigned_psychologist_active; Task 1 (20261216110000) added leads_follow_up_fields.
  IF v_text IS DISTINCT FROM 'leads_assigned_psychologist_active:O,leads_enforce_workflow:O,leads_follow_up_fields:O,leads_sync_client:O,set_lead_code:O' THEN
    RAISE EXCEPTION 'FAIL T0: triggers on leads are %', v_text;
  END IF;
  SELECT pg_get_triggerdef(oid) INTO v_text FROM pg_trigger
  WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_sync_client';
  IF v_text IS DISTINCT FROM 'CREATE TRIGGER leads_sync_client AFTER INSERT OR UPDATE OF status, assigned_psychologist_id ON public.leads FOR EACH ROW EXECUTE FUNCTION sync_client_from_lead()' THEN
    RAISE EXCEPTION 'FAIL T0: %', v_text;
  END IF;
  SELECT pg_get_triggerdef(oid) INTO v_text FROM pg_trigger
  WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_enforce_workflow';
  IF v_text IS DISTINCT FROM 'CREATE TRIGGER leads_enforce_workflow BEFORE INSERT OR UPDATE OF status, assigned_psychologist_id, not_converted_reason ON public.leads FOR EACH ROW EXECUTE FUNCTION enforce_lead_workflow()' THEN
    RAISE EXCEPTION 'FAIL T0: %', v_text;
  END IF;
  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = 'public.enforce_lead_workflow()'::regprocedure), E'\r', '')) <> '4daa63c300aefda4cfea089c5ac2549b' -- 20261216120000's version
     OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = 'public.sync_client_from_lead()'::regprocedure), E'\r', '')) <> '913c7560fceaa9e09468c3e6cb298a83' THEN
    RAISE EXCEPTION 'FAIL T0: a trigger function is not the reviewed version';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.clients'::regclass AND contype = 'u'
      AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.clients'::regclass AND attname = 'lead_id')]
  ) THEN
    RAISE EXCEPTION 'FAIL T0: clients.lead_id is not UNIQUE';
  END IF;
  RAISE NOTICE 'PASS T0: both triggers run on INSERT, reviewed bodies, one client per lead';
END
$$;

/* Fixtures (as the table owner, no JWT) */
SELECT set_config('request.jwt.claims', '', true);

INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a029-000000000001', 'dc-staff@test.invalid',     'authenticated', 'authenticated'),
  ('00000000-0000-4000-a029-000000000002', 'dc-psych-1@test.invalid',   'authenticated', 'authenticated'),
  ('00000000-0000-4000-a029-000000000003', 'dc-psych-2@test.invalid',   'authenticated', 'authenticated'),
  ('00000000-0000-4000-a029-000000000004', 'dc-psych-off@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a029-000000000005', 'dc-ex-staff@test.invalid',  'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a029-000000000001', 'staff', true),
  ('00000000-0000-4000-a029-000000000005', 'staff', false);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b029-000000000001', 'DC Psychologist One', '+910000290001', true,  '00000000-0000-4000-a029-000000000002'),
  ('00000000-0000-4000-b029-000000000002', 'DC Psychologist Two', '+910000290002', true,  '00000000-0000-4000-a029-000000000003'),
  ('00000000-0000-4000-b029-000000000003', 'DC Psychologist Off', '+910000290003', false, '00000000-0000-4000-a029-000000000004');
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT p, d, '06:00', '22:00', true
FROM unnest(ARRAY['00000000-0000-4000-b029-000000000001', '00000000-0000-4000-b029-000000000002']::uuid[]) AS p,
     generate_series(1, 7) AS d;

CREATE TEMP TABLE _dc ON COMMIT DROP AS
SELECT
  (SELECT id FROM public.services WHERE name = 'Individual counselling') AS svc,
  ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day 08 hours') AT TIME ZONE 'Asia/Kolkata') AS t0;
GRANT SELECT ON _dc TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a029-000000000001","role":"authenticated"}', true);

/* T1. Default status */
DO $$
DECLARE
  ld public.leads%ROWTYPE;
BEGIN
  -- As the form sends it (since Task 1, 20261216110000, a New Lead created by a signed-in user needs its next follow-up).
  INSERT INTO public.leads (id, full_name, phone, source, contact_method, status, next_follow_up_at)
  VALUES ('00000000-0000-4000-c029-000000000001', 'DC Default', '+91 90000 29001', 'Google Ad', 'Call', 'New Lead',
          now() + interval '1 day')
  RETURNING * INTO ld;
  IF ld.status <> 'New Lead' OR ld.assigned_psychologist_id IS NOT NULL OR ld.lead_code !~ '^KAP-[0-9]+$' THEN
    RAISE EXCEPTION 'FAIL T1: lead %', to_jsonb(ld);
  END IF;
  -- Without a status (column default) and without an id, as before this feature.
  INSERT INTO public.leads (full_name, phone, source, next_follow_up_at)
  VALUES ('DC Default 2', '+91 90000 29002', 'Other', now() + interval '1 day') RETURNING * INTO ld;
  IF ld.status <> 'New Lead' OR ld.id IS NULL THEN RAISE EXCEPTION 'FAIL T1: column defaults'; END IF;
  IF EXISTS (SELECT 1 FROM public.clients) THEN RAISE EXCEPTION 'FAIL T1: a New Lead created a client'; END IF;
  RAISE NOTICE 'PASS T1: default status unchanged (New Lead, no client)';
END
$$;

/* T2. Confirmed with an active psychologist */
DO $$
DECLARE
  ld public.leads%ROWTYPE;
  cli public.clients%ROWTYPE;
BEGIN
  INSERT INTO public.leads (id, full_name, phone, email, source, contact_method, service_interest, notes, assigned_staff,
                            next_follow_up_at, status, assigned_psychologist_id)
  VALUES ('00000000-0000-4000-c029-000000000002', 'DC Confirmed', '+91 98765 29000', 'dc@test.invalid', 'Meta Ad',
          'WhatsApp', 'Couples counselling', 'note', 'DC Staff', NULL, 'Confirmed', '00000000-0000-4000-b029-000000000001')
  RETURNING * INTO ld;
  IF ld.status <> 'Confirmed' OR ld.assigned_psychologist_id <> '00000000-0000-4000-b029-000000000001'
     OR ld.lead_code !~ '^KAP-[0-9]+$' THEN
    RAISE EXCEPTION 'FAIL T2: lead %', to_jsonb(ld);
  END IF;

  IF (SELECT count(*) FROM public.clients) <> 1 THEN RAISE EXCEPTION 'FAIL T2: expected exactly one client'; END IF;
  SELECT * INTO cli FROM public.clients WHERE lead_id = ld.id;
  IF cli.id IS NULL OR cli.primary_psychologist_id IS DISTINCT FROM ld.assigned_psychologist_id
     OR cli.referral_source IS DISTINCT FROM 'Meta Ad' OR cli.full_name <> 'DC Confirmed'
     OR cli.phone IS DISTINCT FROM ld.phone OR cli.phone_normalized IS DISTINCT FROM '+919876529000'
     OR cli.email IS DISTINCT FROM ld.email OR cli.preferred_contact IS DISTINCT FROM 'WhatsApp'
     OR cli.service_interest IS DISTINCT FROM 'Couples counselling' OR NOT cli.is_active
     OR cli.created_by IS DISTINCT FROM '00000000-0000-4000-a029-000000000001'::uuid THEN
    RAISE EXCEPTION 'FAIL T2: client %', to_jsonb(cli);
  END IF;

  IF EXISTS (SELECT 1 FROM public.appointments) OR EXISTS (SELECT 1 FROM public.sessions) THEN
    RAISE EXCEPTION 'FAIL T2: an appointment or session was created';
  END IF;
  -- The app writes the creation entry; the database adds no status change (or anything else) of its own.
  IF EXISTS (SELECT 1 FROM public.lead_activities WHERE lead_id = ld.id)
     OR EXISTS (SELECT 1 FROM public.lead_client_links) THEN
    RAISE EXCEPTION 'FAIL T2: unexpected history or link';
  END IF;
  RAISE NOTICE 'PASS T2: one correct client; no appointment, session, link or invented history';
END
$$;

/* T3. Refused */
DO $$
DECLARE
  r record;
  n_leads integer := (SELECT count(*) FROM public.leads);
  n_clients integer := (SELECT count(*) FROM public.clients);
  v_state text; v_msg text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('none',     NULL::uuid,                                   'Assign a psychologist before setting this lead to Confirmed.'),
    ('inactive', '00000000-0000-4000-b029-000000000003'::uuid, 'The assigned psychologist is not active. Choose an active psychologist.'),
    ('unknown',  '00000000-0000-4000-b029-0000000000ff'::uuid, 'The assigned psychologist is not active. Choose an active psychologist.')
  ) AS v(label, psychologist, message) LOOP
    v_state := NULL;
    BEGIN
      INSERT INTO public.leads (full_name, phone, source, status, assigned_psychologist_id)
      VALUES ('DC Refused', '+91 90000 29003', 'Other', 'Confirmed', r.psychologist);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    END;
    IF v_state IS DISTINCT FROM 'P0001' OR v_msg IS DISTINCT FROM r.message THEN
      RAISE EXCEPTION 'FAIL T3 (%): % %', r.label, coalesce(v_state, 'accepted'), v_msg;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.leads) <> n_leads OR (SELECT count(*) FROM public.clients) <> n_clients THEN
    RAISE EXCEPTION 'FAIL T3: a refused insert left rows behind';
  END IF;
  RAISE NOTICE 'PASS T3: no, inactive or unknown psychologist refused; nothing saved';
END
$$;

/* T4. Shared phone number */
DO $$
DECLARE
  first_id uuid := (SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c029-000000000002');
  before text := (SELECT to_jsonb(c)::text FROM public.clients AS c WHERE c.lead_id = '00000000-0000-4000-c029-000000000002');
  second_id uuid;
  v_state text; v_msg text;
BEGIN
  INSERT INTO public.leads (id, full_name, phone, source, status, assigned_psychologist_id)
  VALUES ('00000000-0000-4000-c029-000000000003', 'DC Relative', '098765-29000', 'Google Ad', 'Confirmed',
          '00000000-0000-4000-b029-000000000002');
  SELECT id INTO second_id FROM public.clients WHERE lead_id = '00000000-0000-4000-c029-000000000003';
  IF second_id IS NULL OR second_id = first_id
     OR (SELECT count(*) FROM public.clients WHERE phone_normalized = '+919876529000') <> 2 THEN
    RAISE EXCEPTION 'FAIL T4: a separate client was expected';
  END IF;
  IF (SELECT to_jsonb(c)::text FROM public.clients AS c WHERE c.id = first_id) IS DISTINCT FROM before
     OR EXISTS (SELECT 1 FROM public.lead_client_links) THEN
    RAISE EXCEPTION 'FAIL T4: something was merged, changed or linked automatically';
  END IF;

  -- Why the form asks first: once Confirmed, the lead cannot be linked to the existing client.
  BEGIN
    PERFORM public.link_lead_to_client('00000000-0000-4000-c029-000000000003', first_id, NULL);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  IF v_state IS DISTINCT FROM 'P0001' OR v_msg NOT LIKE 'This lead already has its own client profile%' THEN
    RAISE EXCEPTION 'FAIL T4: linking afterwards: % %', coalesce(v_state, 'accepted'), v_msg;
  END IF;
  RAISE NOTICE 'PASS T4: shared number allowed, separate client, nothing merged or linked';
END
$$;

/* T5. Repeats */
DO $$
DECLARE
  n_leads integer := (SELECT count(*) FROM public.leads);
  n_clients integer := (SELECT count(*) FROM public.clients);
  v_id uuid := (SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c029-000000000002');
  v_state text; v_constraint text; v_msg text;
BEGIN
  -- The form's retry: same id. The app recognises exactly this error (isAlreadySaved) and reuses the saved lead.
  BEGIN
    INSERT INTO public.leads (id, full_name, phone, source, status, assigned_psychologist_id)
    VALUES ('00000000-0000-4000-c029-000000000002', 'DC Confirmed', '+91 98765 29000', 'Meta Ad', 'Confirmed',
            '00000000-0000-4000-b029-000000000002');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME, v_msg = MESSAGE_TEXT;
  END;
  IF v_state IS DISTINCT FROM '23505' OR v_constraint IS DISTINCT FROM 'leads_pkey' OR v_msg NOT LIKE '%leads_pkey%' THEN
    RAISE EXCEPTION 'FAIL T5: retry: % % %', coalesce(v_state, 'accepted'), v_constraint, v_msg;
  END IF;
  IF (SELECT primary_psychologist_id FROM public.clients WHERE id = v_id) <> '00000000-0000-4000-b029-000000000001' THEN
    RAISE EXCEPTION 'FAIL T5: a refused retry changed the client';
  END IF;

  -- Saving Confirmed again and reassigning the psychologist fire the trigger again: same client, updated in place.
  UPDATE public.leads SET status = 'Confirmed' WHERE id = '00000000-0000-4000-c029-000000000002';
  UPDATE public.leads SET assigned_psychologist_id = '00000000-0000-4000-b029-000000000002'
  WHERE id = '00000000-0000-4000-c029-000000000002';
  IF (SELECT primary_psychologist_id FROM public.clients WHERE id = v_id) <> '00000000-0000-4000-b029-000000000002' THEN
    RAISE EXCEPTION 'FAIL T5: reassignment not applied to the same client';
  END IF;
  IF (SELECT count(*) FROM public.leads) <> n_leads OR (SELECT count(*) FROM public.clients) <> n_clients THEN
    RAISE EXCEPTION 'FAIL T5: duplicate lead or client';
  END IF;
  RAISE NOTICE 'PASS T5: retry, repeated saves and reassignment keep one lead and one client';
END
$$;

-- Even the table owner cannot add a second client for a lead (this key decides concurrent writes too).
RESET ROLE;
DO $$
DECLARE
  v_state text;
BEGIN
  BEGIN
    INSERT INTO public.clients (lead_id, full_name, primary_psychologist_id)
    VALUES ('00000000-0000-4000-c029-000000000002', 'DC Duplicate', '00000000-0000-4000-b029-000000000001');
  EXCEPTION WHEN unique_violation THEN v_state := 'refused';
  END;
  IF v_state IS NULL THEN RAISE EXCEPTION 'FAIL T5: a second client for one lead was accepted'; END IF;
  RAISE NOTICE 'PASS T5: clients.lead_id refuses a second client';
END
$$;
SET LOCAL ROLE authenticated;

/* T6. Day 21 transitions */
DO $$
DECLARE
  v_state text; v_msg text;
BEGIN
  -- Starting as Confirmed is allowed; moving New Lead -> Confirmed is still not.
  BEGIN
    UPDATE public.leads SET status = 'Confirmed', assigned_psychologist_id = '00000000-0000-4000-b029-000000000001'
    WHERE id = '00000000-0000-4000-c029-000000000001';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  IF v_msg IS DISTINCT FROM 'A lead cannot move from New Lead to Confirmed.' THEN
    RAISE EXCEPTION 'FAIL T6: New Lead -> Confirmed: % %', coalesce(v_state, 'accepted'), v_msg;
  END IF;
  v_msg := NULL;
  BEGIN
    UPDATE public.leads SET status = 'Interested' WHERE id = '00000000-0000-4000-c029-000000000002';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  IF v_msg IS DISTINCT FROM 'A lead cannot move from Confirmed to Interested.' THEN
    RAISE EXCEPTION 'FAIL T6: Confirmed is not final: %', coalesce(v_msg, 'accepted');
  END IF;

  -- The normal path still records its real status changes and creates one client.
  PERFORM public.update_lead_with_history('00000000-0000-4000-c029-000000000001', 'New Lead',
    '{"status":"Interested"}'::jsonb, '[{"type":"status","text":"Status changed from New Lead to Interested"}]'::jsonb);
  PERFORM public.update_lead_with_history('00000000-0000-4000-c029-000000000001', 'Interested',
    '{"status":"Confirmed","assigned_psychologist_id":"00000000-0000-4000-b029-000000000001"}'::jsonb,
    '[{"type":"status","text":"Status changed from Interested to Confirmed"}]'::jsonb);
  IF (SELECT count(*) FROM public.clients WHERE lead_id = '00000000-0000-4000-c029-000000000001') <> 1
     OR (SELECT count(*) FROM public.lead_activities WHERE lead_id = '00000000-0000-4000-c029-000000000001'
           AND activity_type = 'Status change') <> 2 THEN
    RAISE EXCEPTION 'FAIL T6: the normal path to Confirmed changed';
  END IF;
  RAISE NOTICE 'PASS T6: Day 21 transitions and history unchanged';
END
$$;

/* T7. Day 23 / Day 24 conversion and separate booking */
DO $$
DECLARE
  f record;
  v jsonb;
  first_id uuid := (SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c029-000000000002');
  n_clients integer;
  appt public.appointments%ROWTYPE;
  v_msg text;
BEGIN
  SELECT * INTO f FROM _dc;
  INSERT INTO public.leads (id, full_name, phone, source, status) VALUES
    ('00000000-0000-4000-c029-000000000004', 'DC Convert',   '+91 90000 29004', 'Google Ad', 'Interested'),
    ('00000000-0000-4000-c029-000000000005', 'DC Returning', '+91 98765 29000', 'Other',     'Interested');
  n_clients := (SELECT count(*) FROM public.clients);

  -- Day 23: new client and first appointment together.
  v := public.convert_lead_to_appointment('00000000-0000-4000-c029-000000000004', 'Interested',
         '00000000-0000-4000-b029-000000000001', f.svc, f.t0, NULL);
  IF NOT (v ->> 'ok')::boolean OR v ->> 'session_id' IS NULL OR (SELECT count(*) FROM public.clients) <> n_clients + 1 THEN
    RAISE EXCEPTION 'FAIL T7: Day 23 conversion %', v;
  END IF;

  -- Day 24: a returning client is linked and no client is created.
  v := public.convert_lead_to_existing_client('00000000-0000-4000-c029-000000000005', 'Interested', first_id,
         '00000000-0000-4000-b029-000000000001', f.svc, f.t0 + interval '2 hours', NULL, NULL);
  IF NOT (v ->> 'ok')::boolean OR (v ->> 'client_id')::uuid <> first_id OR (SELECT count(*) FROM public.clients) <> n_clients + 1
     OR (SELECT client_id FROM public.lead_client_links WHERE lead_id = '00000000-0000-4000-c029-000000000005') <> first_id THEN
    RAISE EXCEPTION 'FAIL T7: Day 24 conversion %', v;
  END IF;

  -- A direct Confirmed lead can't be converted again; its client is booked with the normal booking function.
  BEGIN
    PERFORM public.convert_lead_to_appointment('00000000-0000-4000-c029-000000000003', 'Confirmed',
      '00000000-0000-4000-b029-000000000002', f.svc, f.t0, NULL);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  END;
  IF v_msg IS NULL OR v_msg NOT LIKE 'This lead is already Confirmed.%' THEN
    RAISE EXCEPTION 'FAIL T7: converting a direct Confirmed lead: %', coalesce(v_msg, 'accepted');
  END IF;
  SELECT * INTO appt FROM public.book_appointment(
    (SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c029-000000000003'),
    '00000000-0000-4000-b029-000000000002', f.svc, f.t0, NULL, NULL, NULL);
  IF appt.status IS DISTINCT FROM 'Scheduled' OR NOT EXISTS (SELECT 1 FROM public.sessions WHERE appointment_id = appt.id) THEN
    RAISE EXCEPTION 'FAIL T7: separate booking';
  END IF;
  RAISE NOTICE 'PASS T7: Day 23 and Day 24 conversions work; a direct Confirmed lead is booked separately';
END
$$;

/* T8. Permissions.
   The RLS cases insert a New Lead: enforce_lead_workflow only looks up a psychologist for Confirmed, so nothing except
   RLS can refuse them. Only 42501 from the membership policy passes (a missing table privilege is 42501 too, but with
   another message). The inserts have no RETURNING, so the SELECT policies are not involved.
   Controls: the same insert succeeds for active staff, and for each refused account once it has an active membership. */
CREATE FUNCTION pg_temp.try_insert(p_uid text, p_status text) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE
  v_state text; v_msg text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO public.leads (full_name, phone, source, status, assigned_psychologist_id)
    VALUES ('DC T8 ' || p_status, '+91 90000 29009', 'Other', p_status,
            CASE WHEN p_status = 'Confirmed' THEN '00000000-0000-4000-b029-000000000001'::uuid END);
    RETURN 'accepted';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    RETURN v_state || ' ' || v_msg;
  END;
END
$$;

-- The non-member needs a user row for the membership control below.
RESET ROLE;
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a029-0000000000ee', 'dc-non-member@test.invalid', 'authenticated', 'authenticated');
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r record;
  v text;
  rls constant text := '42501 new row violates row-level security policy "Require active CRM staff membership" for table "leads"';
BEGIN
  IF current_user <> 'authenticated' THEN RAISE EXCEPTION 'FAIL T8: running as %', current_user; END IF;
  v := pg_temp.try_insert('00000000-0000-4000-a029-000000000001', 'New Lead');
  IF v <> 'accepted' THEN RAISE EXCEPTION 'FAIL T8 control (active staff): %', v; END IF;

  FOR r IN SELECT * FROM (VALUES
    ('non-member',        '00000000-0000-4000-a029-0000000000ee'),
    ('deactivated staff', '00000000-0000-4000-a029-000000000005'),
    ('psychologist',      '00000000-0000-4000-a029-000000000002')
  ) AS t(label, uid) LOOP
    v := pg_temp.try_insert(r.uid, 'New Lead');
    IF v IS DISTINCT FROM rls THEN RAISE EXCEPTION 'FAIL T8 RLS (%): %', r.label, v; END IF;
    RAISE NOTICE 'PASS T8 RLS: % refused by the membership policy (42501)', r.label;
  END LOOP;

  -- A Confirmed insert. The psychologist login can see its own active profile, so it also reaches RLS. The other two
  -- can't see any psychologist, so the trigger refuses them first: refused, but no proof of RLS (that is above).
  v := pg_temp.try_insert('00000000-0000-4000-a029-000000000002', 'Confirmed');
  IF v IS DISTINCT FROM rls THEN RAISE EXCEPTION 'FAIL T8 Confirmed (psychologist): %', v; END IF;
  FOR r IN SELECT * FROM (VALUES
    ('00000000-0000-4000-a029-0000000000ee'), ('00000000-0000-4000-a029-000000000005')
  ) AS t(uid) LOOP
    v := pg_temp.try_insert(r.uid, 'Confirmed');
    IF v = 'accepted' THEN RAISE EXCEPTION 'FAIL T8 Confirmed (%): accepted', r.uid; END IF;
  END LOOP;
  RAISE NOTICE 'PASS T8: none of them can insert a Confirmed lead';
END
$$;

-- Only the control above may have been saved, and no refused Confirmed lead left a client.
RESET ROLE;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.leads WHERE full_name LIKE 'DC T8 %') <> 1
     OR EXISTS (SELECT 1 FROM public.clients WHERE full_name LIKE 'DC T8 %') THEN
    RAISE EXCEPTION 'FAIL T8: a refused insert left rows behind';
  END IF;
END
$$;

-- Give each refused account an active membership and change nothing else: the same insert now succeeds.
UPDATE public.crm_staff_members SET is_active = true WHERE user_id = '00000000-0000-4000-a029-000000000005';
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a029-0000000000ee', 'staff', true),
  ('00000000-0000-4000-a029-000000000002', 'staff', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  uid text;
  v text;
BEGIN
  FOREACH uid IN ARRAY ARRAY['00000000-0000-4000-a029-0000000000ee', '00000000-0000-4000-a029-000000000005',
                             '00000000-0000-4000-a029-000000000002'] LOOP
    v := pg_temp.try_insert(uid, 'New Lead');
    IF v <> 'accepted' THEN RAISE EXCEPTION 'FAIL T8 control (% with an active membership): %', uid, v; END IF;
  END LOOP;
  RAISE NOTICE 'PASS T8 controls: the same inserts succeed with an active membership, so RLS was the only reason';
END
$$;

-- anon has no INSERT privilege at all.
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_state text; v_msg text;
BEGIN
  BEGIN
    INSERT INTO public.leads (full_name, phone, status) VALUES ('DC Anon', '+91 90000 29009', 'New Lead');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  IF v_state IS DISTINCT FROM '42501' OR v_msg IS DISTINCT FROM 'permission denied for table leads' THEN
    RAISE EXCEPTION 'FAIL T8 (anon): % %', coalesce(v_state, 'accepted'), v_msg;
  END IF;
  RAISE NOTICE 'PASS T8: anon has no INSERT privilege (42501)';
END
$$;

/* T9. History retry (saveLeadEvents in app/page.js) */
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a029-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  i integer;
  n integer := (SELECT count(*) FROM public.lead_activities); -- earlier tests added some
  v_state text; v_constraint text; v_msg text;
BEGIN
  FOR i IN 1..2 LOOP
    BEGIN
      INSERT INTO public.lead_activities (id, lead_id, activity_type, staff_member, occurred_at, notes, outcome, created_at) VALUES
        ('00000000-0000-4000-d029-000000000001', '00000000-0000-4000-c029-000000000003', 'Lead created', 'DC Staff', now(), 'first', NULL, now()),
        ('00000000-0000-4000-d029-000000000002', '00000000-0000-4000-c029-000000000003', 'Follow-up', 'DC Staff', now(), 'second', NULL, now());
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME, v_msg = MESSAGE_TEXT;
      IF i = 1 THEN RAISE EXCEPTION 'FAIL T9: first write: % %', v_state, v_msg; END IF;
    END;
  END LOOP;
  IF v_state IS DISTINCT FROM '23505' OR v_constraint IS DISTINCT FROM 'lead_activities_pkey'
     OR v_msg NOT LIKE '%lead_activities_pkey%' THEN
    RAISE EXCEPTION 'FAIL T9: retry: % % %', coalesce(v_state, 'accepted'), v_constraint, v_msg;
  END IF;
  IF (SELECT count(*) FROM public.lead_activities) <> n + 2 THEN
    RAISE EXCEPTION 'FAIL T9: the retry added history';
  END IF;
  RAISE NOTICE 'PASS T9: a history retry is recognised and adds nothing';
END
$$;
RESET ROLE;

ROLLBACK;
