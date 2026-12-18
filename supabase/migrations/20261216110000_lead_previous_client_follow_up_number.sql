-- Kappiness CRM: lead management (Task 1, 16 Dec 2026).
-- Owner: Aswathy (backend / database).
--
-- WHAT THIS CHANGES
--   1. Next follow-up date is required when a lead is CREATED as New Lead by a signed-in user (every lead created in
--      the CRM). Direct SQL without a signed-in user (SQL editor, the hand-run demo seed, SQL test fixtures) is not
--      checked, the same split the workflow trigger already uses for its staff rule. Existing leads are not touched
--      and stay editable: editing or clearing the date of an existing New Lead is still allowed.
--   2. New lead status 'Previous Client' (a returning client's enquiry). It is an open status, like New Lead:
--        a lead may be created as Previous Client, or move to it from New Lead or Contacted;
--        Previous Client may move to Contacted, Interested, Follow-up Required, Awaiting Confirmation, Confirmed,
--        Not Interested or Lost Lead. No reason is needed. Confirmed still needs an active psychologist.
--      Day 24 client linking is unchanged: link_lead_to_client / convert_lead_to_existing_client only refuse
--      Confirmed leads, so a Previous Client lead can be linked to the existing client and converted as before.
--   3. leads.follow_up_number: how many follow-ups the previous client has already taken, entered by staff.
--        whole number 0..999                                  (CHECK leads_follow_up_number_range)
--        required while the lead is Previous Client           (CHECK leads_previous_client_follow_up_number)
--        set or changed only while the lead is Previous Client; a lead that moves on keeps its number
--                                                             (trigger leads_follow_up_fields)
--      update_lead_with_history accepts it (allowlist) and gives the required-number rule a clear message.
--   4. list_leads_by_date(p_date_field, p_from, p_to): leads by created_at or next_follow_up_at, whole clinic days
--      (Asia/Kolkata, public.clinic_timezone()): from 00:00 IST on p_from to before 00:00 IST on the day after p_to.
--      SECURITY INVOKER, so the caller's leads RLS (active CRM staff membership) applies. New index on created_at.
--
-- REPLACED FUNCTIONS (bodies copied verbatim from their last migrations; only the marked parts differ)
--   enforce_lead_workflow()      from 20261204140000: Previous Client added to the transition matrix.
--   update_lead_with_history()   from 20261123161850: 'Previous Client' in lead_statuses, 'follow_up_number' in
--                                allowed_columns, one early check for the required number. Signature, return type,
--                                SECURITY INVOKER, search_path and grants are unchanged.
--   Not touched: convert_lead_to_appointment, convert_lead_to_existing_client, link/unlink, sync_client_from_lead,
--   enforce_active_lead_psychologist, appointments, sessions, attendance, incentives, reminders, follow-ups.
--
-- GUARD: refuses to run (and changes nothing) unless both functions are exactly the versions this was written
--   against (md5 of the source, line endings ignored), the status constraint is the eight-status one, every lead has
--   one of those eight statuses, and follow_up_number / list_leads_by_date do not exist yet.
--
-- TESTS (disposable database only): supabase/tests/lead_management_task1_test.sql; app rules in
--   tests/new-lead.test.mjs, tests/lead-follow-up-number.test.mjs, tests/lead-date-filter.test.mjs.
--
-- ROLLBACK (only while no lead uses Previous Client or a follow-up number)
--   BEGIN;
--   DROP FUNCTION public.list_leads_by_date(text, date, date);
--   DROP INDEX IF EXISTS public.idx_leads_created_at;
--   DROP TRIGGER leads_follow_up_fields ON public.leads;
--   DROP FUNCTION public.enforce_lead_follow_up_fields();
--   ALTER TABLE public.leads DROP COLUMN follow_up_number;   -- drops both follow-up number constraints
--   ALTER TABLE public.leads DROP CONSTRAINT leads_status_check;
--   ALTER TABLE public.leads ADD CONSTRAINT leads_status_check CHECK (status IN ('New Lead', 'Contacted', 'Interested',
--     'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead'));
--   then re-run the function bodies from 20261204140000 (enforce_lead_workflow) and 20261123161850 section 5
--   (update_lead_with_history).
--   COMMIT;
--
-- APPLIED TO PRODUCTION BY HAND (Supabase SQL Editor, 18 Dec 2026), before 20261216120000 (Aavani), which replaced its
-- enforce_lead_workflow, update_lead_with_history and status list. Written as 20261216120000 and filed as
-- 20261216110000 so that a fresh database runs it first; the "20261216120000" texts in the SQL below are kept as
-- production ran them. It is not in production's migration history: record it there with `supabase migration repair
-- --status applied 20261216110000` (records the version, runs no SQL) just before the PR that adds this file merges
-- into main. NEVER run it on production again (its guard refuses anyway). The ROLLBACK above is for the database
-- before 20261216120000 and must not be used on production. Only these header lines were changed when the file moved;
-- everything from BEGIN; on is unchanged. See supabase/migrations/README.md.

BEGIN;

/* =====================================================================
   0. Guard
   ===================================================================== */
DO $$
DECLARE
  v_text text;
BEGIN
  IF to_regprocedure('public.enforce_lead_workflow()') IS NULL
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.enforce_lead_workflow()'::regprocedure)
        <> '6825deee78111b9c4536dfa9cea23ce6' THEN
    RAISE EXCEPTION 'STOP: public.enforce_lead_workflow() is not the expected version (20261204140000). Nothing was changed.';
  END IF;
  IF to_regprocedure('public.update_lead_with_history(uuid,text,jsonb,jsonb)') IS NULL
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
         WHERE oid = 'public.update_lead_with_history(uuid,text,jsonb,jsonb)'::regprocedure)
        <> '0a62ea753396e7da751446e34373c29e' THEN
    RAISE EXCEPTION 'STOP: public.update_lead_with_history() is not the expected version (20261123161850). Nothing was changed.';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_text
  FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check';
  IF v_text IS DISTINCT FROM
     'CHECK ((status = ANY (ARRAY[''New Lead''::text, ''Contacted''::text, ''Interested''::text, ''Follow-up Required''::text, ''Awaiting Confirmation''::text, ''Confirmed''::text, ''Not Interested''::text, ''Lost Lead''::text])))' THEN
    RAISE EXCEPTION 'STOP: leads_status_check is not the expected eight-status constraint: %. Nothing was changed.', coalesce(v_text, '(missing)');
  END IF;
  IF EXISTS (SELECT 1 FROM public.leads
             WHERE status IS NULL OR status NOT IN ('New Lead', 'Contacted', 'Interested', 'Follow-up Required',
                                                    'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead')) THEN
    RAISE EXCEPTION 'STOP: a lead has a status outside the eight statuses. Nothing was changed.';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'follow_up_number')
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('list_leads_by_date', 'enforce_lead_follow_up_fields')
                AND pronamespace = 'public'::regnamespace)
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_follow_up_fields') THEN
    RAISE EXCEPTION 'STOP: this migration (or part of it) has already been applied. Nothing was changed.';
  END IF;
  IF to_regprocedure('public.clinic_timezone()') IS NULL THEN
    RAISE EXCEPTION 'STOP: public.clinic_timezone() is missing (202611040001). Nothing was changed.';
  END IF;
END
$$;

/* =====================================================================
   1. Status vocabulary: nine statuses
   ===================================================================== */
ALTER TABLE public.leads DROP CONSTRAINT leads_status_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_status_check
  CHECK (status IN ('New Lead', 'Previous Client', 'Contacted', 'Interested', 'Follow-up Required',
                    'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead'));

/* =====================================================================
   2. Follow-up number
   ===================================================================== */
ALTER TABLE public.leads ADD COLUMN follow_up_number integer;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_follow_up_number_range CHECK (follow_up_number BETWEEN 0 AND 999);
-- No lead is Previous Client yet, so validating this cannot fail.
ALTER TABLE public.leads
  ADD CONSTRAINT leads_previous_client_follow_up_number CHECK (status <> 'Previous Client' OR follow_up_number IS NOT NULL);
COMMENT ON COLUMN public.leads.follow_up_number IS
  'How many follow-ups a Previous Client lead has already taken, entered by staff (0-999). Required while the lead is '
  'Previous Client; set or changed only in that status; kept when the lead moves on (20261216120000).';

/* =====================================================================
   3. Field rules on insert / follow-up number change
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.enforce_lead_follow_up_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- A lead created as New Lead needs its next follow-up date. Only checked for signed-in users (every lead created
  -- in the CRM); direct SQL without a user (SQL editor, seeds) is not, like the staff rule in enforce_lead_workflow.
  IF TG_OP = 'INSERT' AND NEW.status = 'New Lead' AND NEW.next_follow_up_at IS NULL AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Add a next follow-up date for a new lead.' USING ERRCODE = 'P0001';
  END IF;

  -- The follow-up number belongs to Previous Client leads: it is set or changed only in that status. A lead that
  -- moves on to another status keeps the number it had (only the status changes, so the number is not distinct).
  IF NEW.status IS DISTINCT FROM 'Previous Client'
     AND ((TG_OP = 'INSERT' AND NEW.follow_up_number IS NOT NULL)
          OR (TG_OP = 'UPDATE' AND NEW.follow_up_number IS DISTINCT FROM OLD.follow_up_number)) THEN
    RAISE EXCEPTION 'The follow-up number can only be set while the lead is Previous Client.' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_lead_follow_up_fields() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER leads_follow_up_fields
  BEFORE INSERT OR UPDATE OF follow_up_number ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_lead_follow_up_fields();

/* =====================================================================
   4. Workflow trigger function (from 20261204140000; Previous Client added)
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.enforce_lead_workflow()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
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
        ARRAY['Previous Client', 'Contacted', 'Interested', 'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Previous Client' THEN
        ARRAY['Contacted', 'Interested', 'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Contacted' THEN
        ARRAY['Previous Client', 'Interested', 'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Interested' THEN
        ARRAY['Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Follow-up Required' THEN
        ARRAY['Contacted', 'Interested', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Awaiting Confirmation' THEN
        ARRAY['Follow-up Required', 'Confirmed', 'Not Interested', 'Lost Lead']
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
$$;

/* =====================================================================
   5. Atomic lead update + history (from 20261123161850 section 5)
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.update_lead_with_history(
  p_lead_id uuid,
  p_expected_status text,
  p_changes jsonb,
  p_events jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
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
    'contact_method', 'updated_at', 'follow_up_number'
  ];
  lead_statuses constant text[] := ARRAY[
    'New Lead', 'Previous Client', 'Contacted', 'Interested', 'Follow-up Required', 'Awaiting Confirmation',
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

  -- 20261216120000: a Previous Client lead needs its follow-up number (leads_previous_client_follow_up_number is the
  -- authority; this only gives the same rule a clear message before anything is written).
  IF target_status = 'Previous Client'
     AND NULLIF(CASE WHEN changes ? 'follow_up_number' THEN changes->>'follow_up_number'
                     ELSE current_json->>'follow_up_number' END, '') IS NULL THEN
    RAISE EXCEPTION 'Enter how many follow-ups this previous client has taken.' USING ERRCODE = 'P0001';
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
$$;
-- CREATE OR REPLACE keeps the existing owner and grants (authenticated + service_role; not anon, not PUBLIC).

/* =====================================================================
   6. Date filtering in clinic days
   ===================================================================== */
CREATE INDEX IF NOT EXISTS idx_leads_created_at ON public.leads (created_at);
-- next_follow_up_at already has idx_leads_follow_up.

CREATE OR REPLACE FUNCTION public.list_leads_by_date(p_date_field text, p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS SETOF public.leads
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  -- Whole clinic days: 00:00 Asia/Kolkata on p_from up to (not including) 00:00 on the day after p_to.
  v_from timestamptz := CASE WHEN p_from IS NOT NULL THEN p_from::timestamp AT TIME ZONE public.clinic_timezone() END;
  v_to timestamptz := CASE WHEN p_to IS NOT NULL THEN (p_to + 1)::timestamp AT TIME ZONE public.clinic_timezone() END;
BEGIN
  IF p_date_field IS NULL OR p_date_field NOT IN ('created_at', 'next_follow_up_at') THEN
    RAISE EXCEPTION 'Filter by created_at or next_follow_up_at.' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL AND p_to IS NULL THEN
    RAISE EXCEPTION 'Choose a start date, an end date or both.' USING ERRCODE = '22023';
  END IF;
  IF p_from > p_to THEN
    RAISE EXCEPTION 'The start date must not be after the end date.' USING ERRCODE = '22023';
  END IF;

  IF p_date_field = 'created_at' THEN
    RETURN QUERY
      SELECT l.* FROM public.leads AS l
      WHERE (v_from IS NULL OR l.created_at >= v_from) AND (v_to IS NULL OR l.created_at < v_to)
      ORDER BY l.created_at DESC, l.id;
  ELSE
    RETURN QUERY
      SELECT l.* FROM public.leads AS l
      WHERE l.next_follow_up_at IS NOT NULL
        AND (v_from IS NULL OR l.next_follow_up_at >= v_from) AND (v_to IS NULL OR l.next_follow_up_at < v_to)
      ORDER BY l.next_follow_up_at, l.id;
  END IF;
END;
$$;
COMMENT ON FUNCTION public.list_leads_by_date(text, date, date) IS
  'Leads whose created_at or next_follow_up_at falls on clinic days p_from..p_to (Asia/Kolkata, both inclusive; '
  'either bound may be NULL). Runs with the caller''s RLS (20261216120000).';
REVOKE ALL ON FUNCTION public.list_leads_by_date(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_leads_by_date(text, date, date) TO authenticated, service_role;

/* =====================================================================
   7. Post-checks (any failure rolls back the whole migration)
   ===================================================================== */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                 WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_follow_up_fields' AND tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_enforce_workflow' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'POSTCHECK: the lead triggers are missing or disabled.';
  END IF;
  IF has_function_privilege('anon', 'public.list_leads_by_date(text,date,date)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.list_leads_by_date(text,date,date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.update_lead_with_history(uuid,text,jsonb,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.update_lead_with_history(uuid,text,jsonb,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.enforce_lead_follow_up_fields()', 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCHECK: function grants are not as expected.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc
             WHERE oid IN ('public.enforce_lead_workflow()'::regprocedure,
                           'public.update_lead_with_history(uuid,text,jsonb,jsonb)'::regprocedure)
               AND (prosecdef OR coalesce(proconfig, ARRAY[]::text[]) IS DISTINCT FROM ARRAY['search_path=public'])) THEN
    RAISE EXCEPTION 'POSTCHECK: lead functions must stay SECURITY INVOKER with search_path=public.';
  END IF;
END
$$;

COMMIT;
