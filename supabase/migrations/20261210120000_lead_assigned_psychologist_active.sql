-- Keep every non-null lead psychologist assignment limited to active psychologists.
-- Confirmed-lead workflow requirements remain enforced by enforce_lead_workflow().
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.leads') IS NULL OR to_regclass('public.psychologists') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'leads'
         AND column_name = 'assigned_psychologist_id'
     )
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'psychologists'
         AND column_name = 'is_active'
     ) THEN
    RAISE EXCEPTION 'Preflight failed: leads.assigned_psychologist_id and psychologists.is_active are required.';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.enforce_active_lead_psychologist()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.assigned_psychologist_id IS NOT NULL THEN
    PERFORM 1
    FROM public.psychologists AS p
    WHERE p.id = NEW.assigned_psychologist_id
      AND p.is_active IS TRUE
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'The assigned psychologist is not active. Choose an active psychologist.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_active_lead_psychologist() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS leads_assigned_psychologist_active ON public.leads;
CREATE TRIGGER leads_assigned_psychologist_active
BEFORE INSERT OR UPDATE OF assigned_psychologist_id
ON public.leads
FOR EACH ROW
EXECUTE FUNCTION public.enforce_active_lead_psychologist();

COMMIT;
