-- Kappiness CRM: tell staff when a psychologist changes their own profile details.
-- Owner: Sariga (psychologist dashboard).
--
-- WHY
--   Reception relies on each psychologist's profile (name, contact details, whether they take bookings). When a
--   psychologist changes these themselves, staff should know, without the new values being repeated anywhere.
--
-- WHAT THIS ADDS (nothing existing is changed)
--   psychologist_profile_log_change()  AFTER UPDATE trigger on public.psychologists.
--     When the change is made by a signed-in user who is NOT CRM staff (the psychologist), writes one
--     public.activity_log row (existing columns, 202611210004):
--       entity_type  'psychologist_profile'        entity_id  the psychologist id
--       action       'Profile updated'
--       details      { sections: ["Name" | "Contact details" | "Booking status" | "Login" | "Other details"],
--                      psychologist_name, changed_by: 'psychologist' }
--       psychologist_id  the psychologist (client_id NULL)
--     Only the NAMES of the changed sections are stored: never old or new field values. Changes made by staff,
--     and updates that change nothing (or only created_at / updated_at), write nothing.
--   The staff notification panel (app/lib/notifications.js) lists these rows as "Profile change".
--   Column names of psychologists differ between environments (name / full_name, phone, email, is_active /
--   active), so the row is compared as JSON and unknown columns fall under "Other details".
--
-- PREREQUISITES
--   202611210004 (activity_log), 202611130001 (membership-based is_crm_staff). Checked below.
--
-- AFTER APPLYING
--   1. As a psychologist (if their access allows updating their own row), change the phone number: one
--      activity_log row with sections ["Contact details"] and no phone number in it.
--   2. As staff, change a psychologist's name: no row.
--   3. As staff, open the bell: the change from step 1 is listed under "Profile change".
--   Do NOT deploy with `supabase db push` (see supabase/migrations/README.md).
--
-- ROLLBACK (stops logging; rows already written stay, activity_log is append-only)
--   BEGIN;
--   DROP TRIGGER IF EXISTS psychologist_profile_log_change ON public.psychologists;
--   DROP FUNCTION IF EXISTS public.psychologist_profile_log_change();
--   COMMIT;
--
-- Safe to re-run (CREATE OR REPLACE / DROP ... IF EXISTS).

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
BEGIN
  IF to_regclass('public.psychologists') IS NULL OR to_regclass('public.activity_log') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611210004 (activity_log) first; psychologists must exist.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'activity_log'
        AND column_name IN ('entity_type', 'entity_id', 'action', 'actor', 'actor_name', 'details',
                            'client_id', 'psychologist_id', 'created_at')) <> 9 THEN
    RAISE EXCEPTION 'public.activity_log does not have the expected columns (202611210004).';
  END IF;
  IF to_regprocedure('public.is_crm_staff()') IS NULL OR to_regprocedure('public.current_actor_name()') IS NULL THEN
    RAISE EXCEPTION 'Role helpers are missing. Apply 202611040001 and 202611130001 first.';
  END IF;
END
$$;

/* =====================================================================
   1. Trigger
   ===================================================================== */

CREATE OR REPLACE FUNCTION public.psychologist_profile_log_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_rec jsonb := to_jsonb(NEW);
  old_rec jsonb := to_jsonb(OLD);
  v_key text;
  v_section text;
  v_sections text[] := ARRAY[]::text[];
BEGIN
  -- Only changes made by the psychologist themselves are reported (staff already know what they changed).
  IF auth.uid() IS NULL OR coalesce(public.is_crm_staff(), false) THEN
    RETURN NULL;
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(new_rec) LOOP
    CONTINUE WHEN v_key IN ('id', 'created_at', 'updated_at');
    CONTINUE WHEN (new_rec -> v_key) IS NOT DISTINCT FROM (old_rec -> v_key);
    v_section := CASE
      WHEN v_key IN ('name', 'full_name', 'display_name', 'title') THEN 'Name'
      WHEN v_key IN ('phone', 'email', 'contact_email', 'contact_phone', 'whatsapp') THEN 'Contact details'
      WHEN v_key IN ('is_active', 'active', 'status') THEN 'Booking status'
      WHEN v_key IN ('auth_user_id') THEN 'Login'
      ELSE 'Other details'
    END;
    IF NOT v_section = ANY (v_sections) THEN
      v_sections := v_sections || v_section;
    END IF;
  END LOOP;

  IF cardinality(v_sections) = 0 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
  VALUES (
    'psychologist_profile',
    NEW.id,
    'Profile updated',
    auth.uid(),
    public.current_actor_name(),
    jsonb_build_object(
      'sections', to_jsonb(v_sections),
      'psychologist_name', coalesce(new_rec ->> 'name', new_rec ->> 'full_name'),
      'changed_by', 'psychologist'
    ),
    NULL,
    NEW.id
  );
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS psychologist_profile_log_change ON public.psychologists;
CREATE TRIGGER psychologist_profile_log_change
  AFTER UPDATE ON public.psychologists
  FOR EACH ROW
  EXECUTE FUNCTION public.psychologist_profile_log_change();

/* =====================================================================
   2. Grants: trigger function only
   ===================================================================== */

REVOKE ALL ON FUNCTION public.psychologist_profile_log_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.psychologist_profile_log_change() IS
  'Writes an activity_log row (changed section names only, no values) when a psychologist updates their own profile (202612040005).';

/* =====================================================================
   3. Self-check
   ===================================================================== */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'psychologist_profile_log_change'
                 AND tgrelid = 'public.psychologists'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Trigger psychologist_profile_log_change is missing.';
  END IF;
  IF has_function_privilege('authenticated', 'public.psychologist_profile_log_change()', 'EXECUTE') THEN
    RAISE EXCEPTION 'The trigger function must not be callable by authenticated.';
  END IF;
END
$$;

COMMIT;
