-- Kappiness CRM: PREFLIGHT REPORT for 20261204120000_session_records_and_case_sheets.sql.
-- Run BEFORE the migration, in the SQL Editor, as one script. Read-only: it ends in ROLLBACK and changes nothing.
-- Every row must say ok = true. If any says false, do not run the migration; send the result to Aavani.

BEGIN;

SELECT check_name, ok, detail FROM (VALUES
  ('record_session_follow_up_decision is the 202611240001 version',
   (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc
     WHERE oid = to_regprocedure('public.record_session_follow_up_decision(uuid,boolean,text,date,text)'))
     = '6cacf78f0871f9351af70aabe5a1d475',
   'md5 of prosrc; a different value means someone changed it since 24 Nov'),
  ('record_attendance is the 202611040001 version',
   (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc
     WHERE oid = to_regprocedure('public.record_attendance(uuid,boolean,text)'))
     = 'b5acfeb14dad087caf5c38438d612a48',
   'md5 of prosrc'),
  ('CHECK session_follow_up_decision_fields is the 202611240001 version',
   (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint
     WHERE conname = 'session_follow_up_decision_fields'
       AND conrelid = to_regclass('public.session_follow_up_decisions'))
     = '75675958beb505cd0b326858aec86b57',
   'md5 of the constraint definition'),
  ('helpers used by the migration exist',
   to_regprocedure('public.is_crm_staff()') IS NOT NULL
     AND to_regprocedure('public.current_psychologist_id()') IS NOT NULL
     AND to_regprocedure('public.current_actor_name()') IS NOT NULL
     AND to_regprocedure('public._can_manage_psychologist(uuid)') IS NOT NULL
     AND to_regprocedure('public.clinic_timezone()') IS NOT NULL,
   'is_crm_staff, current_psychologist_id, current_actor_name, _can_manage_psychologist, clinic_timezone'),
  ('client_case_sheets does not exist yet',
   to_regclass('public.client_case_sheets') IS NULL, 'the migration creates it'),
  ('can_access_client / case_sheet_client_id do not exist yet',
   to_regprocedure('public.can_access_client(uuid)') IS NULL AND to_regprocedure('public.case_sheet_client_id(text)') IS NULL,
   'the migration creates them'),
  ('Supabase Storage is available',
   to_regclass('storage.buckets') IS NOT NULL AND to_regclass('storage.objects') IS NOT NULL,
   'storage.buckets and storage.objects'),
  ('storage.objects has an owner column',
   EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'objects' AND column_name = 'owner'),
   'used by the delete policy'),
  ('bucket case-sheets does not exist yet',
   NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'case-sheets'), 'the migration creates it'),
  ('no storage policy names clash',
   NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
               AND policyname IN ('case_sheets_read', 'case_sheets_insert', 'case_sheets_delete')),
   'case_sheets_read / _insert / _delete'),
  ('at least one active staff member',
   EXISTS (SELECT 1 FROM public.crm_staff_members WHERE is_active), 'staff will be the only ones who can mark Missed')
) AS checks(check_name, ok, detail);

-- For information (no pass/fail): existing follow-up decisions. "No" rows keep their empty details; nothing changes.
SELECT follow_up_required, count(*) AS decisions, count(follow_up_details) AS with_details
FROM public.session_follow_up_decisions GROUP BY follow_up_required ORDER BY follow_up_required;

ROLLBACK;
