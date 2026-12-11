-- Appointment reminders (clinic request, 11 Dec 2026):
--   reminder 1 = WhatsApp message 2 days before (session on 13 Dec -> 11 Dec),
--   reminder 2 = confirmation call 1 day before (12 Dec).
-- Was: 24 hours and 1 hour before. Data only, idempotent.
-- Reminder 1 is moved first so "reminder 1 earlier than reminder 2" holds at every step.
UPDATE public.appointment_reminder_settings SET offset_before_start = interval '48 hours', updated_at = now() WHERE reminder_number = 1;
UPDATE public.appointment_reminder_settings SET offset_before_start = interval '24 hours', updated_at = now() WHERE reminder_number = 2;

-- Pending reminders of upcoming appointments move to the new times (never into the past, never after the start).
UPDATE public.appointment_reminders AS r
SET due_at = greatest(a.starts_at - interval '48 hours', now()), updated_at = now()
FROM public.appointments AS a
WHERE r.appointment_id = a.id AND r.reminder_number = 1 AND r.delivery_status = 'Pending'
  AND a.status IN ('Scheduled', 'Confirmed') AND a.starts_at > now();

UPDATE public.appointment_reminders AS r
SET due_at = least(greatest(a.starts_at - interval '24 hours', r1.due_at), a.starts_at - interval '1 minute'), updated_at = now()
FROM public.appointments AS a
JOIN public.appointment_reminders AS r1 ON r1.appointment_id = a.id AND r1.reminder_number = 1
WHERE r.appointment_id = a.id AND r.reminder_number = 2 AND r.delivery_status = 'Pending'
  AND a.status IN ('Scheduled', 'Confirmed') AND a.starts_at > now();
