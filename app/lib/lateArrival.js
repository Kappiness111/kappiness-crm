/* Late arrival (Task 3, proposed migration 20261218150000_late_arrival_shift.sql). When reception taps "Arrived"
   (app/page.js only; checklist ticks never do this), the app asks the database to move the psychologist's later
   appointments that day by the delay
   (apply_late_arrival_shift). The database works out the delay from the recorded arrival time, checks every
   appointment it would move first (working hours, leave and blocked periods, other bookings, follow-up holds) and
   moves all or none. This file only turns its answer into the message staff see. Kept free of the Supabase client so
   it can be unit-tested. */

export function minutesText(minutes) {
  return `${minutes} min`;
}

// Text added after the "arrived" message, or "" when there is nothing to say (on time, already done, or the
// database change is not applied yet).
export function lateArrivalMessage(result) {
  if (!result || (result.status !== "shifted" && result.status !== "no_later_appointments")) return "";
  const late = `Arrived ${minutesText(result.delay_minutes)} late.`;
  if (result.status === "no_later_appointments") return `${late} No later appointments to move today.`;
  const count = result.moved === 1 ? "1 later appointment" : `${result.moved} later appointments`;
  return `${late} ${count} today moved ${minutesText(result.delay_minutes)} later.`;
}
