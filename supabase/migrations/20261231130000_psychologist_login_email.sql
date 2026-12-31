-- 20261231130000_psychologist_login_email.sql
--
-- Staff link a psychologist's sign-in from the CRM by typing the email they sign in with.
--
--   * public.psychologists.login_email (text, nullable, unique ignoring case).
--   * public.set_psychologist_login(p_psychologist_id uuid, p_email text) -> jsonb
--       Staff only. Saves the email and links the profile to the confirmed auth user with that email
--       when one exists ({"linked": true}); otherwise the profile waits ({"linked": false}) and is linked
--       automatically at that person's first confirmed sign-in. An empty email removes the login.
--       Refuses a staff member's email and an email already used by another psychologist.
--   * public.link_psychologist_on_sign_up() trigger on auth.users (AFTER INSERT, AFTER UPDATE OF
--       email_confirmed_at, email): links a waiting profile once the email is confirmed. Never links a
--       staff login, never replaces an existing link, and never blocks the sign-up itself.
--   * Backfills login_email for profiles that are already linked.
--
-- Only confirmed emails are linked (Google sign-ins are confirmed by Google), so nobody can claim a
-- profile by signing up with an address they do not own.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS link_psychologist_on_sign_up ON auth.users;
--   DROP FUNCTION IF EXISTS public.link_psychologist_on_sign_up();
--   DROP FUNCTION IF EXISTS public.set_psychologist_login(uuid, text);
--   DROP INDEX IF EXISTS public.psychologists_login_email_key;
--   ALTER TABLE public.psychologists DROP COLUMN IF EXISTS login_email;

BEGIN;

ALTER TABLE public.psychologists ADD COLUMN IF NOT EXISTS login_email text;
CREATE UNIQUE INDEX IF NOT EXISTS psychologists_login_email_key
  ON public.psychologists (lower(login_email)) WHERE login_email IS NOT NULL;

UPDATE public.psychologists AS p
SET login_email = lower(u.email)
FROM auth.users AS u
WHERE u.id = p.auth_user_id AND p.login_email IS NULL AND u.email IS NOT NULL;

CREATE OR REPLACE FUNCTION public.set_psychologist_login(p_psychologist_id uuid, p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_current public.psychologists%ROWTYPE;
  v_user uuid;
BEGIN
  IF NOT coalesce(public.is_crm_staff(), false) THEN
    RAISE EXCEPTION 'Only staff can change a psychologist''s login.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_current FROM public.psychologists WHERE id = p_psychologist_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This psychologist could not be found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_email IS NULL THEN
    UPDATE public.psychologists SET login_email = NULL, auth_user_id = NULL WHERE id = p_psychologist_id;
    RETURN jsonb_build_object('linked', false, 'email', NULL);
  END IF;

  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Please enter a valid email address.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM public.psychologists
             WHERE lower(login_email) = v_email AND id <> p_psychologist_id) THEN
    RAISE EXCEPTION 'This email is already used by another psychologist.' USING ERRCODE = 'P0001';
  END IF;

  SELECT u.id INTO v_user
  FROM auth.users AS u
  WHERE lower(u.email) = v_email AND u.email_confirmed_at IS NOT NULL
  ORDER BY u.created_at
  LIMIT 1;

  IF v_user IS NOT NULL AND EXISTS (SELECT 1 FROM public.crm_staff_members WHERE user_id = v_user) THEN
    RAISE EXCEPTION 'This email belongs to a staff login. Use the psychologist''s own email.' USING ERRCODE = 'P0001';
  END IF;

  IF v_user IS NOT NULL AND EXISTS (SELECT 1 FROM public.psychologists
                                    WHERE auth_user_id = v_user AND id <> p_psychologist_id) THEN
    RAISE EXCEPTION 'This login is already linked to another psychologist.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.psychologists
  SET login_email = v_email, auth_user_id = v_user
  WHERE id = p_psychologist_id;

  RETURN jsonb_build_object('linked', v_user IS NOT NULL, 'email', v_email);
END;
$$;

REVOKE ALL ON FUNCTION public.set_psychologist_login(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_psychologist_login(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.link_psychologist_on_sign_up()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.email IS NULL OR NEW.email_confirmed_at IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_staff_members WHERE user_id = NEW.id)
     OR EXISTS (SELECT 1 FROM public.psychologists WHERE auth_user_id = NEW.id) THEN
    RETURN NULL;
  END IF;

  UPDATE public.psychologists
  SET auth_user_id = NEW.id
  WHERE lower(login_email) = lower(NEW.email) AND auth_user_id IS NULL;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Linking is a convenience: a problem here must never stop someone signing in.
  RAISE WARNING 'link_psychologist_on_sign_up: %', SQLERRM;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.link_psychologist_on_sign_up() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS link_psychologist_on_sign_up ON auth.users;
CREATE TRIGGER link_psychologist_on_sign_up
  AFTER INSERT OR UPDATE OF email_confirmed_at, email ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.link_psychologist_on_sign_up();

COMMIT;
