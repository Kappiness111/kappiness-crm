-- Kappiness CRM: a reason when the psychologist records "No further session needed".
-- Owner: Sariga (session workflow).
--
-- WHY
--   After a session the psychologist either plans the next session (with a date) or records that no further session
--   is needed. The clinic wants a reason for the second choice. public.session_follow_up_decisions
--   (202611240001) has no place for it: its check constraint requires purpose, date and details to be empty when no
--   follow-up is required, and record_session_follow_up_decision clears them.
--
-- WHAT THIS ADDS (record_session_follow_up_decision, get_session_follow_up_decision and the existing check
-- constraint are NOT changed)
--   session_follow_up_decisions.no_follow_up_reason  text, 3–500 characters, only when follow_up_required = false.
--   session_follow_up_decisions_clear_reason          BEFORE INSERT / UPDATE trigger: when the decision becomes
--                                                     "follow-up required", the reason is cleared (so the existing
--                                                     function can still switch a decision back).
--   record_session_no_further_session(p_session_id, p_reason)
--       SECURITY DEFINER. Calls the existing record_session_follow_up_decision(p_session_id, false), so every
--       existing check applies unchanged (signed in, the session's own psychologist, session Completed), then
--       stores the reason. Returns the decision row.
--   Read access: SELECT on the new column is granted like the existing scheduling columns (follow_up_required,
--   follow_up_date). RLS is unchanged: staff and the session's own psychologist. The reason is an
--   administrative note for planning (for example "Goals reached; client will contact the clinic if needed"),
--   not a clinical note; clinical details stay in follow_up_details / session_notes.
--
-- PREREQUISITES
--   202611240001 (session_follow_up_decisions, record_session_follow_up_decision). Checked below.
--
-- AFTER APPLYING
--   1. As the session's psychologist, on a Completed session:
--      select record_session_no_further_session(<session>, 'Goals reached'); -> row with follow_up_required false
--      and the reason.
--   2. A reason shorter than 3 characters -> 22023. Another psychologist -> 42501 (from the existing function).
--   3. record_session_follow_up_decision(<session>, true, 'Next session', <date>) -> reason cleared.
--   Do NOT deploy with `supabase db push` (see supabase/migrations/README.md).
--
-- ROLLBACK (drops the stored reasons)
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.record_session_no_further_session(uuid, text);
--   DROP TRIGGER IF EXISTS session_follow_up_decisions_clear_reason ON public.session_follow_up_decisions;
--   DROP FUNCTION IF EXISTS public.session_follow_up_decisions_clear_reason();
--   ALTER TABLE public.session_follow_up_decisions DROP CONSTRAINT IF EXISTS session_follow_up_decisions_reason_check;
--   ALTER TABLE public.session_follow_up_decisions DROP COLUMN IF EXISTS no_follow_up_reason;
--   COMMIT;
--
-- Safe to re-run (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS).

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
BEGIN
  IF to_regclass('public.session_follow_up_decisions') IS NULL
     OR to_regprocedure('public.record_session_follow_up_decision(uuid, boolean, text, date, text)') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611240001 first.';
  END IF;
END
$$;

/* =====================================================================
   1. Column, constraint and clearing trigger
   ===================================================================== */

ALTER TABLE public.session_follow_up_decisions
  ADD COLUMN IF NOT EXISTS no_follow_up_reason text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.session_follow_up_decisions'::regclass
                   AND conname = 'session_follow_up_decisions_reason_check') THEN
    ALTER TABLE public.session_follow_up_decisions
      ADD CONSTRAINT session_follow_up_decisions_reason_check CHECK (
        no_follow_up_reason IS NULL
        OR (NOT follow_up_required AND char_length(btrim(no_follow_up_reason)) BETWEEN 3 AND 500)
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.session_follow_up_decisions_clear_reason()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.follow_up_required THEN
    NEW.no_follow_up_reason := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS session_follow_up_decisions_clear_reason ON public.session_follow_up_decisions;
CREATE TRIGGER session_follow_up_decisions_clear_reason
  BEFORE INSERT OR UPDATE ON public.session_follow_up_decisions
  FOR EACH ROW
  EXECUTE FUNCTION public.session_follow_up_decisions_clear_reason();

/* =====================================================================
   2. Function
   ===================================================================== */

CREATE OR REPLACE FUNCTION public.record_session_no_further_session(p_session_id uuid, p_reason text)
RETURNS public.session_follow_up_decisions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason text := nullif(btrim(p_reason), '');
  saved public.session_follow_up_decisions%ROWTYPE;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Add a short reason (3–500 characters) for no further session.' USING ERRCODE = '22023';
  END IF;

  -- All permission and state checks of the existing function apply unchanged.
  PERFORM public.record_session_follow_up_decision(p_session_id, false);

  UPDATE public.session_follow_up_decisions
    SET no_follow_up_reason = v_reason
    WHERE session_id = p_session_id
    RETURNING * INTO saved;
  RETURN saved;
END;
$$;

/* =====================================================================
   3. Grants
   ===================================================================== */

GRANT SELECT (no_follow_up_reason) ON public.session_follow_up_decisions TO authenticated;

REVOKE ALL ON FUNCTION public.session_follow_up_decisions_clear_reason() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_session_no_further_session(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_session_no_further_session(uuid, text) TO authenticated;

COMMENT ON COLUMN public.session_follow_up_decisions.no_follow_up_reason IS
  'Reason given with "No further session needed"; only when follow_up_required = false (202612040006).';

COMMIT;
