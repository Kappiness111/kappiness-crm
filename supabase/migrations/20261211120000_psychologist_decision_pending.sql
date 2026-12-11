-- Decision pending: after a session the psychologist can record that the client will decide about another session
-- later. The CRM then opens one Type B "Contact client" follow-up, so staff see it on the Follow-ups page.
--
-- Only change to create_follow_up: a psychologist may now create Type B (not only Type A) follow-ups, and still
-- only for their own clients (the client's primary psychologist, or the psychologist of the linked recommendation).
-- Staff permissions, validation and the one-open-follow-up-per-kind rule are unchanged.

CREATE OR REPLACE FUNCTION public.create_follow_up(p_client_id uuid, p_follow_up_type text, p_recommendation_id uuid DEFAULT NULL::uuid, p_due_on date DEFAULT NULL::date, p_assigned_staff_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text)
 RETURNS follow_ups
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cli public.clients%ROWTYPE;
  rec public.follow_up_recommendations%ROWTYPE;
  saved public.follow_ups%ROWTYPE;
  v_psychologist uuid;
  v_previous uuid;
  v_number integer;
  v_staff boolean := coalesce(public.is_crm_staff(), false);
  v_today date := (now() AT TIME ZONE public.clinic_timezone())::date;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to create follow-ups.' USING ERRCODE = '42501';
  END IF;
  IF p_follow_up_type IS NULL OR p_follow_up_type NOT IN ('Type A', 'Type B') THEN
    RAISE EXCEPTION 'Choose Type A (next session) or Type B (contact the client again).' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO cli FROM public.clients WHERE id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This client no longer exists.' USING ERRCODE = 'P0001';
  END IF;

  IF p_recommendation_id IS NOT NULL THEN
    SELECT * INTO rec FROM public.follow_up_recommendations WHERE id = p_recommendation_id FOR UPDATE;
    IF NOT FOUND OR rec.client_id <> p_client_id THEN
      RAISE EXCEPTION 'That recommendation does not belong to this client.' USING ERRCODE = 'P0001';
    END IF;
    IF rec.status <> 'Open' THEN
      RAISE EXCEPTION 'That recommendation has already been scheduled or closed.' USING ERRCODE = 'P0001';
    END IF;
    v_psychologist := rec.psychologist_id;
    v_previous := rec.session_id;
  ELSE
    v_psychologist := cli.primary_psychologist_id;
    SELECT s.id INTO v_previous FROM public.sessions AS s
      WHERE s.client_id = p_client_id AND s.status = 'Completed'
      ORDER BY s.starts_at DESC LIMIT 1;
  END IF;

  -- coalesce: a NULL must mean "no" (NOT NULL would let the caller through).
  -- A psychologist may create either type for their own client (Type B = "Decision pending", staff contact them).
  IF NOT (v_staff OR coalesce(v_psychologist = public.current_psychologist_id(), false)) THEN
    RAISE EXCEPTION 'You do not have permission to create this follow-up.' USING ERRCODE = '42501';
  END IF;
  IF p_assigned_staff_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.crm_staff_members AS m WHERE m.user_id = p_assigned_staff_id AND m.is_active
  ) THEN
    RAISE EXCEPTION 'Assign the follow-up to an active staff member.' USING ERRCODE = 'P0001';
  END IF;
  IF p_due_on IS NOT NULL AND p_due_on < v_today THEN
    RAISE EXCEPTION 'Choose a due date from today onwards.' USING ERRCODE = '22023';
  END IF;

  IF p_follow_up_type = 'Type A' THEN
    SELECT count(*) + 1 INTO v_number FROM public.sessions AS s
      WHERE s.client_id = p_client_id AND s.status = 'Completed';
  END IF;

  BEGIN
    INSERT INTO public.follow_ups (
      follow_up_type, status, recommendation_id, previous_session_id, client_id, psychologist_id, session_number,
      due_on, assigned_staff_id, notes, created_by, created_by_name, updated_by, updated_by_name
    ) VALUES (
      p_follow_up_type, CASE WHEN p_follow_up_type = 'Type A' THEN 'Upcoming' ELSE 'Contact Needed' END,
      p_recommendation_id, v_previous, p_client_id, v_psychologist, v_number,
      coalesce(p_due_on, rec.recommended_date, v_today), p_assigned_staff_id, nullif(btrim(p_notes), ''),
      auth.uid(), public.current_actor_name(), auth.uid(), public.current_actor_name()
    ) RETURNING * INTO saved;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An open follow-up of this kind already exists for this client.' USING ERRCODE = '23505';
  END;

  PERFORM public._log_client_activity(p_client_id, format('Follow-up created (%s)', p_follow_up_type));
  RETURN saved;
END;
$function$;
