-- Kappiness CRM: record weekly availability changes in the activity log, so staff are notified.
-- Owner: Sariga (psychologist dashboard). Review: Aavani (availability screens), Aswathy (activity_log).
--
-- WHY
--   A psychologist can add, edit or deactivate their own weekly working hours (psychologist_availability, RLS
--   scoped to their own rows). Reception plans bookings on those hours but is never told when they change.
--
-- WHAT THIS ADDS (nothing existing is changed)
--   psychologist_availability_log_change()  AFTER INSERT / UPDATE / DELETE trigger on public.psychologist_availability.
--     Writes one public.activity_log row (existing columns, 202611210004):
--       entity_type  'psychologist_availability'      entity_id  the availability row id
--       action       'Availability added' | 'Availability edited' | 'Availability deactivated' |
--                    'Availability reactivated' | 'Availability removed'
--       actor, actor_name   auth.uid(), current_actor_name()
--       details      { day_of_week, start_time, end_time, is_active, previous: {...} (edits),
--                      psychologist_name, changed_by: 'psychologist' | 'staff' }
--       psychologist_id     the availability row's psychologist (client_id NULL)
--     An UPDATE that changes none of day, start, end or active writes nothing.
--   The staff notification panel (app/lib/notifications.js) reads these rows; it shows the ones made by
--   psychologists. activity_log RLS is unchanged: staff read all rows, a psychologist reads rows with their own
--   psychologist_id. activity_log stays append-only.
--
-- PREREQUISITES
--   202611210004 (activity_log), 202611130001 (is_crm_staff, is_own_psychologist). Checked below.
--
-- AFTER APPLYING
--   1. As a psychologist, add a weekly period, change its end time, then deactivate it: three activity_log rows
--      (added / edited / deactivated) with changed_by 'psychologist'.
--   2. As staff, open the bell on any staff page: the three changes are listed under "Availability change".
--   3. UPDATE psychologist_availability SET is_active = is_active (no change): no new row.
--   Do NOT deploy with `supabase db push` (see supabase/migrations/README.md).
--
-- ROLLBACK (stops logging; rows already written stay, activity_log is append-only)
--   BEGIN;
--   DROP TRIGGER IF EXISTS psychologist_availability_log_change ON public.psychologist_availability;
--   DROP FUNCTION IF EXISTS public.psychologist_availability_log_change();
--   COMMIT;
--
-- Safe to re-run (CREATE OR REPLACE / DROP ... IF EXISTS).

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
BEGIN
  IF to_regclass('public.psychologist_availability') IS NULL OR to_regclass('public.activity_log') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611210004 (activity_log) first; psychologist_availability must exist.';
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

CREATE OR REPLACE FUNCTION public.psychologist_availability_log_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rec jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  old_rec jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  v_psychologist uuid := (rec ->> 'psychologist_id')::uuid;
  v_name text;
  v_action text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'Availability added';
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'Availability removed';
  ELSIF (old_rec ->> 'is_active')::boolean AND NOT (rec ->> 'is_active')::boolean THEN
    v_action := 'Availability deactivated';
  ELSIF NOT (old_rec ->> 'is_active')::boolean AND (rec ->> 'is_active')::boolean THEN
    v_action := 'Availability reactivated';
  ELSIF (old_rec ->> 'day_of_week') IS DISTINCT FROM (rec ->> 'day_of_week')
     OR (old_rec ->> 'start_time') IS DISTINCT FROM (rec ->> 'start_time')
     OR (old_rec ->> 'end_time') IS DISTINCT FROM (rec ->> 'end_time')
     OR (old_rec ->> 'psychologist_id') IS DISTINCT FROM (rec ->> 'psychologist_id') THEN
    v_action := 'Availability edited';
  ELSE
    RETURN NULL; -- nothing a person would call a change
  END IF;

  -- The name column of psychologists differs between environments; read it from the row as JSON.
  SELECT coalesce(to_jsonb(p) ->> 'name', to_jsonb(p) ->> 'full_name') INTO v_name
  FROM public.psychologists AS p WHERE p.id = v_psychologist;

  INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
  VALUES (
    'psychologist_availability',
    (rec ->> 'id')::uuid,
    v_action,
    auth.uid(),
    public.current_actor_name(),
    jsonb_strip_nulls(jsonb_build_object(
      'day_of_week', (rec ->> 'day_of_week')::integer,
      'start_time', rec ->> 'start_time',
      'end_time', rec ->> 'end_time',
      'is_active', (rec ->> 'is_active')::boolean,
      'previous', CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object(
                    'day_of_week', (old_rec ->> 'day_of_week')::integer,
                    'start_time', old_rec ->> 'start_time',
                    'end_time', old_rec ->> 'end_time',
                    'is_active', (old_rec ->> 'is_active')::boolean) END,
      'psychologist_name', v_name,
      'changed_by', CASE WHEN coalesce(public.is_crm_staff(), false) THEN 'staff' ELSE 'psychologist' END
    )),
    NULL,
    v_psychologist
  );
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS psychologist_availability_log_change ON public.psychologist_availability;
CREATE TRIGGER psychologist_availability_log_change
  AFTER INSERT OR UPDATE OR DELETE ON public.psychologist_availability
  FOR EACH ROW
  EXECUTE FUNCTION public.psychologist_availability_log_change();

/* =====================================================================
   2. Grants: trigger function only
   ===================================================================== */

REVOKE ALL ON FUNCTION public.psychologist_availability_log_change() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.psychologist_availability_log_change() IS
  'Writes an activity_log row when weekly availability is added, edited, deactivated, reactivated or removed (202612040002).';

/* =====================================================================
   3. Self-check
   ===================================================================== */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'psychologist_availability_log_change'
                 AND tgrelid = 'public.psychologist_availability'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Trigger psychologist_availability_log_change is missing.';
  END IF;
  IF has_function_privilege('authenticated', 'public.psychologist_availability_log_change()', 'EXECUTE') THEN
    RAISE EXCEPTION 'The trigger function must not be callable by authenticated.';
  END IF;
END
$$;

COMMIT;
