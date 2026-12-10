-- Kappiness CRM: incentive targets per psychologist.
-- Owner: Aavani. Review: Aswathy (access), management (the rules themselves).
--
-- WHY
--   The clinic wants each psychologist's progress towards an incentive target: sessions required, sessions completed,
--   sessions remaining. Management has confirmed: only Completed sessions count, each psychologist has their own
--   target, a psychologist sees only their own progress and admins see everyone's. The period (week, month or quarter)
--   is not decided yet, so it is stored per target (default month) and can be changed without a migration.
--
-- WHAT THIS ADDS
--   public.incentive_targets   one row per psychologist: period, sessions_target, notes, who changed it and when.
--     RLS  read:   admins (is_crm_admin), and the psychologist the row belongs to (current_psychologist_id)
--          write:  admins only (insert, update, delete)
--     Trigger incentive_targets_touch keeps updated_by / updated_by_name / updated_at correct on every change.
--   Completed sessions are NOT stored here: the app counts Completed appointments in the period, so the numbers are
--   always the same as the appointment records.
--
-- WHAT THIS DOES NOT CHANGE
--   No existing table, column, policy or function changes. No rows are created: targets are set by an admin.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.incentive_targets') IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: public.incentive_targets already exists. Nothing was changed.';
  END IF;
  IF to_regprocedure('public.is_crm_admin()') IS NULL OR to_regprocedure('public.current_psychologist_id()') IS NULL
     OR to_regprocedure('public.current_actor_name()') IS NULL THEN
    RAISE EXCEPTION 'STOP: is_crm_admin / current_psychologist_id / current_actor_name missing. Nothing was changed.';
  END IF;
END
$$;

CREATE TABLE public.incentive_targets (
  psychologist_id uuid PRIMARY KEY REFERENCES public.psychologists(id) ON DELETE CASCADE,
  period text NOT NULL DEFAULT 'month' CHECK (period IN ('week', 'month', 'quarter')),
  sessions_target integer NOT NULL CHECK (sessions_target BETWEEN 1 AND 1000),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 300),
  updated_by uuid NOT NULL DEFAULT auth.uid(),
  updated_by_name text NOT NULL DEFAULT public.current_actor_name(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.incentive_targets IS
  'Incentive target per psychologist: sessions_target Completed sessions per period. Admin-managed. (20261204130000)';

CREATE OR REPLACE FUNCTION public._touch_incentive_target()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_by := auth.uid();
  NEW.updated_by_name := public.current_actor_name();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._touch_incentive_target() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER incentive_targets_touch
  BEFORE INSERT OR UPDATE ON public.incentive_targets
  FOR EACH ROW EXECUTE FUNCTION public._touch_incentive_target();

ALTER TABLE public.incentive_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.incentive_targets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.incentive_targets TO authenticated;

CREATE POLICY incentive_targets_read ON public.incentive_targets FOR SELECT TO authenticated
  USING (public.is_crm_admin() OR psychologist_id = public.current_psychologist_id());
CREATE POLICY incentive_targets_admin_insert ON public.incentive_targets FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_admin());
CREATE POLICY incentive_targets_admin_update ON public.incentive_targets FOR UPDATE TO authenticated
  USING (public.is_crm_admin()) WITH CHECK (public.is_crm_admin());
CREATE POLICY incentive_targets_admin_delete ON public.incentive_targets FOR DELETE TO authenticated
  USING (public.is_crm_admin());

COMMIT;
