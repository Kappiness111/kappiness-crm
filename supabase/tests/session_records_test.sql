-- Tests for 20261204120000_session_records_and_case_sheets.sql. DISPOSABLE DATABASE ONLY; ends in ROLLBACK.
-- Run after the production path (supabase/test-bootstrap/README.md) plus 20261204120000.
--   T0  catalog: constraint, functions, RLS, grants, bucket
--   T1  Missed is staff-only; a psychologist can still mark Completed
--   T2  "No" works without details; the reason is kept via record_session_no_further_session; "Yes" unchanged
--   T3  case sheets: who can see, upload and delete (table and storage objects)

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

/* T0. Catalog ------------------------------------------------------------------------------- */
DO $$
BEGIN
  IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'session_follow_up_decision_fields'))
     LIKE '%follow_up_details IS NULL%' THEN
    RAISE EXCEPTION 'FAIL T0: CHECK still forces follow_up_details to NULL';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_access_client(uuid)'::regprocedure)
     OR has_function_privilege('anon', 'public.can_access_client(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL T0: can_access_client security or grants';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.client_case_sheets'::regclass)
     OR has_table_privilege('anon', 'public.client_case_sheets', 'SELECT')
     OR has_table_privilege('authenticated', 'public.client_case_sheets', 'UPDATE')
     OR NOT has_table_privilege('authenticated', 'public.client_case_sheets', 'SELECT, INSERT, DELETE') THEN
    RAISE EXCEPTION 'FAIL T0: client_case_sheets RLS or grants';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'case-sheets' AND NOT public
                 AND file_size_limit = 10485760 AND allowed_mime_types = ARRAY['application/pdf']) THEN
    RAISE EXCEPTION 'FAIL T0: bucket case-sheets is not private / PDF / 10 MB';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname IN ('case_sheets_read', 'case_sheets_insert', 'case_sheets_delete')) <> 3 THEN
    RAISE EXCEPTION 'FAIL T0: storage policies missing';
  END IF;
  RAISE NOTICE 'PASS T0: catalog';
END
$$;

/* Fixtures (table owner, no JWT) ------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a120-000000000001', 'sr-staff@test.invalid',    'authenticated', 'authenticated'),
  ('00000000-0000-4000-a120-000000000002', 'sr-psych-1@test.invalid',  'authenticated', 'authenticated'),
  ('00000000-0000-4000-a120-000000000003', 'sr-nonmember@test.invalid','authenticated', 'authenticated'),
  ('00000000-0000-4000-a120-000000000004', 'sr-psych-2@test.invalid',  'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a120-000000000001', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b120-000000000001', 'SR Psychologist One', '+910000120001', true, '00000000-0000-4000-a120-000000000002'),
  ('00000000-0000-4000-b120-000000000002', 'SR Psychologist Two', '+910000120002', true, '00000000-0000-4000-a120-000000000004');

-- A confirmed lead creates the client (primary psychologist One).
INSERT INTO public.leads (id, full_name, phone, source, status, assigned_psychologist_id) VALUES
  ('00000000-0000-4000-c120-000000000001', 'SR Client', '+91 90000 12001', 'Other', 'Interested', '00000000-0000-4000-b120-000000000001');
UPDATE public.leads SET status = 'Confirmed' WHERE id = '00000000-0000-4000-c120-000000000001';

CREATE TEMP TABLE _sr ON COMMIT DROP AS
SELECT (SELECT id FROM public.clients WHERE lead_id = '00000000-0000-4000-c120-000000000001') AS client;
GRANT SELECT ON _sr TO authenticated;

DO $$
DECLARE
  c uuid := (SELECT client FROM _sr);
  ap uuid;
  r record;
BEGIN
  IF c IS NULL THEN RAISE EXCEPTION 'FIXTURE: client was not created from the confirmed lead'; END IF;
  FOR r IN SELECT * FROM (VALUES ('done', 3), ('missed', 2), ('psych-missed', 1)) AS v(tag, hours_ago) LOOP
    INSERT INTO public.appointments (client_id, psychologist_id, service_type, starts_at, ends_at, status, notes)
    VALUES (c, '00000000-0000-4000-b120-000000000001', 'Individual counselling',
            now() - make_interval(hours => r.hours_ago), now() - make_interval(hours => r.hours_ago) + interval '50 minutes',
            'Scheduled', r.tag)
    RETURNING id INTO ap;
    IF NOT EXISTS (SELECT 1 FROM public.sessions WHERE appointment_id = ap) THEN
      INSERT INTO public.sessions (appointment_id, client_id, psychologist_id, starts_at, ends_at, status)
      VALUES (ap, c, '00000000-0000-4000-b120-000000000001', now() - make_interval(hours => r.hours_ago),
              now() - make_interval(hours => r.hours_ago) + interval '50 minutes', 'Scheduled');
    END IF;
  END LOOP;
END
$$;

SET LOCAL ROLE authenticated;

/* T1. Missed is staff-only ------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a120-000000000002","role":"authenticated"}', true);
DO $$
DECLARE
  ap uuid := (SELECT id FROM public.appointments WHERE notes = 'psych-missed');
BEGIN
  BEGIN
    PERFORM public.record_attendance(ap, false, NULL);
    RAISE EXCEPTION 'FAIL T1: a psychologist marked an appointment Missed';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'Only reception can mark%' THEN RAISE EXCEPTION 'FAIL T1: wrong refusal: %', SQLERRM; END IF;
  END;
  PERFORM public.record_attendance((SELECT id FROM public.appointments WHERE notes = 'done'), true, NULL);
  IF (SELECT status FROM public.appointments WHERE notes = 'done') <> 'Completed' THEN
    RAISE EXCEPTION 'FAIL T1: psychologist could not mark Completed';
  END IF;
END
$$;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a120-000000000001","role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM public.record_attendance((SELECT id FROM public.appointments WHERE notes = 'missed'), false, NULL);
  IF (SELECT status FROM public.appointments WHERE notes = 'missed') <> 'Missed'
     OR (SELECT status FROM public.appointments WHERE notes = 'psych-missed') <> 'Scheduled' THEN
    RAISE EXCEPTION 'FAIL T1: staff Missed not saved, or the refused psychologist call changed something';
  END IF;
  RAISE NOTICE 'PASS T1: Missed is staff-only; psychologists still mark Completed';
END
$$;

/* T2. No-follow-up reason -------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a120-000000000002","role":"authenticated"}', true);
DO $$
DECLARE
  s uuid := (SELECT id FROM public.sessions WHERE appointment_id = (SELECT id FROM public.appointments WHERE notes = 'done'));
  saved public.session_follow_up_decisions%ROWTYPE;
BEGIN
  IF (SELECT status FROM public.sessions WHERE id = s) <> 'Completed' THEN
    RAISE EXCEPTION 'FIXTURE: session not Completed';
  END IF;
  -- Since 20261206120000 "No" needs no details here (Sariga's record_session_no_further_session calls it that way)
  -- and the reason is kept in no_follow_up_reason (202612040006).
  saved := public.record_session_follow_up_decision(s, false, 'ignored', current_date + 7, 'ignored too');
  IF saved.follow_up_required OR saved.follow_up_purpose IS NOT NULL OR saved.follow_up_date IS NOT NULL
     OR saved.follow_up_details IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL T2: "No" row is %', to_jsonb(saved);
  END IF;
  saved := public.record_session_no_further_session(s, 'Reason: Goals achieved. Remarks: discharged');
  IF saved.follow_up_required OR saved.no_follow_up_reason IS DISTINCT FROM 'Reason: Goals achieved. Remarks: discharged' THEN
    RAISE EXCEPTION 'FAIL T2: no-further-session reason not kept: %', to_jsonb(saved);
  END IF;

  saved := public.record_session_follow_up_decision(s, true, 'Review progress', current_date + 14, 'Bring worksheet');
  IF NOT saved.follow_up_required OR saved.follow_up_details <> 'Bring worksheet' THEN
    RAISE EXCEPTION 'FAIL T2: "Yes" changed: %', to_jsonb(saved);
  END IF;
  BEGIN
    PERFORM public.record_session_follow_up_decision(s, true, NULL, current_date + 14, NULL);
    RAISE EXCEPTION 'FAIL T2: "Yes" saved without a purpose';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE NOTICE 'PASS T2: No without details, reason kept via record_session_no_further_session; Yes unchanged';
END
$$;

/* T3. Case sheets ---------------------------------------------------------------------------- */
-- Psychologist One (the client's psychologist): can upload and see.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a120-000000000002","role":"authenticated"}', true);
DO $$
DECLARE
  c uuid := (SELECT client FROM _sr);
  row public.client_case_sheets%ROWTYPE;
BEGIN
  INSERT INTO storage.objects (bucket_id, name, owner, owner_id)
  VALUES ('case-sheets', c::text || '/p1.pdf', auth.uid(), auth.uid()::text);
  INSERT INTO public.client_case_sheets (client_id, storage_path, file_name, size_bytes, note)
  VALUES (c, c::text || '/p1.pdf', 'Intake.pdf', 2048, 'Intake case sheet')
  RETURNING * INTO row;
  IF row.uploaded_by <> auth.uid() OR row.uploaded_by_name IS NULL OR row.uploaded_by_name = '' THEN
    RAISE EXCEPTION 'FAIL T3: uploader not recorded: %', to_jsonb(row);
  END IF;
  BEGIN
    INSERT INTO public.client_case_sheets (client_id, storage_path, file_name, size_bytes)
    VALUES (c, '00000000-0000-0000-0000-000000000000/x.pdf', 'x.pdf', 10);
    RAISE EXCEPTION 'FAIL T3: a path outside the client folder was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.client_case_sheets (client_id, storage_path, file_name, size_bytes, uploaded_by)
    VALUES (c, c::text || '/spoof.pdf', 'spoof.pdf', 10, '00000000-0000-4000-a120-000000000001');
    RAISE EXCEPTION 'FAIL T3: uploaded_by could be set to someone else';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('case-sheets', c::text || '/notes.txt', auth.uid());
    RAISE EXCEPTION 'FAIL T3: a non-PDF object was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('case-sheets', 'not-a-uuid/x.pdf', auth.uid());
    RAISE EXCEPTION 'FAIL T3: an object outside a client folder was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

-- Psychologist Two (no link to the client) and a non-member: see nothing, upload nothing, delete nothing.
DO $$
DECLARE
  c uuid := (SELECT client FROM _sr);
  who text;
  n int;
BEGIN
  FOREACH who IN ARRAY ARRAY['00000000-0000-4000-a120-000000000004', '00000000-0000-4000-a120-000000000003'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    IF (SELECT count(*) FROM public.client_case_sheets) <> 0
       OR (SELECT count(*) FROM storage.objects WHERE bucket_id = 'case-sheets') <> 0 THEN
      RAISE EXCEPTION 'FAIL T3: % can see case sheets', who;
    END IF;
    BEGIN
      INSERT INTO public.client_case_sheets (client_id, storage_path, file_name, size_bytes)
      VALUES (c, c::text || '/' || who || '.pdf', 'x.pdf', 10);
      RAISE EXCEPTION 'FAIL T3: % uploaded a case sheet row', who;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('case-sheets', c::text || '/' || who || '.pdf', who::uuid);
      RAISE EXCEPTION 'FAIL T3: % uploaded a file', who;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    DELETE FROM public.client_case_sheets;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION 'FAIL T3: % deleted a case sheet', who; END IF;
    DELETE FROM storage.objects WHERE bucket_id = 'case-sheets';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION 'FAIL T3: % deleted a file', who; END IF;
  END LOOP;
END
$$;

-- Staff: sees, and can delete someone else's upload.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a120-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  n int;
BEGIN
  IF (SELECT count(*) FROM public.client_case_sheets) <> 1
     OR (SELECT count(*) FROM storage.objects WHERE bucket_id = 'case-sheets') <> 1 THEN
    RAISE EXCEPTION 'FAIL T3: staff cannot see the case sheet';
  END IF;
  DELETE FROM public.client_case_sheets;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL T3: staff could not delete the row'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'case-sheets';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL T3: staff could not delete the file'; END IF;
END
$$;

-- anon: no access at all.
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '', true);
DO $$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.client_case_sheets;
    RAISE EXCEPTION 'FAIL T3: anon can read client_case_sheets';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'PASS T3: case sheets: client psychologist + staff only; staff or uploader delete; PDF in client folder only';
END
$$;

RESET ROLE;
SELECT 'session_records_test: all checks passed' AS result;
ROLLBACK;
