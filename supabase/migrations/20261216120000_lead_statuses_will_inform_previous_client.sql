-- Lead statuses (clinic request, 16 Dec 2026):
--   Contacted             -> Will Inform        (renamed)
--   Awaiting Confirmation -> Yet to Confirm     (renamed)
--   Follow-up Required    -> removed; existing leads move to Will Inform
--   Previous Client       -> new, with leads.follow_up_number (entered by staff)
-- Also: Individual counselling is 60 minutes, and appointment changes are published to Realtime so the calendars
-- refresh on their own when a time is moved.
--
-- New status list:
--   New Lead, Will Inform, Interested, Yet to Confirm, Previous Client, Confirmed, Not Interested, Lost Lead
-- Allowed moves (Confirmed, Not Interested and Lost Lead stay final):
--   New Lead        -> Will Inform, Interested, Yet to Confirm, Previous Client, Confirmed, Not Interested, Lost Lead
--   Will Inform     -> Interested, Yet to Confirm, Previous Client, Confirmed, Not Interested, Lost Lead
--   Interested      -> Will Inform, Yet to Confirm, Confirmed, Not Interested, Lost Lead
--   Yet to Confirm  -> Will Inform, Confirmed, Not Interested, Lost Lead
--   Previous Client -> Will Inform, Interested, Yet to Confirm, Confirmed, Not Interested, Lost Lead

-- 1. Rename existing rows. Renaming is not a workflow move, so the workflow and client-sync triggers are paused.
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE public.leads DISABLE TRIGGER leads_enforce_workflow;
ALTER TABLE public.leads DISABLE TRIGGER leads_sync_client;

UPDATE public.leads SET status = CASE status
    WHEN 'Contacted' THEN 'Will Inform'
    WHEN 'Follow-up Required' THEN 'Will Inform'
    WHEN 'Awaiting Confirmation' THEN 'Yet to Confirm'
  END
WHERE status IN ('Contacted', 'Follow-up Required', 'Awaiting Confirmation');

ALTER TABLE public.leads ENABLE TRIGGER leads_enforce_workflow;
ALTER TABLE public.leads ENABLE TRIGGER leads_sync_client;

ALTER TABLE public.leads ADD CONSTRAINT leads_status_check CHECK (status = ANY (ARRAY[
  'New Lead', 'Will Inform', 'Interested', 'Yet to Confirm', 'Previous Client', 'Confirmed', 'Not Interested', 'Lost Lead'
]));

-- 2. Follow-up number for previous clients (which follow-up session this enquiry is about).
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS follow_up_number integer;
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_follow_up_number_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_follow_up_number_check
  CHECK (follow_up_number IS NULL OR follow_up_number BETWEEN 1 AND 999);

-- 3. Workflow trigger with the new statuses.
CREATE OR REPLACE FUNCTION public.enforce_lead_workflow()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  allowed text[];
  signed_in boolean := auth.uid() IS NOT NULL; -- false for the SQL editor / service role
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF signed_in AND NOT public.is_crm_staff() THEN
      RAISE EXCEPTION 'Only CRM staff can change lead statuses.' USING ERRCODE = '42501';
    END IF;

    allowed := CASE OLD.status
      WHEN 'New Lead' THEN
        ARRAY['Will Inform', 'Interested', 'Yet to Confirm', 'Previous Client', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Will Inform' THEN
        ARRAY['Interested', 'Yet to Confirm', 'Previous Client', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Interested' THEN
        ARRAY['Will Inform', 'Yet to Confirm', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Yet to Confirm' THEN
        ARRAY['Will Inform', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Previous Client' THEN
        ARRAY['Will Inform', 'Interested', 'Yet to Confirm', 'Confirmed', 'Not Interested', 'Lost Lead']
      ELSE ARRAY[]::text[] -- Confirmed, Not Interested and Lost Lead are final
    END;
    IF NOT coalesce(NEW.status = ANY(allowed), false) THEN
      RAISE EXCEPTION 'A lead cannot move from % to %.', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.assigned_psychologist_id IS DISTINCT FROM OLD.assigned_psychologist_id
     AND signed_in AND NOT public.is_crm_staff() THEN
    RAISE EXCEPTION 'Only CRM staff can assign psychologists.' USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'Confirmed'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'Confirmed'
          OR NEW.assigned_psychologist_id IS DISTINCT FROM OLD.assigned_psychologist_id) THEN
    IF NEW.assigned_psychologist_id IS NULL THEN
      RAISE EXCEPTION 'Assign a psychologist before setting this lead to Confirmed.' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.psychologists WHERE id = NEW.assigned_psychologist_id AND is_active) THEN
      RAISE EXCEPTION 'The assigned psychologist is not active. Choose an active psychologist.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.status IN ('Not Interested', 'Lost Lead')
     AND NULLIF(BTRIM(NEW.not_converted_reason), '') IS NULL
     AND (TG_OP = 'INSERT'
          OR OLD.status IS DISTINCT FROM NEW.status
          OR NULLIF(BTRIM(OLD.not_converted_reason), '') IS NOT NULL) THEN
    RAISE EXCEPTION 'Add a reason before marking this lead as %.', NEW.status USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

-- 4. update_lead_with_history: new statuses, and follow_up_number may be saved.
CREATE OR REPLACE FUNCTION public.update_lead_with_history(p_lead_id uuid, p_expected_status text, p_changes jsonb, p_events jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  current_lead public.leads%ROWTYPE;
  current_json jsonb;
  saved_lead jsonb;
  changes jsonb := COALESCE(p_changes, '{}'::jsonb);
  event jsonb;
  event_type text;
  target_status text;
  target_psychologist text;
  target_reason text;
  status_event_count integer;
  v_column_name text;
  assignments text := '';
  allowed_columns constant text[] := ARRAY[
    'status', 'next_follow_up_at', 'assigned_staff', 'assigned_psychologist_id',
    'not_converted_reason', 'service_interest', 'notes', 'source',
    'contact_method', 'follow_up_number', 'updated_at'
  ];
  lead_statuses constant text[] := ARRAY[
    'New Lead', 'Will Inform', 'Interested', 'Yet to Confirm', 'Previous Client',
    'Confirmed', 'Not Interested', 'Lost Lead'
  ];
  reason_statuses constant text[] := ARRAY['Not Interested', 'Lost Lead'];
BEGIN
  IF p_lead_id IS NULL OR p_expected_status IS NULL OR jsonb_typeof(changes) <> 'object' THEN
    RAISE EXCEPTION 'Invalid lead status update request.' USING ERRCODE = '22023';
  END IF;

  IF changes ? 'status' AND NOT (COALESCE(changes->>'status', '') = ANY(lead_statuses)) THEN
    RAISE EXCEPTION 'Choose a valid lead status.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_object_keys(changes) AS supplied(key)
    WHERE NOT supplied.key = ANY(allowed_columns)
  ) THEN
    RAISE EXCEPTION 'The update contains an unsupported lead field.' USING ERRCODE = '22023';
  END IF;

  IF p_events IS NOT NULL AND jsonb_typeof(p_events) <> 'array' THEN
    RAISE EXCEPTION 'Invalid activity history.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(COALESCE(p_events, '[]'::jsonb)) > 5 THEN
    RAISE EXCEPTION 'Too many history entries for one lead update.' USING ERRCODE = '22023';
  END IF;
  SELECT COUNT(*) INTO status_event_count
  FROM jsonb_array_elements(COALESCE(p_events, '[]'::jsonb)) AS items(value)
  WHERE value->>'type' = 'status';

  IF status_event_count > 1 THEN
    RAISE EXCEPTION 'A lead update cannot contain duplicate status history entries.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO current_lead
  FROM public.leads
  WHERE id = p_lead_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This lead no longer exists. Refresh the page and try again.' USING ERRCODE = 'P0001';
  END IF;
  current_json := to_jsonb(current_lead);

  IF current_lead.status IS DISTINCT FROM p_expected_status THEN
    RAISE EXCEPTION 'This lead was changed elsewhere. Refresh it before making another change.' USING ERRCODE = 'P0001';
  END IF;

  target_status := COALESCE(changes->>'status', current_lead.status);
  IF (target_status IS DISTINCT FROM current_lead.status AND status_event_count <> 1)
     OR (target_status IS NOT DISTINCT FROM current_lead.status AND status_event_count <> 0) THEN
    RAISE EXCEPTION 'The status history does not match the requested status change.' USING ERRCODE = '22023';
  END IF;

  target_psychologist := CASE
    WHEN changes ? 'assigned_psychologist_id' THEN NULLIF(changes->>'assigned_psychologist_id', '')
    ELSE current_json->>'assigned_psychologist_id'
  END;
  target_reason := CASE
    WHEN changes ? 'not_converted_reason' THEN NULLIF(BTRIM(changes->>'not_converted_reason'), '')
    ELSE NULLIF(BTRIM(current_json->>'not_converted_reason'), '')
  END;

  -- Early, friendly versions of two trigger rules (the trigger remains the authority).
  IF target_status = 'Confirmed' AND target_psychologist IS NULL
     AND (current_lead.status IS DISTINCT FROM 'Confirmed' OR changes ? 'assigned_psychologist_id') THEN
    RAISE EXCEPTION 'Assign a psychologist before setting this lead to Confirmed.' USING ERRCODE = 'P0001';
  END IF;

  IF target_status = ANY(reason_statuses) AND target_reason IS NULL
     AND (current_lead.status IS DISTINCT FROM target_status OR changes ? 'not_converted_reason') THEN
    RAISE EXCEPTION 'Add a reason before marking this lead as %.', target_status USING ERRCODE = 'P0001';
  END IF;

  -- A closed (Not Interested / Lost Lead) lead needs no follow-ups. A lead leaving one of those statuses
  -- (not possible in the current matrix; kept for safety) drops the old reason; the history keeps it.
  IF target_status = ANY(reason_statuses) AND current_lead.status IS DISTINCT FROM target_status THEN
    changes := jsonb_set(changes, '{next_follow_up_at}', 'null'::jsonb, true);
  END IF;
  IF current_lead.status = ANY(reason_statuses) AND NOT (target_status = ANY(reason_statuses)) THEN
    changes := jsonb_set(changes, '{not_converted_reason}', 'null'::jsonb, true);
  END IF;

  FOR v_column_name IN SELECT jsonb_object_keys(changes) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns AS c
      WHERE c.table_schema = 'public' AND c.table_name = 'leads' AND c.column_name = v_column_name
    ) THEN
      IF changes->v_column_name = 'null'::jsonb OR changes->>v_column_name = '' THEN
        changes := changes - v_column_name;
        CONTINUE;
      END IF;
      RAISE EXCEPTION 'The leads table is missing the % column.', v_column_name USING ERRCODE = 'P0001';
    END IF;
    assignments := assignments || CASE WHEN assignments = '' THEN '' ELSE ', ' END
      || format('%1$I = (jsonb_populate_record(NULL::public.leads, $1)).%1$I', v_column_name);
  END LOOP;

  -- The UPDATE fires enforce_lead_workflow (transitions, staff check, psychologist, reason) BEFORE any history row.
  IF assignments <> '' THEN
    EXECUTE format(
      'UPDATE public.leads AS l SET %s WHERE l.id = $2 RETURNING to_jsonb(l)',
      assignments
    ) INTO saved_lead USING changes, p_lead_id;
  ELSE
    saved_lead := current_json;
  END IF;

  FOR event IN SELECT value FROM jsonb_array_elements(COALESCE(p_events, '[]'::jsonb)) AS items(value) LOOP
    event_type := CASE event->>'type'
      WHEN 'status' THEN 'Status change'
      WHEN 'followup' THEN 'Follow-up'
      WHEN 'update' THEN 'Lead update'
      ELSE NULL
    END;
    IF event_type IS NULL THEN
      RAISE EXCEPTION 'The history contains an unsupported event.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.lead_activities (lead_id, activity_type, staff_member, notes)
    VALUES (p_lead_id, event_type, NULL, NULLIF(event->>'text', ''));
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'lead', saved_lead, 'events_saved', true);
END;
$function$;

-- 5. Individual counselling: 60 minutes (was 50). Existing appointments keep their booked times.
UPDATE public.services SET duration_minutes = 60 WHERE name = 'Individual counselling' AND duration_minutes <> 60;

-- 6. Publish appointment changes to Realtime (RLS still decides who receives which rows).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'appointments'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.appointments;
  END IF;
END;
$$;
