-- Kappiness CRM: keep follow_ups in step with their booked appointment, and mark follow-up sessions.
-- Owner: Sariga (follow-up workflow). Review: Aswathy (shared scheduling functions are NOT modified).
--
-- WHY
--   A follow-up that has been booked (follow_ups.appointment_id set by confirm_follow_up_slot) was never told what
--   happened to its appointment. cancel_appointment, reschedule_appointment and record_attendance update the
--   appointment, its session and its recommendation, but not follow_ups. So after a cancellation the follow-up
--   still read "Upcoming / Confirmed" and pointed at a dead appointment; after a reschedule it pointed at the old
--   (Rescheduled) appointment; after attendance it stayed open forever.
--   Separately, the strict definition agreed with Aswathy is: a follow-up session is a session with
--   session_type = 'Follow-up'. confirm_follow_up_slot already passes 'Follow-up' to book_appointment, but
--   book_appointment lets a caller pass another type with a recommendation, and nothing guaranteed the type for a
--   session linked to a follow-up afterwards.
--
-- WHAT THIS ADDS (triggers only; book_appointment, cancel_appointment, reschedule_appointment,
-- record_attendance, confirm_follow_up_slot and every other existing function are unchanged)
--   appointments_sync_follow_ups   AFTER UPDATE OF status / AFTER INSERT on public.appointments.
--     Completed   (attended)    linked open follow-up -> status 'Completed' (closed_at, closed_by set).
--     Cancelled                 linked open follow-up -> status 'Contact Needed', link and slot cleared
--                               (appointment_id, session_id, proposed_* = NULL, confirmation 'Not Requested',
--                               due today) so reception can contact the client and hold a new slot.
--     Missed                    same as Cancelled.
--     Rescheduled               nothing on the old row; when reschedule_appointment inserts the replacement
--                               (rescheduled_from_id set), the follow-up is pointed at it (appointment_id,
--                               psychologist, proposed times, due day; confirmation 'Awaiting Client' until the
--                               new appointment is confirmed).
--     Confirmed                 linked open follow-up -> confirmation_status 'Confirmed'.
--     Every change appends a line to follow_ups.notes and writes one activity_log row (entity_type 'follow_up').
--   sessions_force_follow_up_type  BEFORE INSERT on public.sessions: session_type := 'Follow-up' when the
--                                  appointment has a recommendation or is linked from follow_ups.
--   sessions_link_follow_ups       AFTER INSERT on public.sessions: sets follow_ups.session_id for the follow-up
--                                  linked to the session's appointment (the replacement session of a reschedule).
--   follow_ups_mark_session_type   AFTER UPDATE OF appointment_id on public.follow_ups: the linked session gets
--                                  session_type = 'Follow-up'.
--   Only status values from the follow_ups check constraint are used: Completed, Contact Needed (and the existing
--   value is kept otherwise). Checked below.
--
-- ACCESS
--   Trigger functions are SECURITY DEFINER (follow_ups has no write grants) and not callable through the API.
--   They run inside the existing permission-checked functions, so who may cancel / reschedule / record
--   attendance is unchanged.
--
-- PREREQUISITES
--   202611040001, 202611210002, 202611210003, 202611210004 (activity_log). Checked below.
--
-- AFTER APPLYING (as staff, on a test client)
--   1. Create a follow-up, propose and confirm a slot. cancel_appointment(appt, 'test'):
--      follow-up status 'Contact Needed', appointment_id NULL, one activity_log row.
--   2. Propose + confirm again, then reschedule_appointment(appt, later): follow-up appointment_id = the new
--      appointment, session_id = its session, both sessions session_type 'Follow-up'.
--   3. record_attendance(new appt, true) after its start: follow-up 'Completed', closed_at set.
--   4. record_attendance(appt, false) on another booked follow-up: 'Contact Needed'.
--   Do NOT deploy with `supabase db push` (see supabase/migrations/README.md).
--
-- ROLLBACK (stops the syncing; follow-ups already changed by these triggers keep their values)
--   BEGIN;
--   DROP TRIGGER IF EXISTS appointments_sync_follow_ups ON public.appointments;
--   DROP TRIGGER IF EXISTS appointments_sync_follow_ups_insert ON public.appointments;
--   DROP TRIGGER IF EXISTS sessions_force_follow_up_type ON public.sessions;
--   DROP TRIGGER IF EXISTS sessions_link_follow_ups ON public.sessions;
--   DROP TRIGGER IF EXISTS follow_ups_mark_session_type ON public.follow_ups;
--   DROP FUNCTION IF EXISTS public.follow_ups_sync_from_appointment(), public.sessions_force_follow_up_type(),
--     public.sessions_link_follow_ups(), public.follow_ups_mark_session_type();
--   COMMIT;
--
-- Safe to re-run (CREATE OR REPLACE / DROP ... IF EXISTS).

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
DECLARE
  v_check text;
BEGIN
  IF to_regclass('public.follow_ups') IS NULL OR to_regclass('public.appointments') IS NULL
     OR to_regclass('public.sessions') IS NULL OR to_regclass('public.activity_log') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611040001, 202611210002 and 202611210004 first.';
  END IF;
  IF to_regprocedure('public.confirm_follow_up_slot(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611210003 first.';
  END IF;
  IF to_regprocedure('public.current_actor_name()') IS NULL OR to_regprocedure('public.clinic_timezone()') IS NULL THEN
    RAISE EXCEPTION 'Role helpers are missing. Apply 202611040001 first.';
  END IF;
  -- The status values this migration writes must exist in the follow_ups check constraint.
  SELECT string_agg(pg_get_constraintdef(c.oid), ' ') INTO v_check
  FROM pg_constraint AS c
  WHERE c.conrelid = 'public.follow_ups'::regclass AND c.contype = 'c';
  IF position('''Contact Needed''' IN coalesce(v_check, '')) = 0 OR position('''Completed''' IN coalesce(v_check, '')) = 0
     OR position('''Awaiting Client''' IN coalesce(v_check, '')) = 0 OR position('''Not Requested''' IN coalesce(v_check, '')) = 0 THEN
    RAISE EXCEPTION 'follow_ups check constraints do not list the expected status values; review before applying.';
  END IF;
END
$$;

/* =====================================================================
   1. Appointment status -> follow-up
   ===================================================================== */

CREATE OR REPLACE FUNCTION public.follow_ups_sync_from_appointment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  f public.follow_ups%ROWTYPE;
  saved public.follow_ups%ROWTYPE;
  v_actor text := public.current_actor_name();
  v_today date := (now() AT TIME ZONE public.clinic_timezone())::date;
  v_when text := to_char(NEW.starts_at AT TIME ZONE public.clinic_timezone(), 'DD Mon YYYY HH24:MI');
  v_reason text := nullif(btrim(current_setting('kappiness.status_reason', true)), '');
  v_line text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- reschedule_appointment inserted the replacement: point the open follow-up at it.
    FOR f IN
      SELECT * FROM public.follow_ups
      WHERE appointment_id = NEW.rescheduled_from_id AND status NOT IN ('Completed', 'No Follow-up Required')
      FOR UPDATE
    LOOP
      v_line := format('Appointment rescheduled to %s.', v_when);
      UPDATE public.follow_ups
        SET appointment_id = NEW.id,
            session_id = NULL,                       -- set by sessions_link_follow_ups when the session is inserted
            psychologist_id = NEW.psychologist_id,
            proposed_starts_at = NEW.starts_at,
            proposed_ends_at = NEW.ends_at,
            proposed_blocked_until = NEW.blocked_until,
            proposed_service_id = coalesce(NEW.service_id, proposed_service_id),
            due_on = (NEW.starts_at AT TIME ZONE public.clinic_timezone())::date,
            confirmation_status = CASE WHEN NEW.status = 'Confirmed' THEN 'Confirmed' ELSE 'Awaiting Client' END,
            notes = left(concat_ws(E'\n', notes, v_line), 2000),
            updated_by = auth.uid(), updated_by_name = v_actor, updated_at = now()
        WHERE id = f.id
        RETURNING * INTO saved;
      INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
      VALUES ('follow_up', saved.id, 'Follow-up moved with its appointment', auth.uid(), v_actor,
              jsonb_build_object('from_appointment_id', NEW.rescheduled_from_id, 'to_appointment_id', NEW.id,
                                 'starts_at', NEW.starts_at),
              saved.client_id, saved.psychologist_id);
    END LOOP;
    RETURN NEW;
  END IF;

  -- UPDATE of status. 'Rescheduled' is handled when the replacement row is inserted (above).
  IF NEW.status NOT IN ('Completed', 'Cancelled', 'Missed', 'Confirmed') THEN
    RETURN NEW;
  END IF;

  FOR f IN
    SELECT * FROM public.follow_ups
    WHERE appointment_id = NEW.id AND status NOT IN ('Completed', 'No Follow-up Required')
    FOR UPDATE
  LOOP
    IF NEW.status = 'Confirmed' THEN
      IF f.confirmation_status = 'Confirmed' THEN
        CONTINUE;
      END IF;
      UPDATE public.follow_ups
        SET confirmation_status = 'Confirmed',
            updated_by = auth.uid(), updated_by_name = v_actor, updated_at = now()
        WHERE id = f.id
        RETURNING * INTO saved;
    ELSIF NEW.status = 'Completed' THEN
      v_line := format('Session attended on %s.', v_when);
      UPDATE public.follow_ups
        SET status = 'Completed',
            closed_at = now(), closed_by = auth.uid(), closed_by_name = v_actor,
            notes = left(concat_ws(E'\n', notes, v_line), 2000),
            updated_by = auth.uid(), updated_by_name = v_actor, updated_at = now()
        WHERE id = f.id
        RETURNING * INTO saved;
    ELSE
      -- Cancelled or Missed: the time is gone. Reception contacts the client and holds a new slot.
      v_line := format('Appointment on %s %s%s. Contact the client to arrange a new time.',
                       v_when, CASE WHEN NEW.status = 'Missed' THEN 'was missed' ELSE 'was cancelled' END,
                       CASE WHEN v_reason IS NULL THEN '' ELSE ' (' || v_reason || ')' END);
      UPDATE public.follow_ups
        SET status = 'Contact Needed',
            appointment_id = NULL, session_id = NULL,
            proposed_starts_at = NULL, proposed_ends_at = NULL, proposed_blocked_until = NULL, proposed_service_id = NULL,
            confirmation_status = 'Not Requested',
            due_on = v_today,
            notes = left(concat_ws(E'\n', notes, v_line), 2000),
            updated_by = auth.uid(), updated_by_name = v_actor, updated_at = now()
        WHERE id = f.id
        RETURNING * INTO saved;
    END IF;

    INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
    VALUES ('follow_up', saved.id, format('Follow-up updated: appointment %s', lower(NEW.status)), auth.uid(), v_actor,
            jsonb_strip_nulls(jsonb_build_object('appointment_id', NEW.id, 'appointment_status', NEW.status,
                                                 'previous_status', f.status, 'status', saved.status,
                                                 'reason', v_reason)),
            saved.client_id, saved.psychologist_id);
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_sync_follow_ups ON public.appointments;
CREATE TRIGGER appointments_sync_follow_ups
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.follow_ups_sync_from_appointment();

DROP TRIGGER IF EXISTS appointments_sync_follow_ups_insert ON public.appointments;
CREATE TRIGGER appointments_sync_follow_ups_insert
  AFTER INSERT ON public.appointments
  FOR EACH ROW
  WHEN (NEW.rescheduled_from_id IS NOT NULL)
  EXECUTE FUNCTION public.follow_ups_sync_from_appointment();

/* =====================================================================
   2. Follow-up sessions always have session_type = 'Follow-up'
   ===================================================================== */

-- A session of a follow-up booking (appointment with a recommendation, or linked from follow_ups, which covers
-- the replacement of a rescheduled follow-up) is a follow-up session, whatever type the caller passed.
CREATE OR REPLACE FUNCTION public.sessions_force_follow_up_type()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.session_type IS DISTINCT FROM 'Follow-up' AND (
       EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.id = NEW.appointment_id AND a.recommendation_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.follow_ups AS f WHERE f.appointment_id = NEW.appointment_id)
     ) THEN
    NEW.session_type := 'Follow-up';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sessions_force_follow_up_type ON public.sessions;
CREATE TRIGGER sessions_force_follow_up_type
  BEFORE INSERT ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.sessions_force_follow_up_type();

-- The replacement session of a rescheduled follow-up: link it.
CREATE OR REPLACE FUNCTION public.sessions_link_follow_ups()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.follow_ups
    SET session_id = NEW.id, updated_at = now()
    WHERE appointment_id = NEW.appointment_id
      AND session_id IS DISTINCT FROM NEW.id
      AND status NOT IN ('Completed', 'No Follow-up Required');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sessions_link_follow_ups ON public.sessions;
CREATE TRIGGER sessions_link_follow_ups
  AFTER INSERT ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.sessions_link_follow_ups();

-- When a follow-up is linked to an appointment (confirm_follow_up_slot, or the reschedule sync above),
-- that appointment's session is a follow-up session.
CREATE OR REPLACE FUNCTION public.follow_ups_mark_session_type()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.sessions
    SET session_type = 'Follow-up'
    WHERE appointment_id = NEW.appointment_id AND session_type IS DISTINCT FROM 'Follow-up';
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS follow_ups_mark_session_type ON public.follow_ups;
CREATE TRIGGER follow_ups_mark_session_type
  AFTER UPDATE OF appointment_id ON public.follow_ups
  FOR EACH ROW
  WHEN (NEW.appointment_id IS NOT NULL AND NEW.appointment_id IS DISTINCT FROM OLD.appointment_id)
  EXECUTE FUNCTION public.follow_ups_mark_session_type();

/* =====================================================================
   3. Grants: trigger functions only, never through the API
   ===================================================================== */

REVOKE ALL ON FUNCTION
  public.follow_ups_sync_from_appointment(),
  public.sessions_force_follow_up_type(),
  public.sessions_link_follow_ups(),
  public.follow_ups_mark_session_type()
FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.follow_ups_sync_from_appointment() IS
  'Keeps follow_ups in step with the linked appointment: attended -> Completed, cancelled/missed -> Contact Needed, rescheduled -> replacement appointment, confirmed -> Confirmed (202612040001).';
COMMENT ON FUNCTION public.sessions_force_follow_up_type() IS
  'A session of a follow-up booking always has session_type = Follow-up (202612040001).';

/* =====================================================================
   4. Self-check
   ===================================================================== */
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['appointments_sync_follow_ups', 'appointments_sync_follow_ups_insert',
                           'sessions_force_follow_up_type', 'sessions_link_follow_ups', 'follow_ups_mark_session_type'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = t AND NOT tgisinternal) THEN
      RAISE EXCEPTION 'Trigger % is missing.', t;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.follow_ups_sync_from_appointment()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Trigger functions must not be callable by authenticated.';
  END IF;
END
$$;

COMMIT;
