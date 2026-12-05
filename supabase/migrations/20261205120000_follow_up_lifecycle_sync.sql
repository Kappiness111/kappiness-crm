-- Kappiness CRM: follow-up lifecycle synchronisation (Milestone 1 of client follow-up tracking).
-- Owner: Aswathy (client follow-up tracking). Builds on Sariga's follow-up workflow (202611210002-05, 202611240001)
-- WITHOUT changing any of Sariga's functions, tables, constraints or views.
--
-- STATUS: NOT APPLIED ANYWHERE. Reviewable artifact. Tested only on a disposable in-memory PGlite database
-- (supabase/tests/follow_up_lifecycle_test.sql). Do NOT deploy with `supabase db push`
-- (see supabase/migrations/README.md). Deployment needs its own preflight / post-deploy reports and approval.
--
-- WHY
--   follow_ups.appointment_id / session_id are written once, by confirm_follow_up_slot, and never kept in step with
--   the appointment afterwards. When the booked follow-up appointment is attended, missed, cancelled or rescheduled,
--   the follow-up keeps pointing at the old appointment and keeps its old status. propose_follow_up_slot then refuses
--   to book again ("already booked or closed") after a miss or cancellation.
--
-- WHAT THIS CHANGES
--   1. Lifecycle sync for OPEN Type A follow-ups linked to an appointment (follow_ups.appointment_id), driven by the
--      existing appointment functions through triggers. The appointment functions themselves are NOT changed.
--        attended    linked session is session_type 'Follow-up' AND Completed (appointment Completed)
--                      -> follow-up Completed (closed_at / closed_by = whoever recorded attendance, note appended).
--                    A Completed session of another type does NOT satisfy it: the follow-up is left as it is and
--                    an activity_log 'needs review' row is written once.
--        missed      -> requirement reopened for scheduling: appointment_id / session_id cleared, proposed slot
--                      cleared, confirmation_status 'Not Requested'. Status stays open. NO Type B is created.
--        cancelled   -> reopened exactly as missed.
--        rescheduled -> moved to the replacement appointment and its session (time, due day and psychologist follow
--                      the replacement; chains A -> B -> C are followed).
--        booked      (Scheduled / Confirmed) is never treated as done.
--      Historical appointments and sessions are never changed: the missed / cancelled / replaced appointment and its
--      session stay as they were, and every sync step is written to the append-only public.activity_log
--      (entity_type 'follow_up') with the previous appointment and session ids.
--      Closed follow-ups (Completed / No Follow-up Required) and Type B contact tasks are never touched.
--   2. Recommendation effective state: public.follow_up_recommendations_with_state (security_invoker view). The
--      recommendation rows are NOT modified: Scheduled + attended Follow-up session = effectively Completed;
--      Scheduled + Missed = effectively Open (needs scheduling). Also reports open recommendations per session.
--   3. create_recommendation: an exact repeat (same session, same text ignoring case/outer spaces, same date, time
--      and priority) while the first is still Open returns the existing row instead of inserting a duplicate
--      (double-click / retry safety). Different recommendations for one session are still allowed: NO unique
--      constraint (existing duplicates are only reported, by the view and by diagnostics D2).
--   4. Follow-up session counts: public.client_follow_up_session_counts (security_invoker view), strictly
--      sessions.session_type = 'Follow-up'. Never inferred from session order; nothing is reclassified.
--   5. Session type audit: changes of sessions.session_type are written to activity_log (entity_type 'session').
--      update_session and booking behave exactly as before (the trigger only records real changes).
--
-- WHAT IS NOT CHANGED
--   book_appointment, confirm_appointment, cancel_appointment, reschedule_appointment, record_attendance,
--   update_session, every follow_ups function (create / propose / confirm / release / update / close /
--   set_follow_up_communication_status), the reminder tables and functions, all RLS policies and grants of
--   existing objects. No reminder is sent, retried, cancelled or marked delivered by this migration.
--   No unique index on follow_ups.appointment_id or on recommendations (needs Sariga's review and a data check).
--
-- PERMISSIONS
--   No new caller-facing function. The sync runs inside whichever existing, permission-checked function changed the
--   appointment (staff, or the appointment's own psychologist, exactly as today). The internal functions are not
--   executable by anon or authenticated. The views are security_invoker: the caller's RLS applies.
--
-- PREREQUISITES (checked below; the migration refuses to run otherwise)
--   202611040001, 202611130002, 202611210002-05, 202611240001 applied, and the appointment / follow-up functions
--   whose statement order the sync relies on are byte-identical to the repository (md5 of the body).
--
-- ROLLBACK (removes the sync; follow-ups already synced keep their values; activity_log rows stay)
--   BEGIN;
--   DROP TRIGGER IF EXISTS appointments_sync_follow_ups ON public.appointments;
--   DROP TRIGGER IF EXISTS appointments_sync_follow_ups_replacement ON public.appointments;
--   DROP TRIGGER IF EXISTS sessions_sync_follow_ups_insert ON public.sessions;
--   DROP TRIGGER IF EXISTS sessions_sync_follow_ups_status ON public.sessions;
--   DROP TRIGGER IF EXISTS sessions_audit_session_type ON public.sessions;
--   DROP VIEW IF EXISTS public.follow_up_recommendations_with_state, public.client_follow_up_session_counts;
--   DROP FUNCTION IF EXISTS public.follow_ups_lifecycle_trigger(), public.sessions_audit_session_type(),
--     public._sync_follow_ups_for_appointment(uuid), public._log_follow_up_sync(public.follow_ups, text, jsonb);
--   -- then restore create_recommendation from 202611040001 (section 11) unchanged.
--   COMMIT;
--
-- Safe to re-run (CREATE OR REPLACE / DROP ... IF EXISTS).

BEGIN;

/* =====================================================================
   0. Prerequisites and fingerprints
   ===================================================================== */
DO $$
DECLARE
  r record;
  v_body text;
BEGIN
  IF to_regclass('public.follow_ups') IS NULL OR to_regclass('public.appointments') IS NULL
     OR to_regclass('public.sessions') IS NULL OR to_regclass('public.follow_up_recommendations') IS NULL
     OR to_regclass('public.activity_log') IS NULL OR to_regclass('public.session_follow_up_decisions') IS NULL
     OR to_regclass('public.appointment_reminders') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611040001, 202611130002, 202611210002-05 and 202611240001 first.';
  END IF;
  IF to_regclass('public.appointments_one_replacement') IS NULL THEN
    RAISE EXCEPTION 'Unique index appointments_one_replacement is missing: reschedule chains cannot be followed safely.';
  END IF;

  -- The sync relies on the statement order inside these functions (for example: record_attendance updates the
  -- appointment, then the session; reschedule_appointment marks the original Rescheduled, inserts the replacement,
  -- then the replacement session). A changed body must be reviewed before this migration is applied.
  FOR r IN SELECT * FROM (VALUES
    ('public.book_appointment(uuid,uuid,uuid,timestamptz,text,uuid,text)', '0c25ffb3cfa622fdeb53041a496b7ade'),
    ('public.cancel_appointment(uuid,text)',                               'ac4778a4b105e7e242dc6db37bbdfd37'),
    ('public.reschedule_appointment(uuid,timestamptz,uuid,text)',          'b2dfe8c23125444174baece37fdc9bb1'),
    ('public.record_attendance(uuid,boolean,text)',                        'b5acfeb14dad087caf5c38438d612a48'),
    ('public.confirm_appointment(uuid)',                                   '885bf2ed11541f4bc5b51bbdb48da11f'),
    ('public.update_session(uuid,text,text,text,timestamptz,timestamptz)', '53e2ee09014f5649bfdbcff1823d8e94'),
    ('public.confirm_follow_up_slot(uuid)',                                '4fd37a52584daf63cf721a5e3ca12790'),
    ('public.propose_follow_up_slot(uuid,timestamptz,uuid,uuid,text)',     'fb182d80349d53e70f370a7cb10be441'),
    ('public.release_follow_up_slot(uuid,boolean,text)',                   'bb8f7737a297f6453d2dfa3856b8e407'),
    ('public.close_follow_up(uuid,text,text)',                             'd7943afee87a8f9e9df83fd9513624ef'),
    ('public.create_follow_up(uuid,text,uuid,date,uuid,text)',             '87b0ff704035b98cd5de41ebefbaba7b'),
    ('public.set_follow_up_communication_status(uuid,text,text)',          'eb48ccf5d1fe27db905a40e1cdb61257')
  ) AS v(sig, md5) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN
      RAISE EXCEPTION 'Missing function %.', r.sig;
    END IF;
    SELECT replace(p.prosrc, E'\r', '') INTO v_body FROM pg_proc AS p WHERE p.oid = to_regprocedure(r.sig);
    IF md5(v_body) <> r.md5 THEN
      RAISE EXCEPTION '% differs from the repository version (md5 %). Review before applying.', r.sig, md5(v_body);
    END IF;
  END LOOP;

  -- create_recommendation is replaced below: refuse unless it is the 202611040001 version, or this migration's own
  -- version (re-run).
  SELECT replace(p.prosrc, E'\r', '') INTO v_body FROM pg_proc AS p
  WHERE p.oid = to_regprocedure('public.create_recommendation(uuid,text,date,time,text)');
  IF v_body IS NULL THEN
    RAISE EXCEPTION 'Missing function public.create_recommendation(uuid,text,date,time,text).';
  END IF;
  IF md5(v_body) <> '46ea84994b1d526255b09833d993152e'
     AND position('kappiness.recommendation_session:' IN v_body) = 0 THEN
    RAISE EXCEPTION 'create_recommendation differs from the 202611040001 version (md5 %). Review before applying.', md5(v_body);
  END IF;
END
$$;

/* =====================================================================
   1. Follow-up lifecycle sync
   ===================================================================== */

-- Internal: one append-only activity_log row per sync step. Never raises on its own (the row must exist, so a
-- failure here is a real error and aborts the appointment change, which is what we want: no silent drift).
CREATE OR REPLACE FUNCTION public._log_follow_up_sync(p_follow_up public.follow_ups, p_action text, p_details jsonb)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
  VALUES ('follow_up', p_follow_up.id, p_action, auth.uid(), public.current_actor_name(),
          coalesce(p_details, '{}'::jsonb) || jsonb_build_object('source', 'follow_up_lifecycle_sync'),
          p_follow_up.client_id, p_follow_up.psychologist_id);
$$;

-- Internal: bring every OPEN Type A follow-up linked to p_appointment_id in step with that appointment.
-- Idempotent: calling it again with nothing changed changes nothing and logs nothing. Returns the number of
-- follow-ups changed. Called only by the triggers below.
CREATE OR REPLACE FUNCTION public._sync_follow_ups_for_appointment(p_appointment_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  appt public.appointments%ROWTYPE;
  nxt public.appointments%ROWTYPE;
  ses public.sessions%ROWTYPE;
  f public.follow_ups%ROWTYPE;
  v_current uuid := p_appointment_id;
  v_changed integer := 0;
  v_hops integer := 0;
  v_next_session uuid;
BEGIN
  WHILE v_current IS NOT NULL AND v_hops < 50 LOOP
    v_hops := v_hops + 1;
    SELECT * INTO appt FROM public.appointments WHERE id = v_current;
    IF NOT FOUND THEN
      RETURN v_changed;
    END IF;
    v_current := NULL;

    FOR f IN
      SELECT * FROM public.follow_ups
      WHERE appointment_id = appt.id AND follow_up_type = 'Type A'
        AND status NOT IN ('Completed', 'No Follow-up Required')
      ORDER BY created_at, id
      FOR UPDATE
    LOOP
      IF appt.status = 'Rescheduled' THEN
        -- The replacement is inserted after the original is marked Rescheduled; until it exists, wait.
        SELECT * INTO nxt FROM public.appointments WHERE rescheduled_from_id = appt.id;
        IF NOT FOUND THEN
          CONTINUE;
        END IF;
        SELECT s.id INTO v_next_session FROM public.sessions AS s WHERE s.appointment_id = nxt.id;
        UPDATE public.follow_ups
          SET appointment_id = nxt.id,
              session_id = v_next_session,
              psychologist_id = nxt.psychologist_id,
              proposed_starts_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_starts_at ELSE nxt.starts_at END,
              proposed_ends_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_ends_at ELSE nxt.ends_at END,
              proposed_blocked_until = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_blocked_until ELSE nxt.blocked_until END,
              due_on = (nxt.starts_at AT TIME ZONE public.clinic_timezone())::date,
              updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
          WHERE id = f.id
          RETURNING * INTO f;
        PERFORM public._log_follow_up_sync(f, 'Follow-up moved to rescheduled appointment',
          jsonb_build_object('previous_appointment_id', appt.id, 'previous_session_id',
                             (SELECT s.id FROM public.sessions AS s WHERE s.appointment_id = appt.id),
                             'appointment_id', nxt.id, 'session_id', v_next_session));
        v_changed := v_changed + 1;
        v_current := nxt.id; -- follow the chain (the replacement may itself have changed in this transaction)

      ELSIF appt.status IN ('Cancelled', 'Missed') THEN
        UPDATE public.follow_ups
          SET appointment_id = NULL,
              session_id = NULL,
              proposed_starts_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_starts_at END,
              proposed_ends_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_ends_at END,
              proposed_blocked_until = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_blocked_until END,
              proposed_service_id = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_service_id END,
              confirmation_status = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN confirmation_status ELSE 'Not Requested' END,
              updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
          WHERE id = f.id
          RETURNING * INTO f;
        PERFORM public._log_follow_up_sync(f,
          CASE appt.status WHEN 'Missed' THEN 'Follow-up reopened: appointment missed'
                           ELSE 'Follow-up reopened: appointment cancelled' END,
          jsonb_build_object('previous_appointment_id', appt.id, 'previous_session_id',
                             (SELECT s.id FROM public.sessions AS s WHERE s.appointment_id = appt.id),
                             'appointment_status', appt.status));
        v_changed := v_changed + 1;

      ELSIF appt.status = 'Completed' THEN
        SELECT * INTO ses FROM public.sessions WHERE appointment_id = appt.id;
        IF NOT FOUND OR ses.status <> 'Completed' THEN
          -- record_attendance updates the session right after the appointment; the session trigger finishes this.
          CONTINUE;
        END IF;
        IF ses.session_type = 'Follow-up' THEN
          UPDATE public.follow_ups
            SET status = 'Completed', session_id = ses.id,
                notes = left(concat_ws(E'\n', notes,
                  format('Closed automatically: the linked Follow-up session on %s was attended.',
                         to_char(ses.starts_at AT TIME ZONE public.clinic_timezone(), 'DD Mon YYYY'))), 2000),
                closed_at = now(), closed_by = auth.uid(), closed_by_name = public.current_actor_name(),
                updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
            WHERE id = f.id
            RETURNING * INTO f;
          PERFORM public._log_follow_up_sync(f, 'Follow-up completed: linked Follow-up session attended',
            jsonb_build_object('appointment_id', appt.id, 'session_id', ses.id));
          v_changed := v_changed + 1;
        ELSIF NOT EXISTS (
          SELECT 1 FROM public.activity_log AS l
          WHERE l.entity_type = 'follow_up' AND l.entity_id = f.id
            AND l.action = 'Follow-up needs review: attended session is not Follow-up'
            AND l.details ->> 'session_id' = ses.id::text
        ) THEN
          -- Agreed rule: only a completed linked session of type 'Follow-up' satisfies the requirement.
          PERFORM public._log_follow_up_sync(f, 'Follow-up needs review: attended session is not Follow-up',
            jsonb_build_object('appointment_id', appt.id, 'session_id', ses.id, 'session_type', ses.session_type));
        END IF;

      ELSIF appt.status IN ('Scheduled', 'Confirmed') THEN
        -- Fill the session link once the replacement session exists (reschedule inserts it last).
        SELECT s.id INTO v_next_session FROM public.sessions AS s WHERE s.appointment_id = appt.id;
        IF v_next_session IS NOT NULL AND f.session_id IS DISTINCT FROM v_next_session THEN
          UPDATE public.follow_ups
            SET session_id = v_next_session,
                updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
            WHERE id = f.id;
          v_changed := v_changed + 1;
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_changed;
END;
$$;

-- One trigger function for the four sync points.
CREATE OR REPLACE FUNCTION public.follow_ups_lifecycle_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'appointments' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM public._sync_follow_ups_for_appointment(NEW.rescheduled_from_id); -- replacement row of a reschedule
    ELSE
      PERFORM public._sync_follow_ups_for_appointment(NEW.id);                  -- status change
    END IF;
  ELSE
    PERFORM public._sync_follow_ups_for_appointment(NEW.appointment_id);        -- session inserted / status change
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS appointments_sync_follow_ups ON public.appointments;
CREATE TRIGGER appointments_sync_follow_ups
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('Rescheduled', 'Cancelled', 'Missed', 'Completed'))
  EXECUTE FUNCTION public.follow_ups_lifecycle_trigger();

DROP TRIGGER IF EXISTS appointments_sync_follow_ups_replacement ON public.appointments;
CREATE TRIGGER appointments_sync_follow_ups_replacement
  AFTER INSERT ON public.appointments
  FOR EACH ROW
  WHEN (NEW.rescheduled_from_id IS NOT NULL)
  EXECUTE FUNCTION public.follow_ups_lifecycle_trigger();

DROP TRIGGER IF EXISTS sessions_sync_follow_ups_insert ON public.sessions;
CREATE TRIGGER sessions_sync_follow_ups_insert
  AFTER INSERT ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.follow_ups_lifecycle_trigger();

DROP TRIGGER IF EXISTS sessions_sync_follow_ups_status ON public.sessions;
CREATE TRIGGER sessions_sync_follow_ups_status
  AFTER UPDATE OF status ON public.sessions
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.follow_ups_lifecycle_trigger();

/* =====================================================================
   2. Session type audit (records real changes only; update_session is unchanged)
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.sessions_audit_session_type()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
  VALUES ('session', NEW.id, 'Session type changed', auth.uid(), public.current_actor_name(),
          jsonb_build_object('from', OLD.session_type, 'to', NEW.session_type, 'session_status', NEW.status,
                             'appointment_id', NEW.appointment_id),
          NEW.client_id, NEW.psychologist_id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS sessions_audit_session_type ON public.sessions;
CREATE TRIGGER sessions_audit_session_type
  AFTER UPDATE OF session_type ON public.sessions
  FOR EACH ROW
  WHEN (OLD.session_type IS DISTINCT FROM NEW.session_type)
  EXECUTE FUNCTION public.sessions_audit_session_type();

/* =====================================================================
   3. create_recommendation: exact repeat while Open returns the existing row (no duplicate)
   Identical to 202611040001 except the advisory lock and the repeat check before the INSERT.
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.create_recommendation(
  p_session_id uuid,
  p_recommendation text,
  p_recommended_date date,
  p_recommended_time time DEFAULT NULL,
  p_priority text DEFAULT 'Normal'
)
RETURNS public.follow_up_recommendations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ses public.sessions%ROWTYPE;
  saved public.follow_up_recommendations%ROWTYPE;
BEGIN
  SELECT * INTO ses FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This session no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  IF ses.psychologist_id IS DISTINCT FROM public.current_psychologist_id() THEN
    RAISE EXCEPTION 'Only the session''s psychologist can recommend a follow-up.' USING ERRCODE = '42501';
  END IF;
  IF ses.status <> 'Completed' THEN
    RAISE EXCEPTION 'Recommend a follow-up after the session has been completed.' USING ERRCODE = 'P0001';
  END IF;
  IF p_recommended_date IS NULL OR p_recommended_date < (now() AT TIME ZONE public.clinic_timezone())::date THEN
    RAISE EXCEPTION 'Choose a follow-up date from today onwards.' USING ERRCODE = '22023';
  END IF;

  -- Serialise recommendations of one session (a double-click or a retry arrives as two concurrent calls), without
  -- locking the session row itself. Then an exact repeat of a still-Open recommendation returns that row.
  PERFORM pg_advisory_xact_lock(hashtextextended('kappiness.recommendation_session:' || p_session_id::text, 0));
  SELECT * INTO saved FROM public.follow_up_recommendations AS r
  WHERE r.session_id = p_session_id
    AND r.status = 'Open'
    AND lower(btrim(r.recommendation)) = lower(btrim(p_recommendation))
    AND r.recommended_date = p_recommended_date
    AND r.recommended_time IS NOT DISTINCT FROM p_recommended_time
    AND r.priority = coalesce(p_priority, 'Normal')
  ORDER BY r.created_at, r.id
  LIMIT 1;
  IF FOUND THEN
    RETURN saved;
  END IF;

  INSERT INTO public.follow_up_recommendations (
    session_id, client_id, psychologist_id, recommendation, recommended_date, recommended_time, priority,
    created_by, created_by_name
  ) VALUES (
    p_session_id, ses.client_id, ses.psychologist_id, btrim(p_recommendation), p_recommended_date,
    p_recommended_time, coalesce(p_priority, 'Normal'), auth.uid(), public.current_actor_name()
  ) RETURNING * INTO saved;
  PERFORM public._log_client_activity(ses.client_id,
    format('Follow-up recommended for %s', to_char(p_recommended_date, 'DD Mon YYYY')));
  RETURN saved;
END;
$$;

/* =====================================================================
   4. Views (security_invoker: the caller's RLS applies to every table read)
   ===================================================================== */

-- Recommendation effective state, derived from the linked appointment and its session. Rows are never modified.
--   effective_status  Open | Scheduled | Completed | Dismissed | Review | Inconsistent
--     Open        status Open, or Scheduled whose linked appointment was Missed (needs scheduling again)
--     Scheduled   linked appointment Scheduled / Confirmed (booked is not done; see attendance_pending)
--     Completed   status Completed, or linked appointment Completed with a Completed 'Follow-up' session
--     Review      linked appointment Completed but its session is not a Completed 'Follow-up' session
--     Inconsistent Scheduled without an appointment, or on a Cancelled / Rescheduled appointment
CREATE OR REPLACE VIEW public.follow_up_recommendations_with_state
WITH (security_invoker = true) AS
SELECT
  r.id, r.session_id, r.client_id, r.psychologist_id, r.recommendation, r.recommended_date, r.recommended_time,
  r.priority, r.status, r.appointment_id, r.outcome, r.completed_at, r.completed_by_name, r.created_at, r.updated_at,
  a.status AS appointment_status,
  a.starts_at AS appointment_starts_at,
  s.id AS linked_session_id,
  s.session_type AS linked_session_type,
  s.status AS linked_session_status,
  e.effective_status,
  (e.effective_status = 'Open') AS needs_scheduling,
  (e.effective_status = 'Scheduled' AND a.starts_at <= now()) AS attendance_pending,
  (SELECT count(*) FROM public.follow_up_recommendations AS o
   WHERE o.session_id = r.session_id AND o.status IN ('Open', 'Scheduled'))::integer AS open_or_scheduled_on_session
FROM public.follow_up_recommendations AS r
LEFT JOIN public.appointments AS a ON a.id = r.appointment_id
LEFT JOIN public.sessions AS s ON s.appointment_id = r.appointment_id
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN r.status IN ('Open', 'Completed', 'Dismissed') THEN r.status
    WHEN a.id IS NULL THEN 'Inconsistent'
    WHEN a.status IN ('Scheduled', 'Confirmed') THEN 'Scheduled'
    WHEN a.status = 'Missed' THEN 'Open'
    WHEN a.status = 'Completed' AND s.status = 'Completed' AND s.session_type = 'Follow-up' THEN 'Completed'
    WHEN a.status = 'Completed' THEN 'Review'
    ELSE 'Inconsistent'
  END AS effective_status
) AS e;

-- Follow-up session counts per client: strictly session_type = 'Follow-up'. A rescheduled original is not counted
-- (its replacement is); a cancelled one is counted only when the appointment itself was cancelled.
CREATE OR REPLACE VIEW public.client_follow_up_session_counts
WITH (security_invoker = true) AS
SELECT
  s.client_id,
  count(*) FILTER (WHERE s.status = 'Completed')::integer AS completed,
  count(*) FILTER (WHERE s.status = 'Scheduled' AND a.status IN ('Scheduled', 'Confirmed') AND a.starts_at > now())::integer AS scheduled,
  count(*) FILTER (WHERE s.status = 'Scheduled' AND a.status IN ('Scheduled', 'Confirmed') AND a.starts_at <= now())::integer AS awaiting_attendance,
  count(*) FILTER (WHERE s.status = 'Missed')::integer AS missed,
  count(*) FILTER (WHERE s.status = 'Cancelled' AND a.status = 'Cancelled')::integer AS cancelled,
  max(s.starts_at) FILTER (WHERE s.status = 'Completed') AS last_completed_at,
  min(a.starts_at) FILTER (WHERE s.status = 'Scheduled' AND a.status IN ('Scheduled', 'Confirmed') AND a.starts_at > now()) AS next_scheduled_at
FROM public.sessions AS s
JOIN public.appointments AS a ON a.id = s.appointment_id
WHERE s.session_type = 'Follow-up'
GROUP BY s.client_id;

/* =====================================================================
   5. Grants
   ===================================================================== */
REVOKE ALL ON FUNCTION
  public._log_follow_up_sync(public.follow_ups, text, jsonb),
  public._sync_follow_ups_for_appointment(uuid),
  public.follow_ups_lifecycle_trigger(),
  public.sessions_audit_session_type()
FROM PUBLIC, anon, authenticated;

-- create_recommendation keeps its 202611040001 grants (CREATE OR REPLACE keeps privileges); restated for clarity.
REVOKE ALL ON FUNCTION public.create_recommendation(uuid, text, date, time, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_recommendation(uuid, text, date, time, text) TO authenticated;

REVOKE ALL ON TABLE public.follow_up_recommendations_with_state, public.client_follow_up_session_counts
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.follow_up_recommendations_with_state, public.client_follow_up_session_counts TO authenticated;

COMMENT ON FUNCTION public._sync_follow_ups_for_appointment(uuid) IS
  'Keeps open Type A follow_ups in step with their linked appointment (attended / missed / cancelled / rescheduled). Internal; called by triggers (20261205120000).';
COMMENT ON VIEW public.follow_up_recommendations_with_state IS
  'Recommendations with an effective state derived from the linked appointment and session; rows are never modified (20261205120000).';
COMMENT ON VIEW public.client_follow_up_session_counts IS
  'Per-client counts of sessions with session_type = Follow-up only: completed, scheduled, awaiting attendance, missed, cancelled (20261205120000).';

/* =====================================================================
   6. Self-check
   ===================================================================== */
DO $$
DECLARE
  v text;
BEGIN
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t
  WHERE NOT t.tgisinternal AND t.tgname IN ('appointments_sync_follow_ups', 'appointments_sync_follow_ups_replacement',
    'sessions_sync_follow_ups_insert', 'sessions_sync_follow_ups_status', 'sessions_audit_session_type');
  IF v IS DISTINCT FROM 'appointments_sync_follow_ups,appointments_sync_follow_ups_replacement,sessions_audit_session_type,sessions_sync_follow_ups_insert,sessions_sync_follow_ups_status' THEN
    RAISE EXCEPTION 'Self-check: triggers are %', v;
  END IF;
  IF has_function_privilege('authenticated', 'public._sync_follow_ups_for_appointment(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._sync_follow_ups_for_appointment(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._log_follow_up_sync(public.follow_ups, text, jsonb)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.follow_up_recommendations_with_state', 'SELECT')
     OR has_table_privilege('anon', 'public.client_follow_up_session_counts', 'SELECT')
     OR has_table_privilege('authenticated', 'public.client_follow_up_session_counts', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'Self-check: privileges too broad.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.follow_up_recommendations_with_state'::regclass
                 AND 'security_invoker=true' = ANY (reloptions))
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.client_follow_up_session_counts'::regclass
                    AND 'security_invoker=true' = ANY (reloptions)) THEN
    RAISE EXCEPTION 'Self-check: views must be security_invoker.';
  END IF;
END
$$;

COMMIT;
