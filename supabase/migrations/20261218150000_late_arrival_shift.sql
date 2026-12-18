-- Kappiness CRM: Task 3, late arrival. When a client arrives late, move the same psychologist's later appointments
-- that day by the same number of minutes, all or nothing.
-- Owner: Aswathy. PROPOSED, NOT APPLIED: kept in supabase/proposed/ until reviewed (see its README).
--
-- WHAT IT ADDS
--   * public.session_checklists.late_shift_minutes / late_shift_applied_at (both NULL, or both set): the shift made
--     for this appointment's late arrival. Set once; it is what stops the same arrival moving appointments twice.
--   * public.apply_late_arrival_shift(p_appointment_id uuid) RETURNS jsonb, for staff and the appointment's own
--     psychologist (_can_manage_psychologist). The app calls it only from the reception "Arrived" button, right after
--     the arrival is saved; ticking "Client arrived" in a checklist (often done after the fact) never calls it.
--   Nothing else changes: no existing function, trigger, policy or appointment column.
--
-- RULES
--   * Arrival time is session_checklists.client_arrived_at (set by update_session_checklist with the database
--     clock). Delay = whole minutes from the appointment's starts_at to the arrival (rounded down). 0 or less: on time,
--     nothing changes and nothing is recorded.
--   * Only a Scheduled or Confirmed appointment can trigger a shift (a Completed one is refused: attendance is
--     recorded after the start, so its arrival was ticked after the fact).
--   * Refused when the client arrived at or after the appointment's end time (reschedule instead).
--   * Moved: Scheduled / Confirmed appointments of the SAME psychologist that start later on the SAME clinic day
--     (Asia/Kolkata). The late client's own appointment, other psychologists and other days are never touched.
--   * Each moved appointment keeps its id, client, psychologist, service, status (Confirmed stays Confirmed, with its
--     confirmed_at/by), notes and attendance fields; only starts_at and ends_at move (blocked_until follows by the
--     existing trigger). Its Scheduled session row moves with it, and its Pending reminders move by the same minutes
--     (each change is logged by the existing reminder history trigger). Sent reminders and every attendance and
--     checklist record are left as they are.
--   * Checked for every moved appointment BEFORE anything changes: it has not started yet; working hours and blocked
--     periods (approved leave is a blocked period) via the existing _assert_slot_available; no overlap, gap
--     included, with another active booking of the psychologist; no overlap with a follow-up hold waiting for
--     confirmation. Any problem: one error listing every conflict, nothing changed.
--   * One transaction. The psychologist's follow-up slot lock (the one bookings and holds take) is held, so no booking
--     or hold can slip in between the check and the move. Moves run latest first, so the overlap rule never sees two
--     moved appointments touch on the way.
--   * Second call for the same arrival: returns status already_applied and changes nothing.
--
-- RESULT (jsonb): {"status": "on_time" | "no_later_appointments" | "shifted" | "already_applied",
--                  "delay_minutes": n, "moved": n, "appointment_ids": [...]}
--
-- ROLLBACK (before any shift was applied; after one, the moved times stay as they are):
--   DROP FUNCTION public.apply_late_arrival_shift(uuid);
--   ALTER TABLE public.session_checklists DROP CONSTRAINT session_checklists_late_shift_pair,
--     DROP COLUMN late_shift_applied_at, DROP COLUMN late_shift_minutes;
--
-- TESTS (disposable database only): supabase/tests/late_arrival_shift_test.sql.

BEGIN;

ALTER TABLE public.session_checklists
  ADD COLUMN IF NOT EXISTS late_shift_minutes integer,
  ADD COLUMN IF NOT EXISTS late_shift_applied_at timestamptz;
ALTER TABLE public.session_checklists DROP CONSTRAINT IF EXISTS session_checklists_late_shift_pair;
ALTER TABLE public.session_checklists ADD CONSTRAINT session_checklists_late_shift_pair
  CHECK ((late_shift_minutes IS NULL) = (late_shift_applied_at IS NULL) AND (late_shift_minutes IS NULL OR late_shift_minutes > 0));
COMMENT ON COLUMN public.session_checklists.late_shift_minutes IS
  'Minutes the psychologist''s later appointments that day were moved after this late arrival (apply_late_arrival_shift). Set once.';

CREATE OR REPLACE FUNCTION public.apply_late_arrival_shift(p_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  late public.appointments%ROWTYPE;
  chk public.session_checklists%ROWTYPE;
  v_delay integer;
  v_shift interval;
  v_day date;
  v_ids uuid[];
  v_conflicts text[] := ARRAY[]::text[];
  v_msg text;
  r record;
BEGIN
  SELECT * INTO late FROM public.appointments WHERE id = p_appointment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This appointment no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT coalesce(public._can_manage_psychologist(late.psychologist_id), false) THEN
    RAISE EXCEPTION 'You do not have permission to move this psychologist''s appointments.' USING ERRCODE = '42501';
  END IF;

  -- The serialisation point for this psychologist's slots (bookings and holds take the same lock).
  PERFORM public._follow_up_slot_lock(late.psychologist_id);

  SELECT * INTO chk FROM public.session_checklists WHERE appointment_id = late.id FOR UPDATE;
  IF NOT FOUND OR NOT chk.client_arrived OR chk.client_arrived_at IS NULL THEN
    RAISE EXCEPTION 'Mark the client as arrived first.' USING ERRCODE = 'P0001';
  END IF;
  IF chk.late_shift_applied_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'already_applied', 'delay_minutes', chk.late_shift_minutes, 'moved', 0,
                              'appointment_ids', '[]'::jsonb);
  END IF;
  IF late.status NOT IN ('Scheduled', 'Confirmed') THEN
    RAISE EXCEPTION 'A % appointment cannot move later appointments.', late.status USING ERRCODE = 'P0001';
  END IF;

  v_delay := floor(extract(epoch FROM (chk.client_arrived_at - late.starts_at)) / 60)::integer;
  IF v_delay <= 0 THEN
    RETURN jsonb_build_object('status', 'on_time', 'delay_minutes', 0, 'moved', 0, 'appointment_ids', '[]'::jsonb);
  END IF;
  IF chk.client_arrived_at >= late.ends_at THEN
    RAISE EXCEPTION 'The client arrived after this appointment''s end time, so later appointments were not moved. Reschedule instead.'
      USING ERRCODE = 'P0001';
  END IF;
  v_shift := make_interval(mins => v_delay);
  v_day := (late.starts_at AT TIME ZONE public.clinic_timezone())::date;

  -- The appointments to move, locked.
  SELECT coalesce(array_agg(a.id ORDER BY a.starts_at), ARRAY[]::uuid[]) INTO v_ids
  FROM (
    SELECT a.id, a.starts_at FROM public.appointments AS a
    WHERE a.psychologist_id = late.psychologist_id
      AND a.id <> late.id
      AND a.status IN ('Scheduled', 'Confirmed')
      AND a.starts_at > late.starts_at
      AND (a.starts_at AT TIME ZONE public.clinic_timezone())::date = v_day
    ORDER BY a.starts_at
    FOR UPDATE
  ) AS a;

  IF cardinality(v_ids) = 0 THEN
    UPDATE public.session_checklists SET late_shift_minutes = v_delay, late_shift_applied_at = now() WHERE id = chk.id;
    RETURN jsonb_build_object('status', 'no_later_appointments', 'delay_minutes', v_delay, 'moved', 0,
                              'appointment_ids', '[]'::jsonb);
  END IF;

  -- Every check first; nothing has changed yet.
  FOR r IN
    SELECT a.*, coalesce(c.full_name, 'Client') AS client_name,
           to_char(a.starts_at AT TIME ZONE public.clinic_timezone(), 'HH24:MI') AS at_text,
           to_char((a.starts_at + v_shift) AT TIME ZONE public.clinic_timezone(), 'HH24:MI') AS new_text
    FROM public.appointments AS a LEFT JOIN public.clients AS c ON c.id = a.client_id
    WHERE a.id = ANY (v_ids) ORDER BY a.starts_at
  LOOP
    IF r.starts_at <= now() THEN
      v_conflicts := v_conflicts || format('%s %s has already started', r.at_text, r.client_name);
      CONTINUE;
    END IF;
    BEGIN
      PERFORM public._assert_slot_available(late.psychologist_id, r.starts_at + v_shift, r.ends_at + v_shift);
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      v_conflicts := v_conflicts || format('%s %s (would be %s): %s', r.at_text, r.client_name, r.new_text,
                                           rtrim(v_msg, '.'));
    END;
    IF EXISTS (
      SELECT 1 FROM public.appointments AS o
      WHERE o.psychologist_id = late.psychologist_id
        AND o.status IN ('Scheduled', 'Confirmed')
        AND NOT (o.id = ANY (v_ids))
        AND tstzrange(o.starts_at, o.blocked_until, '[)') && tstzrange(r.starts_at + v_shift, r.blocked_until + v_shift, '[)')
    ) THEN
      v_conflicts := v_conflicts || format('%s %s (would be %s): overlaps another booking', r.at_text, r.client_name, r.new_text);
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.follow_ups AS f
      WHERE f.psychologist_id = late.psychologist_id
        AND f.status IN ('Tentative', 'Pending Confirmation')
        AND tstzrange(f.proposed_starts_at, f.proposed_blocked_until, '[)')
            && tstzrange(r.starts_at + v_shift, r.blocked_until + v_shift, '[)')
    ) THEN
      v_conflicts := v_conflicts || format('%s %s (would be %s): overlaps a follow-up held for confirmation',
                                           r.at_text, r.client_name, r.new_text);
    END IF;
  END LOOP;

  IF cardinality(v_conflicts) > 0 THEN
    RAISE EXCEPTION 'The client arrived % min late, but the later appointments were not moved: %. Nothing was changed.',
      v_delay, array_to_string(v_conflicts, '; ') USING ERRCODE = 'P0001';
  END IF;

  -- Move, latest first. Only the times change.
  BEGIN
    FOR r IN SELECT a.id, a.client_id, a.starts_at FROM public.appointments AS a WHERE a.id = ANY (v_ids)
             ORDER BY a.starts_at DESC LOOP
      UPDATE public.appointments SET starts_at = starts_at + v_shift, ends_at = ends_at + v_shift WHERE id = r.id;
      UPDATE public.sessions SET starts_at = starts_at + v_shift, ends_at = ends_at + v_shift,
             updated_by = auth.uid(), updated_by_name = public.current_actor_name()
        WHERE appointment_id = r.id AND status = 'Scheduled';
      UPDATE public.appointment_reminders SET due_at = due_at + v_shift
        WHERE appointment_id = r.id AND delivery_status = 'Pending';
      PERFORM public._log_client_activity(r.client_id,
        format('Appointment moved %s min later to %s (the previous client arrived late)', v_delay,
               to_char((r.starts_at + v_shift) AT TIME ZONE public.clinic_timezone(), 'DD Mon YYYY HH24:MI')));
    END LOOP;
  EXCEPTION WHEN exclusion_violation THEN
    RAISE EXCEPTION 'The later appointments could not be moved: a booking overlaps. Nothing was changed.'
      USING ERRCODE = 'P0001';
  END;

  UPDATE public.session_checklists SET late_shift_minutes = v_delay, late_shift_applied_at = now() WHERE id = chk.id;

  RETURN jsonb_build_object('status', 'shifted', 'delay_minutes', v_delay, 'moved', cardinality(v_ids),
                            'appointment_ids', to_jsonb(v_ids));
END;
$$;

REVOKE ALL ON FUNCTION public.apply_late_arrival_shift(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_late_arrival_shift(uuid) TO authenticated;

COMMIT;
