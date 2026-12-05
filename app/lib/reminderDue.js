/* When does a follow-up appointment reminder need staff to send it? Display rule only: nothing here sends,
   retries, cancels or records a reminder, and no reminder row is changed. (Pure module, no imports, so it can be
   unit-tested in Node.)

   A reminder asks staff to send it only while ALL of these hold:
     - it is still Pending,
     - its due time has passed,
     - its appointment (when known) is still active (Scheduled / Confirmed) and has NOT started yet.
   A reminder for an appointment that has already started can no longer do its job, so it is not shown as
   "send now". It stays Pending in the database until attendance is recorded, when the existing database trigger
   (appointments_cancel_pending_reminders, 202611130002) cancels it. */

export const REMINDER_ACTIVE_APPOINTMENT_STATUSES = ["Scheduled", "Confirmed"];

function time(value) {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

// appointment: { status, starts_at } or null/undefined when the caller does not have it (then only the reminder's
// own fields decide, exactly as before).
export function isReminderDue(reminder, now = new Date(), appointment = null) {
  if (!reminder || reminder.delivery_status !== "Pending") return false;
  const due = time(reminder.due_at);
  const nowMs = time(now);
  if (due === null || nowMs === null || due > nowMs) return false;
  if (appointment) {
    if (!REMINDER_ACTIVE_APPOINTMENT_STATUSES.includes(appointment.status)) return false;
    const start = time(appointment.starts_at);
    if (start === null || start <= nowMs) return false;
  }
  return true;
}

// Pending, but the appointment has already started (or is no longer active): it was never sent in time.
// Shown as information, never as an action.
export function isReminderPastAppointment(reminder, now = new Date(), appointment = null) {
  if (!reminder || reminder.delivery_status !== "Pending" || !appointment) return false;
  const start = time(appointment.starts_at);
  const nowMs = time(now);
  if (!REMINDER_ACTIVE_APPOINTMENT_STATUSES.includes(appointment.status)) return true;
  return start !== null && nowMs !== null && start <= nowMs;
}

// Rows of { ..., appointment: { status, starts_at } }: keep only reminders staff should send now.
export function filterRemindersToSend(rows, now = new Date()) {
  return (rows || []).filter((row) => row && row.appointment && isReminderDue(row, now, row.appointment));
}
