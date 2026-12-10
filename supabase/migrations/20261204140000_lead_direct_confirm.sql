-- Kappiness CRM: a New Lead or Contacted lead may be Confirmed directly.
-- Owner: Aavani. Review: Aswathy (lead workflow).
--
-- WHY
--   Reception confirms a lead and books its first appointment in one step, from the lead drawer. Making them move a
--   New Lead or Contacted lead to Interested first, only to Confirm it a moment later, was an extra step the clinic
--   asked to remove.
--
-- WHAT THIS CHANGES
--   public.enforce_lead_workflow(): 'Confirmed' is added to the allowed next statuses of 'New Lead' and 'Contacted'.
--   Nothing else in the function changes: Confirmed still needs an active assigned psychologist, Confirmed / Not
--   Interested / Lost Lead stay final, and only CRM staff can change a status. convert_lead_to_appointment and
--   update_lead_with_history are unchanged (they rely on this trigger for the transition rule).
--
-- GUARD: refuses to run unless the function is exactly the version this was written against (md5 of its source, line endings ignored).

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.enforce_lead_workflow()') IS NULL
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.enforce_lead_workflow()'::regprocedure)
        <> '7c9f820ac5dd11e57e6b4a11b2785a6b' THEN
    RAISE EXCEPTION 'STOP: public.enforce_lead_workflow() is not the expected version. Nothing was changed.';
  END IF;
END
$$;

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
        ARRAY['Contacted', 'Interested', 'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
      WHEN 'Contacted' THEN
        ARRAY['Interested', 'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead']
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

COMMIT;
