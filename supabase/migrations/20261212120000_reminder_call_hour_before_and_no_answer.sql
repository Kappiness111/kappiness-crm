-- Reminder steps (clinic request, 12 Dec 2026). For a session on the 15th:
--   1  WhatsApp message, 2 days before (13th)   -- tapping WhatsApp records it as Sent
--   2  Confirmation call, 1 day before (14th)   -- tapping Call only dials; staff record No answer or Confirmed
--   3  Call 1 hour before the session (15th)    -- new
-- "No answer" keeps the call on the list to try again and counts the tries (record_reminder_no_answer).
-- Data and functions only; no table is dropped. Existing pending reminders are kept.

-- 1. Allow a third reminder.
ALTER TABLE public.appointment_reminders DROP CONSTRAINT IF EXISTS appointment_reminders_reminder_number_check;
ALTER TABLE public.appointment_reminders ADD CONSTRAINT appointment_reminders_reminder_number_check CHECK (reminder_number IN (1, 2, 3));
ALTER TABLE public.appointment_reminder_settings DROP CONSTRAINT IF EXISTS appointment_reminder_settings_reminder_number_check;
ALTER TABLE public.appointment_reminder_settings ADD CONSTRAINT appointment_reminder_settings_reminder_number_check CHECK (reminder_number IN (1, 2, 3));

INSERT INTO public.appointment_reminder_settings (reminder_number, offset_before_start, updated_at, updated_by_name)
VALUES (3, interval '1 hour', now(), 'System')
ON CONFLICT (reminder_number) DO UPDATE SET offset_before_start = EXCLUDED.offset_before_start, updated_at = now();

-- 2. New appointments get all three reminders (the third only when it is configured).
CREATE OR REPLACE FUNCTION public._create_appointment_reminders(p_appointment_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  appt record;
  off1 interval;
  off2 interval;
  off3 interval;
  due1 timestamptz;
  due2 timestamptz;
  due3 timestamptz;
  created integer;
BEGIN
  SELECT a.id, a.starts_at, a.status, a.recommendation_id, a.rescheduled_from_id INTO appt
  FROM public.appointments AS a WHERE a.id = p_appointment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Appointment % does not exist.', p_appointment_id USING ERRCODE = 'P0001';
  END IF;
  IF appt.status NOT IN ('Scheduled', 'Confirmed') THEN
    RETURN 0; -- not an active appointment
  END IF;
  IF appt.starts_at <= now() THEN
    IF appt.recommendation_id IS NULL THEN
      RETURN 0; -- already started: nothing to remind
    END IF;
    RAISE EXCEPTION 'Reminders can only be created for an appointment in the future.' USING ERRCODE = 'P0001';
  END IF;

  SELECT s.offset_before_start INTO off1 FROM public.appointment_reminder_settings AS s WHERE s.reminder_number = 1;
  SELECT s.offset_before_start INTO off2 FROM public.appointment_reminder_settings AS s WHERE s.reminder_number = 2;
  SELECT s.offset_before_start INTO off3 FROM public.appointment_reminder_settings AS s WHERE s.reminder_number = 3;
  IF off1 IS NULL OR off2 IS NULL THEN
    RAISE EXCEPTION 'Reminder timing is not configured (appointment_reminder_settings needs reminders 1 and 2).'
      USING ERRCODE = 'P0001';
  END IF;
  IF off1 <= off2 OR (off3 IS NOT NULL AND off2 <= off3) THEN
    RAISE EXCEPTION 'Reminder timing is misconfigured: each reminder must be due earlier than the next one.'
      USING ERRCODE = 'P0001';
  END IF;

  due1 := greatest(appt.starts_at - off1, now());
  due2 := greatest(appt.starts_at - off2, due1);
  due3 := CASE WHEN off3 IS NULL THEN NULL ELSE greatest(appt.starts_at - off3, due2) END;

  PERFORM set_config('kappiness.reminder_note',
    CASE WHEN appt.rescheduled_from_id IS NOT NULL
           THEN format('Replacement for rescheduled appointment %s', appt.rescheduled_from_id)
         WHEN appt.recommendation_id IS NOT NULL THEN 'Follow-up appointment booked'
         ELSE 'Appointment booked' END, true);
  INSERT INTO public.appointment_reminders (appointment_id, reminder_number, due_at)
  VALUES (appt.id, 1, due1), (appt.id, 2, due2)
  ON CONFLICT (appointment_id, reminder_number) DO NOTHING;
  GET DIAGNOSTICS created = ROW_COUNT;
  IF due3 IS NOT NULL AND due3 < appt.starts_at THEN
    INSERT INTO public.appointment_reminders (appointment_id, reminder_number, due_at)
    VALUES (appt.id, 3, due3)
    ON CONFLICT (appointment_id, reminder_number) DO NOTHING;
    created := created + 1;
  END IF;
  PERFORM set_config('kappiness.reminder_note', '', true);
  RETURN created;
END;
$$;

-- 3. Upcoming appointments that already have reminders get the third one too.
SELECT set_config('kappiness.reminder_note', 'Call 1 hour before added', true);
INSERT INTO public.appointment_reminders (appointment_id, reminder_number, due_at)
SELECT a.id, 3, greatest(a.starts_at - interval '1 hour', now())
FROM public.appointments AS a
WHERE a.status IN ('Scheduled', 'Confirmed')
  AND a.starts_at > now() + interval '1 minute'
  AND NOT EXISTS (SELECT 1 FROM public.appointment_reminders AS r WHERE r.appointment_id = a.id AND r.reminder_number = 3)
ON CONFLICT (appointment_id, reminder_number) DO NOTHING;
SELECT set_config('kappiness.reminder_note', '', true);

-- 4. Moving a reminder keeps the order 1 <= 2 <= 3.
CREATE OR REPLACE FUNCTION public.update_reminder_due_at(p_reminder_id uuid, p_due_at timestamptz, p_note text DEFAULT NULL)
RETURNS public.appointment_reminders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r public.appointment_reminders%ROWTYPE;
  appt record;
  v_appt uuid;
  before_due timestamptz;
  after_due timestamptz;
BEGIN
  PERFORM public._assert_crm_staff_member(false);
  SELECT appointment_id INTO v_appt FROM public.appointment_reminders WHERE id = p_reminder_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This reminder no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  SELECT a.starts_at, a.status INTO appt FROM public.appointments AS a WHERE a.id = v_appt FOR SHARE;
  PERFORM 1 FROM public.appointment_reminders WHERE appointment_id = v_appt ORDER BY reminder_number FOR UPDATE;
  SELECT * INTO r FROM public.appointment_reminders WHERE id = p_reminder_id;

  IF r.delivery_status <> 'Pending' THEN
    RAISE EXCEPTION 'Only a pending reminder can be moved (this one is %).', r.delivery_status USING ERRCODE = 'P0001';
  END IF;
  IF appt.status NOT IN ('Scheduled', 'Confirmed') THEN
    RAISE EXCEPTION 'The appointment is %; its reminders cannot be moved.', appt.status USING ERRCODE = 'P0001';
  END IF;
  IF p_due_at IS NULL OR p_due_at < now() OR p_due_at >= appt.starts_at THEN
    RAISE EXCEPTION 'Choose a reminder time between now and the start of the appointment.' USING ERRCODE = '22023';
  END IF;
  SELECT max(s.due_at) INTO before_due FROM public.appointment_reminders AS s
  WHERE s.appointment_id = r.appointment_id AND s.reminder_number < r.reminder_number;
  SELECT min(s.due_at) INTO after_due FROM public.appointment_reminders AS s
  WHERE s.appointment_id = r.appointment_id AND s.reminder_number > r.reminder_number;
  IF (before_due IS NOT NULL AND p_due_at < before_due) OR (after_due IS NOT NULL AND p_due_at > after_due) THEN
    RAISE EXCEPTION 'Reminders must stay in order: each one due no later than the next.' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('kappiness.reminder_note', coalesce(left(nullif(btrim(p_note), ''), 1000), ''), true);
  UPDATE public.appointment_reminders SET due_at = p_due_at WHERE id = p_reminder_id RETURNING * INTO r;
  PERFORM set_config('kappiness.reminder_note', '', true);
  RETURN r;
END;
$$;

-- 5. A call that was not picked up: stays open to call again, tries are counted ("No answer (2)").
CREATE OR REPLACE FUNCTION public.record_reminder_no_answer(p_reminder_id uuid)
RETURNS public.appointment_reminders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r public.appointment_reminders%ROWTYPE;
  v_appt uuid;
  tries integer;
BEGIN
  PERFORM public._assert_crm_staff_member(false);
  SELECT appointment_id INTO v_appt FROM public.appointment_reminders WHERE id = p_reminder_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This reminder no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.appointments WHERE id = v_appt FOR SHARE;
  SELECT * INTO r FROM public.appointment_reminders WHERE id = p_reminder_id FOR UPDATE;
  IF r.delivery_status NOT IN ('Pending', 'Failed') THEN
    RAISE EXCEPTION 'This reminder is already %.', r.delivery_status USING ERRCODE = 'P0001';
  END IF;
  tries := coalesce(substring(r.failure_reason FROM 'No answer \((\d+)\)')::integer, 0) + 1;
  PERFORM set_config('kappiness.reminder_note', format('No answer (%s)', tries), true);
  UPDATE public.appointment_reminders
    SET delivery_status = 'Failed', failed_at = now(), failure_reason = format('No answer (%s)', tries),
        delivery_updated_by = auth.uid(), delivery_updated_by_name = public.current_actor_name()
    WHERE id = p_reminder_id
    RETURNING * INTO r;
  PERFORM set_config('kappiness.reminder_note', '', true);
  RETURN r;
END;
$$;

REVOKE ALL ON FUNCTION public.record_reminder_no_answer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_reminder_no_answer(uuid) TO authenticated;
