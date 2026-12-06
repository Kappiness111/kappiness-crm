-- Kappiness CRM: every booked appointment gets two reminders, 1 day before and 1 hour before.
-- Owner: Aavani. Review: Sariga (sessions / reminders).
--
-- WHY
--   The clinic reminds every client the day before and one hour before their session, not only for follow-ups.
--
-- WHAT THIS CHANGES
--   1. public._create_appointment_reminders(uuid): creates reminders for every active (Scheduled / Confirmed)
--      appointment, not only follow-ups. A non follow-up appointment that has already started gets none (instead of an
--      error), so no booking path can fail because of reminders. Follow-ups behave exactly as before.
--      The insert trigger appointments_create_reminders loses its follow-up-only condition.
--   2. appointment_reminder_settings: reminder 2 moves from 2 hours to 1 hour before the start (reminder 1 stays at
--      24 hours). Existing reminders keep their times, as set_reminder_offsets() does.
--   3. Upcoming active appointments that have no reminders yet get them now.
--   Nothing is sent automatically: reminders appear on the dashboard when due, and staff record them as sent.
--
-- GUARD: refuses to run unless the function is exactly the version this was written against (md5, line endings ignored).

BEGIN;

DO $$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public._create_appointment_reminders(uuid)'))
       IS DISTINCT FROM '3ec357e3761af94026e65c33b7b37472' THEN
    RAISE EXCEPTION 'STOP: public._create_appointment_reminders(uuid) is not the expected version. Nothing was changed.';
  END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'public.appointments'::regclass
        AND tgname = 'appointments_create_reminders') NOT LIKE '%new.recommendation_id IS NOT NULL%' THEN
    RAISE EXCEPTION 'STOP: trigger appointments_create_reminders is not the expected version. Nothing was changed.';
  END IF;
  IF (SELECT count(*) FROM public.appointment_reminder_settings WHERE reminder_number IN (1, 2)) <> 2 THEN
    RAISE EXCEPTION 'STOP: appointment_reminder_settings needs reminders 1 and 2. Nothing was changed.';
  END IF;
END
$$;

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
  due1 timestamptz;
  due2 timestamptz;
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
  IF off1 IS NULL OR off2 IS NULL THEN
    RAISE EXCEPTION 'Reminder timing is not configured (appointment_reminder_settings needs reminders 1 and 2).'
      USING ERRCODE = 'P0001';
  END IF;
  IF off1 <= off2 THEN
    RAISE EXCEPTION 'Reminder timing is misconfigured: reminder 1 must be due earlier than reminder 2.'
      USING ERRCODE = 'P0001';
  END IF;

  due1 := greatest(appt.starts_at - off1, now());
  due2 := greatest(appt.starts_at - off2, due1);

  PERFORM set_config('kappiness.reminder_note',
    CASE WHEN appt.rescheduled_from_id IS NOT NULL
           THEN format('Replacement for rescheduled appointment %s', appt.rescheduled_from_id)
         WHEN appt.recommendation_id IS NOT NULL THEN 'Follow-up appointment booked'
         ELSE 'Appointment booked' END, true);
  INSERT INTO public.appointment_reminders (appointment_id, reminder_number, due_at)
  VALUES (appt.id, 1, due1), (appt.id, 2, due2)
  ON CONFLICT (appointment_id, reminder_number) DO NOTHING;
  GET DIAGNOSTICS created = ROW_COUNT;
  PERFORM set_config('kappiness.reminder_note', '', true);
  RETURN created;
END;
$$;

-- The insert trigger fired only for follow-ups (WHEN recommendation_id IS NOT NULL). Same trigger, every active booking.
DROP TRIGGER appointments_create_reminders ON public.appointments;
CREATE TRIGGER appointments_create_reminders
  AFTER INSERT ON public.appointments
  FOR EACH ROW WHEN (NEW.status IN ('Scheduled', 'Confirmed'))
  EXECUTE FUNCTION public.appointment_reminders_on_appointment_insert();

UPDATE public.appointment_reminder_settings SET offset_before_start = interval '1 hour' WHERE reminder_number = 2;

-- Upcoming active appointments booked before this change.
DO $$
DECLARE
  a record;
BEGIN
  FOR a IN
    SELECT ap.id FROM public.appointments AS ap
    WHERE ap.status IN ('Scheduled', 'Confirmed') AND ap.starts_at > now()
      AND NOT EXISTS (SELECT 1 FROM public.appointment_reminders AS r WHERE r.appointment_id = ap.id)
  LOOP
    PERFORM public._create_appointment_reminders(a.id);
  END LOOP;
END
$$;

COMMIT;
