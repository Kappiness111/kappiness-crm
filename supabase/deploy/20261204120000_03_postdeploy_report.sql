-- Kappiness CRM: POSTDEPLOY REPORT for 20261204120000_session_records_and_case_sheets.sql.
-- Run AFTER the migration, in the SQL Editor. Read-only (ROLLBACK). Every row must say ok = true.

BEGIN;

SELECT check_name, ok FROM (VALUES
  ('"No" follow-up decisions may keep a reason',
   pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'session_follow_up_decision_fields'
                          AND conrelid = 'public.session_follow_up_decisions'::regclass))
     NOT LIKE '%follow_up_details IS NULL%'),
  ('record_session_follow_up_decision requires the reason',
   (SELECT prosrc FROM pg_proc WHERE oid = 'public.record_session_follow_up_decision(uuid,boolean,text,date,text)'::regprocedure)
     LIKE '%Add the reason no follow-up is needed%'),
  ('record_attendance: Missed is staff-only',
   (SELECT prosrc FROM pg_proc WHERE oid = 'public.record_attendance(uuid,boolean,text)'::regprocedure)
     LIKE '%NOT p_attended AND NOT public.is_crm_staff()%'),
  ('both replaced functions are still SECURITY DEFINER',
   (SELECT bool_and(prosecdef) FROM pg_proc WHERE oid IN (
      'public.record_session_follow_up_decision(uuid,boolean,text,date,text)'::regprocedure,
      'public.record_attendance(uuid,boolean,text)'::regprocedure))),
  ('can_access_client: SECURITY DEFINER, not executable by anon',
   (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_access_client(uuid)'::regprocedure)
     AND NOT has_function_privilege('anon', 'public.can_access_client(uuid)', 'EXECUTE')),
  ('client_case_sheets: RLS on, 3 policies, no anon access, no UPDATE',
   (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.client_case_sheets'::regclass)
     AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'client_case_sheets') = 3
     AND NOT has_table_privilege('anon', 'public.client_case_sheets', 'SELECT')
     AND NOT has_table_privilege('authenticated', 'public.client_case_sheets', 'UPDATE')),
  ('bucket case-sheets: private, PDF only, 10 MB',
   EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'case-sheets' AND NOT public
           AND file_size_limit = 10485760 AND allowed_mime_types = ARRAY['application/pdf'])),
  ('storage policies case_sheets_read / _insert / _delete exist',
   (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname IN ('case_sheets_read', 'case_sheets_insert', 'case_sheets_delete')) = 3)
) AS checks(check_name, ok);

ROLLBACK;
