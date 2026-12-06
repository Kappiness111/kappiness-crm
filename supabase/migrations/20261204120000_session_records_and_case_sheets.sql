-- Kappiness CRM: session records. No-follow-up reason, Missed is staff-only, and PDF case sheets on client profiles.
-- Owner: Aavani. Review: Sariga (parts 1-2, session workflow), Aswathy (part 3, storage and access).
--
-- WHY
--   1. When a psychologist records "no follow-up required" after a session, the clinic wants the reason.
--      record_session_follow_up_decision set follow_up_details to NULL for "No", and the CHECK
--      session_follow_up_decision_fields required it to be NULL, so a reason could not be kept.
--   2. "Mark as missed" must be available to reception (staff) only. record_attendance allowed anyone who manages
--      the psychologist (the psychologist too) to mark a session Missed. The app already hides the button for
--      psychologists; this makes the database refuse it as well.
--   3. Case sheets (PDF) must be uploadable to individual client profiles. There was no table or storage for files.
--
-- WHAT THIS CHANGES
--   1. CHECK session_follow_up_decision_fields   "No" rows may now carry follow_up_details (the reason).
--      record_session_follow_up_decision()        REPLACED (same signature and settings). "No" now REQUIRES a reason
--                                                 (3-1000 characters) and stores it. "Yes" is unchanged.
--                                                 Rows already saved as "No" without details stay valid.
--   2. record_attendance()                       REPLACED (same signature and settings). p_attended = false (Missed)
--                                                 now requires is_crm_staff(). Completed is unchanged.
--   3. public.can_access_client(uuid)            NEW helper, the same rule as the clients_read policy: staff, the
--                                                 client's primary psychologist, or a psychologist with an
--                                                 appointment for that client.
--      public.client_case_sheets                 NEW. One row per uploaded file (metadata; the file is in Storage).
--                                                 RLS: read + insert = can_access_client; delete = staff or uploader.
--      storage bucket "case-sheets"              NEW, private, PDF only, 10 MB per file. Path <client_id>/<uuid>.pdf
--      storage.objects policies case_sheets_*    read + upload = can_access_client(first folder); delete = staff or
--                                                 the object's owner. Files open through short-lived signed URLs.
--
-- WHAT THIS DOES NOT CHANGE
--   No existing rows are changed or deleted. No other tables, columns, policies or functions change.
--
-- SAFETY
--   Stops (and changes nothing) unless the two replaced functions and the CHECK are exactly the versions this was
--   written against (md5 fingerprints from 202611040001 and 202611240001), so a newer change by someone else is
--   never overwritten. Run supabase/deploy/20261204120000_01_preflight_report.sql first.
--   Rollback: supabase/deploy/20261204120000_ROLLBACK_reference.sql.

BEGIN;

-- ---------------------------------------------------------------------------------------------
-- 0. Guards
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v_md5
    FROM pg_proc WHERE oid = to_regprocedure('public.record_session_follow_up_decision(uuid,boolean,text,date,text)');
  IF v_md5 IS DISTINCT FROM '6cacf78f0871f9351af70aabe5a1d475' THEN
    RAISE EXCEPTION 'STOP: record_session_follow_up_decision is not the 202611240001 version (md5 %). Nothing was changed.', v_md5;
  END IF;

  SELECT md5(replace(prosrc, E'\r', '')) INTO v_md5
    FROM pg_proc WHERE oid = to_regprocedure('public.record_attendance(uuid,boolean,text)');
  IF v_md5 IS DISTINCT FROM 'b5acfeb14dad087caf5c38438d612a48' THEN
    RAISE EXCEPTION 'STOP: record_attendance is not the 202611040001 version (md5 %). Nothing was changed.', v_md5;
  END IF;

  SELECT md5(pg_get_constraintdef(oid)) INTO v_md5
    FROM pg_constraint
   WHERE conname = 'session_follow_up_decision_fields' AND conrelid = 'public.session_follow_up_decisions'::regclass;
  IF v_md5 IS DISTINCT FROM '75675958beb505cd0b326858aec86b57' THEN
    RAISE EXCEPTION 'STOP: CHECK session_follow_up_decision_fields is not the 202611240001 version (md5 %). Nothing was changed.', v_md5;
  END IF;

  IF to_regclass('public.client_case_sheets') IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: public.client_case_sheets already exists. Nothing was changed.';
  END IF;
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION 'STOP: Supabase Storage (storage.buckets / storage.objects) is not available. Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'case-sheets') THEN
    RAISE EXCEPTION 'STOP: a storage bucket named case-sheets already exists. Nothing was changed.';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. No-follow-up reason
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.session_follow_up_decisions DROP CONSTRAINT session_follow_up_decision_fields;
ALTER TABLE public.session_follow_up_decisions
  ADD CONSTRAINT session_follow_up_decision_fields CHECK (
    (follow_up_required AND follow_up_purpose IS NOT NULL AND follow_up_date IS NOT NULL)
    OR (NOT follow_up_required AND follow_up_purpose IS NULL AND follow_up_date IS NULL)
  );

CREATE OR REPLACE FUNCTION public.record_session_follow_up_decision(
  p_session_id uuid,
  p_follow_up_required boolean,
  p_follow_up_purpose text DEFAULT NULL,
  p_follow_up_date date DEFAULT NULL,
  p_follow_up_details text DEFAULT NULL
)
RETURNS public.session_follow_up_decisions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ses public.sessions%ROWTYPE;
  saved public.session_follow_up_decisions%ROWTYPE;
  v_today date := (now() AT TIME ZONE public.clinic_timezone())::date;
  v_purpose text := nullif(btrim(p_follow_up_purpose), '');
  v_details text := nullif(btrim(p_follow_up_details), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to record the follow-up decision.' USING ERRCODE = '42501';
  END IF;
  IF p_follow_up_required IS NULL THEN
    RAISE EXCEPTION 'Choose whether another follow-up is required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO ses FROM public.sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This session no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  IF ses.psychologist_id IS DISTINCT FROM public.current_psychologist_id() THEN
    RAISE EXCEPTION 'Only the session''s psychologist can record the follow-up decision.' USING ERRCODE = '42501';
  END IF;
  IF ses.status <> 'Completed' OR NOT EXISTS (
    SELECT 1 FROM public.appointments AS a WHERE a.id = ses.appointment_id AND a.status = 'Completed'
  ) THEN
    RAISE EXCEPTION 'Mark the session as Completed before recording its follow-up decision.' USING ERRCODE = 'P0001';
  END IF;

  IF p_follow_up_required THEN
    IF v_purpose IS NULL OR char_length(v_purpose) NOT BETWEEN 3 AND 120 THEN
      RAISE EXCEPTION 'Add a short follow-up purpose (3-120 characters).' USING ERRCODE = '22023';
    END IF;
    IF p_follow_up_date IS NULL OR p_follow_up_date < v_today THEN
      RAISE EXCEPTION 'Choose a follow-up date from today onwards.' USING ERRCODE = '22023';
    END IF;
    IF char_length(coalesce(v_details, '')) > 1000 THEN
      RAISE EXCEPTION 'Keep follow-up details under 1000 characters.' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_purpose := NULL;
    p_follow_up_date := NULL;
    -- 20261204120000: the reason no follow-up is needed is required and kept (was: v_details := NULL).
    IF v_details IS NULL OR char_length(v_details) NOT BETWEEN 3 AND 1000 THEN
      RAISE EXCEPTION 'Add the reason no follow-up is needed (3-1000 characters).' USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.session_follow_up_decisions (
    session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose,
    follow_up_date, follow_up_details, updated_by, updated_by_name, updated_at
  ) VALUES (
    ses.id, ses.client_id, ses.psychologist_id, p_follow_up_required, v_purpose,
    p_follow_up_date, v_details, auth.uid(), public.current_actor_name(), now()
  )
  ON CONFLICT (session_id) DO UPDATE SET
    follow_up_required = EXCLUDED.follow_up_required,
    follow_up_purpose = EXCLUDED.follow_up_purpose,
    follow_up_date = EXCLUDED.follow_up_date,
    follow_up_details = EXCLUDED.follow_up_details,
    updated_by = EXCLUDED.updated_by,
    updated_by_name = EXCLUDED.updated_by_name,
    updated_at = EXCLUDED.updated_at
  RETURNING * INTO saved;
  RETURN saved;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Missed is recorded by staff only
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_attendance(p_appointment_id uuid, p_attended boolean, p_outcome text DEFAULT NULL)
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  appt public.appointments%ROWTYPE;
  v_status text := CASE WHEN p_attended THEN 'Completed' ELSE 'Missed' END;
BEGIN
  SELECT * INTO appt FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This appointment no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  IF p_attended IS NULL THEN
    RAISE EXCEPTION 'Say whether the client attended.' USING ERRCODE = '22023';
  END IF;
  IF NOT public._can_manage_psychologist(appt.psychologist_id) THEN
    RAISE EXCEPTION 'You do not have permission to record attendance for this appointment.' USING ERRCODE = '42501';
  END IF;
  -- 20261204120000: only reception (staff) may mark an appointment as missed.
  IF NOT p_attended AND NOT public.is_crm_staff() THEN
    RAISE EXCEPTION 'Only reception can mark an appointment as missed.' USING ERRCODE = '42501';
  END IF;
  IF appt.status NOT IN ('Scheduled', 'Confirmed') THEN
    RAISE EXCEPTION 'Attendance cannot be recorded for a % appointment.', appt.status USING ERRCODE = 'P0001';
  END IF;
  IF appt.starts_at > now() THEN
    RAISE EXCEPTION 'Attendance can be recorded once the appointment has started.' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('kappiness.status_reason', CASE WHEN p_attended THEN 'Client attended' ELSE 'Client did not attend' END, true);
  UPDATE public.appointments
    SET status = v_status, attendance_marked_at = now(), attendance_marked_by = auth.uid(),
        attendance_marked_by_name = public.current_actor_name()
    WHERE id = p_appointment_id
    RETURNING * INTO appt;
  UPDATE public.sessions
    SET status = v_status, outcome = coalesce(nullif(btrim(p_outcome), ''), outcome),
        updated_by = auth.uid(), updated_by_name = public.current_actor_name()
    WHERE appointment_id = p_appointment_id;
  PERFORM public._log_client_activity(appt.client_id,
    CASE WHEN p_attended THEN 'Session completed' ELSE 'Client missed the appointment' END);
  RETURN appt;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Case sheets
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_access_client(p_client_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_client_id IS NOT NULL AND (
    public.is_crm_staff()
    OR EXISTS (
      SELECT 1 FROM public.clients AS c
      WHERE c.id = p_client_id
        AND (
          c.primary_psychologist_id = public.current_psychologist_id()
          OR EXISTS (
            SELECT 1 FROM public.appointments AS a
            WHERE a.client_id = c.id AND a.psychologist_id = public.current_psychologist_id()
          )
        )
    )
  );
$$;
COMMENT ON FUNCTION public.can_access_client(uuid) IS
  'True for CRM staff and for psychologists who can read the client (same rule as clients_read). (20261204120000)';
REVOKE ALL ON FUNCTION public.can_access_client(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_client(uuid) TO authenticated;

CREATE TABLE public.client_case_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  storage_path text NOT NULL UNIQUE,
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  uploaded_by uuid NOT NULL DEFAULT auth.uid(),
  uploaded_by_name text NOT NULL DEFAULT public.current_actor_name(),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- the file lives in the client's own folder: <client_id>/<file>.pdf
  CONSTRAINT client_case_sheets_path CHECK (storage_path LIKE client_id::text || '/%.pdf')
);
CREATE INDEX idx_client_case_sheets_client ON public.client_case_sheets (client_id, created_at DESC);
COMMENT ON TABLE public.client_case_sheets IS
  'PDF case sheets on a client profile. The file is in storage bucket case-sheets at storage_path. (20261204120000)';

ALTER TABLE public.client_case_sheets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.client_case_sheets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.client_case_sheets TO authenticated;

CREATE POLICY client_case_sheets_read ON public.client_case_sheets FOR SELECT TO authenticated
  USING (public.can_access_client(client_id));
CREATE POLICY client_case_sheets_insert ON public.client_case_sheets FOR INSERT TO authenticated
  WITH CHECK (public.can_access_client(client_id) AND uploaded_by = auth.uid());
CREATE POLICY client_case_sheets_delete ON public.client_case_sheets FOR DELETE TO authenticated
  USING (public.is_crm_staff() OR uploaded_by = auth.uid());

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('case-sheets', 'case-sheets', false, 10485760, ARRAY['application/pdf']);

-- The first folder of an object's path is the client id. A path whose first folder is not a uuid matches nothing.
CREATE OR REPLACE FUNCTION public.case_sheet_client_id(p_name text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text := split_part(coalesce(p_name, ''), '/', 1);
BEGIN
  IF v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN v::uuid;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.case_sheet_client_id(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.case_sheet_client_id(text) TO authenticated;

CREATE POLICY case_sheets_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'case-sheets' AND public.can_access_client(public.case_sheet_client_id(name)));
CREATE POLICY case_sheets_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'case-sheets'
    AND lower(name) LIKE '%.pdf'
    AND public.can_access_client(public.case_sheet_client_id(name))
  );
CREATE POLICY case_sheets_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'case-sheets'
    AND public.can_access_client(public.case_sheet_client_id(name))
    AND (public.is_crm_staff() OR owner = auth.uid())
  );

COMMIT;
