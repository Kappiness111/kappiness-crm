/* Daily session target: a psychologist who is working on a day should have at least MIN_SESSIONS_PER_DAY sessions
   booked. Fewer shows a red alert to staff (so they can fill the day) and to the psychologist. */

export const MIN_SESSIONS_PER_DAY = 4;

// Appointment statuses that count as a session on the day (cancelled and rescheduled ones do not).
export const COUNTED_STATUSES = ["Scheduled", "Confirmed", "Completed", "Missed"];

export function countSessions(appointments = []) {
  return appointments.filter((item) => COUNTED_STATUSES.includes(item.status)).length;
}

// From scheduleForDay() rows: psychologists working that day (not on full-day leave) with too few sessions.
export function lowSessionDays(days = [], min = MIN_SESSIONS_PER_DAY) {
  return days
    .filter((d) => d.working && !d.onLeave && d.booked < min)
    .map((d) => ({ id: d.psychologist.id, name: d.psychologist.name || "Psychologist", booked: d.booked, missing: min - d.booked }))
    .sort((a, b) => a.booked - b.booked || a.name.localeCompare(b.name));
}

export function sessionCountText(booked, min = MIN_SESSIONS_PER_DAY) {
  return `${booked} of ${min} session${min === 1 ? "" : "s"}`;
}
