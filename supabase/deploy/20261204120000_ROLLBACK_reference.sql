-- Kappiness CRM: ROLLBACK REFERENCE for 20261204120000_session_records_and_case_sheets.sql.
-- Reference only: read it and decide before running. It restores the 202611040001 / 202611240001 behaviour.
--
-- BEFORE RUNNING
--   * Case sheets: uploaded PDFs are client records. Download any you need first (Storage > case-sheets).
--     Supabase does not allow deleting storage.objects rows with SQL: empty the bucket in the dashboard
--     (Storage > case-sheets > select all > delete) BEFORE this script, or step 3 stops.
--   * No-follow-up reasons: "No" decisions saved after the migration carry a reason in follow_up_details. The old
--     CHECK forbids that, so step 1 clears those reasons (they stay visible in this script's first result set).

BEGIN;

-- What will be lost (shown before anything changes)
SELECT session_id, updated_by_name, updated_at, follow_up_details AS reason_to_be_cleared
FROM public.session_follow_up_decisions WHERE NOT follow_up_required AND follow_up_details IS NOT NULL;
SELECT count(*) AS case_sheet_rows_to_be_dropped FROM public.client_case_sheets;

-- 1. Follow-up decision: old CHECK and old function
UPDATE public.session_follow_up_decisions SET follow_up_details = NULL
WHERE NOT follow_up_required AND follow_up_details IS NOT NULL;
ALTER TABLE public.session_follow_up_decisions DROP CONSTRAINT session_follow_up_decision_fields;
ALTER TABLE public.session_follow_up_decisions
  ADD CONSTRAINT session_follow_up_decision_fields CHECK (
    (follow_up_required AND follow_up_purpose IS NOT NULL AND follow_up_date IS NOT NULL)
    OR (NOT follow_up_required AND follow_up_purpose IS NULL AND follow_up_date IS NULL AND follow_up_details IS NULL)
  );
-- Re-run the CREATE OR REPLACE FUNCTION public.record_session_follow_up_decision(...) block from
-- supabase/migrations/202611240001_session_management_completion.sql here (copy it verbatim).

-- 2. record_attendance: re-run the CREATE OR REPLACE FUNCTION public.record_attendance(...) block from
-- supabase/migrations/202611040001_clients_appointments_sessions.sql here (copy it verbatim).

-- 3. Case sheets
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'case-sheets') THEN
    RAISE EXCEPTION 'STOP: the case-sheets bucket still has files. Empty it in the dashboard first.';
  END IF;
END
$$;
DROP POLICY IF EXISTS case_sheets_read ON storage.objects;
DROP POLICY IF EXISTS case_sheets_insert ON storage.objects;
DROP POLICY IF EXISTS case_sheets_delete ON storage.objects;
DELETE FROM storage.buckets WHERE id = 'case-sheets';
DROP TABLE IF EXISTS public.client_case_sheets;
DROP FUNCTION IF EXISTS public.case_sheet_client_id(text);
DROP FUNCTION IF EXISTS public.can_access_client(uuid);

COMMIT;
