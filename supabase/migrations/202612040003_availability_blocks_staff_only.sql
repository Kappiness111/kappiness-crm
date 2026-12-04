-- Kappiness CRM: blocking dates (leave, unavailable periods) is done by staff only.
-- Owner: Sariga (psychologist dashboard). Review: Aswathy (add_availability_block is shared and NOT modified),
-- Aavani (Availability & Leave screens).
--
-- WHY
--   Agreed: date blocking happens only on the staff side. Today a psychologist can still block and free their own
--   dates in the database:
--     add_availability_block(...)   checks _can_manage_psychologist(), which is true for the psychologist's own id;
--     DELETE on psychologist_availability_exceptions   policy availability_exceptions_delete allows
--                                   psychologist_id = current_psychologist_id().
--   (There is no INSERT/UPDATE grant on the table for authenticated, so the RPC and DELETE are the only paths.)
--   The psychologist screens no longer show these controls; this closes the database path as well.
--
-- WHAT THIS CHANGES
--   psychologist_availability_exceptions_staff_only()  NEW BEFORE INSERT / UPDATE / DELETE trigger function:
--       a signed-in caller who is not CRM staff (is_crm_staff()) is refused with 42501
--       "Only the clinic team can block or free dates." This also covers add_availability_block (SECURITY
--       DEFINER: auth.uid() is still the caller), without rewriting that shared function.
--       Calls without a signed-in user (auth.uid() IS NULL: service role, SQL editor) are not affected.
--   Policy availability_exceptions_delete  replaced: staff only (was staff or own psychologist).
--   Unchanged: SELECT (a psychologist still sees their own blocked dates, read-only), availability_block_conflicts
--   (read-only check), weekly availability (psychologist_availability), every staff screen.
--
-- PREREQUISITES
--   202611040001 (psychologist_availability_exceptions, add_availability_block), 202611130001 (membership-based
--   is_crm_staff). Checked below.
--
-- AFTER APPLYING
--   1. As a psychologist: select add_availability_block(own id, ...) -> 42501; DELETE an own blocked period ->
--      0 rows deleted; SELECT own blocked periods -> still returned.
--   2. As staff: mark leave and remove it on Availability & Leave, and on a psychologist's profile -> works.
--   Do NOT deploy with `supabase db push` (see supabase/migrations/README.md).
--
-- ROLLBACK (psychologists can block and free their own dates again)
--   BEGIN;
--   DROP TRIGGER IF EXISTS availability_exceptions_staff_only ON public.psychologist_availability_exceptions;
--   DROP FUNCTION IF EXISTS public.psychologist_availability_exceptions_staff_only();
--   DROP POLICY IF EXISTS availability_exceptions_delete ON public.psychologist_availability_exceptions;
--   CREATE POLICY availability_exceptions_delete ON public.psychologist_availability_exceptions FOR DELETE TO authenticated
--     USING (public.is_crm_staff() OR psychologist_id = public.current_psychologist_id());
--   COMMIT;
--
-- Safe to re-run (CREATE OR REPLACE / DROP ... IF EXISTS).

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
BEGIN
  IF to_regclass('public.psychologist_availability_exceptions') IS NULL
     OR to_regprocedure('public.add_availability_block(uuid, timestamptz, timestamptz, text)') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611040001 first.';
  END IF;
  IF position('crm_staff_members' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.is_crm_staff()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'is_crm_staff() is not membership-based. Apply 202611130001 first.';
  END IF;
END
$$;

/* =====================================================================
   1. Staff-only guard on blocked periods
   ===================================================================== */

CREATE OR REPLACE FUNCTION public.psychologist_availability_exceptions_staff_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT coalesce(public.is_crm_staff(), false) THEN
    RAISE EXCEPTION 'Only the clinic team can block or free dates.' USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS availability_exceptions_staff_only ON public.psychologist_availability_exceptions;
CREATE TRIGGER availability_exceptions_staff_only
  BEFORE INSERT OR UPDATE OR DELETE ON public.psychologist_availability_exceptions
  FOR EACH ROW
  EXECUTE FUNCTION public.psychologist_availability_exceptions_staff_only();

DROP POLICY IF EXISTS availability_exceptions_delete ON public.psychologist_availability_exceptions;
CREATE POLICY availability_exceptions_delete ON public.psychologist_availability_exceptions FOR DELETE TO authenticated
  USING (public.is_crm_staff());

/* =====================================================================
   2. Grants
   ===================================================================== */

REVOKE ALL ON FUNCTION public.psychologist_availability_exceptions_staff_only() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.psychologist_availability_exceptions_staff_only() IS
  'Blocked dates are created, changed and removed by CRM staff only (202612040003).';

/* =====================================================================
   3. Self-check
   ===================================================================== */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'availability_exceptions_staff_only'
                 AND tgrelid = 'public.psychologist_availability_exceptions'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Trigger availability_exceptions_staff_only is missing.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.psychologist_availability_exceptions'::regclass
             AND polname = 'availability_exceptions_delete'
             AND position('current_psychologist_id' IN pg_get_expr(polqual, polrelid)) > 0) THEN
    RAISE EXCEPTION 'availability_exceptions_delete still allows psychologists.';
  END IF;
END
$$;

COMMIT;
