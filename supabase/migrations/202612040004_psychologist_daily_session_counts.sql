-- Kappiness CRM: sessions handled per psychologist per day, split into new and follow-up sessions.
-- Owner: Sariga (psychologist dashboard). Review: Aavani (dashboard views), Aswathy (session definitions).
--
-- WHY
--   The clinic wants, for a chosen day, how many sessions each psychologist handled and how many of those were
--   new sessions versus follow-up sessions. The screens can count this in the browser, but one shared definition in
--   the database keeps the psychologist dashboard and the staff view identical.
--
-- DEFINITIONS (agreed with Aswathy)
--   handled session    a row in public.sessions with status = 'Completed' (the client attended; set only by
--                      record_attendance). Scheduled, Missed and Cancelled sessions are not counted.
--   follow-up session  session_type = 'Follow-up'.
--   new session        any other session_type: Initial, Regular, Assessment.
--   day                the clinic-local day of sessions.starts_at (public.clinic_timezone(), Asia/Kolkata).
--
-- WHAT THIS ADDS (read-only; no table, column, policy or function changes)
--   public.psychologist_daily_session_counts  view, security_invoker = true, so the caller's RLS on sessions
--   applies: staff see every psychologist, a psychologist sees only their own rows.
--     psychologist_id, session_date, total_sessions, new_sessions, follow_up_sessions
--   One row per psychologist per day with at least one handled session (days with none have no row).
--   Until this is applied, the screens compute the same numbers from public.sessions in the browser
--   (app/lib/sessionsApi.js listDailySessionCounts falls back when the view is missing).
--
-- PREREQUISITES
--   202611040001 (sessions, clinic_timezone). Checked below.
--
-- AFTER APPLYING
--   1. As staff: SELECT * FROM psychologist_daily_session_counts WHERE session_date = current_date;
--      total_sessions = new_sessions + follow_up_sessions on every row.
--   2. As a psychologist: the same query returns only their own psychologist_id.
--   3. As anon: permission denied.
--   Do NOT deploy with `supabase db push` (see supabase/migrations/README.md).
--
-- ROLLBACK
--   BEGIN;
--   DROP VIEW IF EXISTS public.psychologist_daily_session_counts;
--   COMMIT;
--
-- Safe to re-run (CREATE OR REPLACE VIEW).

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
BEGIN
  IF to_regclass('public.sessions') IS NULL OR to_regprocedure('public.clinic_timezone()') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611040001 first.';
  END IF;
END
$$;

/* =====================================================================
   1. View
   ===================================================================== */

CREATE OR REPLACE VIEW public.psychologist_daily_session_counts
WITH (security_invoker = true) AS
SELECT
  s.psychologist_id,
  (s.starts_at AT TIME ZONE public.clinic_timezone())::date AS session_date,
  count(*)::integer AS total_sessions,
  count(*) FILTER (WHERE s.session_type IS DISTINCT FROM 'Follow-up')::integer AS new_sessions,
  count(*) FILTER (WHERE s.session_type = 'Follow-up')::integer AS follow_up_sessions
FROM public.sessions AS s
WHERE s.status = 'Completed'
GROUP BY s.psychologist_id, (s.starts_at AT TIME ZONE public.clinic_timezone())::date;

/* =====================================================================
   2. Grants
   ===================================================================== */

REVOKE ALL ON TABLE public.psychologist_daily_session_counts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.psychologist_daily_session_counts TO authenticated;

COMMENT ON VIEW public.psychologist_daily_session_counts IS
  'Completed sessions per psychologist per clinic day: total, new (Initial/Regular/Assessment) and follow-up (session_type = Follow-up). security_invoker (202612040004).';

/* =====================================================================
   3. Self-check
   ===================================================================== */
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class AS c
    WHERE c.oid = 'public.psychologist_daily_session_counts'::regclass
      AND 'security_invoker=true' = ANY (coalesce(c.reloptions, ARRAY[]::text[]))
  ) THEN
    RAISE EXCEPTION 'psychologist_daily_session_counts must be security_invoker.';
  END IF;
  IF has_table_privilege('anon', 'public.psychologist_daily_session_counts', 'SELECT') THEN
    RAISE EXCEPTION 'anon must not read psychologist_daily_session_counts.';
  END IF;
END
$$;

COMMIT;
