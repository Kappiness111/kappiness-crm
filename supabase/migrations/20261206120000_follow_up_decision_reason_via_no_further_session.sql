-- Kappiness CRM: "No follow-up required" no longer needs a reason in follow_up_details.
-- Owner: Aavani. Review: Sariga (session workflow).
--
-- WHY
--   20261204120000 made record_session_follow_up_decision require a reason (kept in follow_up_details) for
--   "No follow-up required". Sariga's 202612040006 added the proper place for that reason
--   (session_follow_up_decisions.no_follow_up_reason, saved by record_session_no_further_session), and that function
--   calls record_session_follow_up_decision(session, false) without details, so it was refused. The app now saves
--   the reason through record_session_no_further_session.
--
-- WHAT THIS CHANGES
--   record_session_follow_up_decision: for "No follow-up required" the details are cleared again (as before
--   20261204120000). Everything else is unchanged. The relaxed check constraint from 20261204120000 stays (harmless).
--
-- GUARD: runs only on the version from 20261204120000 (md5 of the source, line endings ignored).

BEGIN;

DO $$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.record_session_follow_up_decision(uuid,boolean,text,date,text)'))
       IS DISTINCT FROM 'bf711daeb8425667b6849354b9029079' THEN
    RAISE EXCEPTION 'STOP: record_session_follow_up_decision is not the expected version. Nothing was changed.';
  END IF;
END
$$;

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
    -- The reason no follow-up is needed is stored by record_session_no_further_session (202612040006).
    v_details := NULL;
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

COMMIT;
