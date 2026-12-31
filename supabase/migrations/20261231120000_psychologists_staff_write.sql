-- 20261231120000_psychologists_staff_write.sql
--
-- Lets active CRM staff add and edit psychologist profiles from the Psychologists page.
-- Before this, public.psychologists had SELECT policies only, so "Add psychologist", "Edit" and
-- "Deactivate" were refused by RLS (42501 / no row updated).
--
--   * INSERT: active staff (is_crm_staff()). A new profile is created without a login
--     (auth_user_id must be NULL); logins are linked by an administrator afterwards.
--   * UPDATE: active staff, any profile.
--
--   * auth_user_id becomes nullable, so a profile can exist before its login is linked. Every access
--     check compares auth_user_id with auth.uid(); NULL never matches, so an unlinked profile grants
--     no psychologist access.
--
-- No DELETE policy: profiles are deactivated, never deleted, from the CRM.
--
-- Applied to production 2026-12-31 (Supabase migrations psychologists_staff_write and
-- psychologists_auth_user_optional); tested as active staff: insert + update ok, rolled back.
--
-- Rollback (re-adding NOT NULL fails while any profile has no login):
--   ALTER TABLE public.psychologists ALTER COLUMN auth_user_id SET NOT NULL;
--   DROP POLICY IF EXISTS "Active CRM staff can add psychologists" ON public.psychologists;
--   DROP POLICY IF EXISTS "Active CRM staff can edit psychologists" ON public.psychologists;

BEGIN;

ALTER TABLE public.psychologists ALTER COLUMN auth_user_id DROP NOT NULL;

DROP POLICY IF EXISTS "Active CRM staff can add psychologists" ON public.psychologists;
CREATE POLICY "Active CRM staff can add psychologists" ON public.psychologists
  FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_staff() AND auth_user_id IS NULL);

DROP POLICY IF EXISTS "Active CRM staff can edit psychologists" ON public.psychologists;
CREATE POLICY "Active CRM staff can edit psychologists" ON public.psychologists
  FOR UPDATE TO authenticated
  USING (public.is_crm_staff())
  WITH CHECK (public.is_crm_staff());

COMMIT;
