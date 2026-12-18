/* Builds bookable time slots from psychologist_availability (weekly recurring periods, several per day allowed)
   and removes anything already booked, blocked or in the past. The database checks the same rules again
   when the booking is saved (book_appointment / reschedule_appointment). */

import { isoWeekday, startOfDay } from "./calendar.js";

export const SLOT_MINUTES = 60; // fallback when no service is chosen
const ACTIVE = ["Scheduled", "Confirmed"];

function toMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/* The service that sizes the schedule's slot grid (calendar dots, Schedule board, psychologist overview):
   the active service whose session plus gap is shortest, so every day shows a slot if anything fits.
   Ties go to the smaller gap, then the shorter session, then the name, so the list order never matters.
   With Individual counselling, Career guidance and Child & adolescent all at 60 + 10 they tie, so the grid steps
   every 70 minutes (10:00, 11:10, 12:20 ...) and the name decides which one is returned. Returns null when there
   are none. */
export function slotServiceFor(services) {
  const minutes = (value) => Math.max(0, Number(value) || 0);
  return (services || [])
    .filter((item) => item && item.is_active !== false && minutes(item.duration_minutes) > 0)
    .reduce((best, item) => {
      if (!best) return item;
      const cycle = minutes(item.duration_minutes) + minutes(item.buffer_minutes);
      const bestCycle = minutes(best.duration_minutes) + minutes(best.buffer_minutes);
      if (cycle !== bestCycle) return cycle < bestCycle ? item : best;
      if (minutes(item.buffer_minutes) !== minutes(best.buffer_minutes)) return minutes(item.buffer_minutes) < minutes(best.buffer_minutes) ? item : best;
      if (minutes(item.duration_minutes) !== minutes(best.duration_minutes)) return minutes(item.duration_minutes) < minutes(best.duration_minutes) ? item : best;
      return String(item.name || "").localeCompare(String(best.name || "")) < 0 ? item : best;
    }, null);
}

// Active availability periods of one psychologist.
export function periodsFor(availability, psychologistId) {
  return availability.filter(
    (period) => period.is_active && String(period.psychologist_id) === String(psychologistId)
  );
}

// Time an existing booking holds: its own length plus its buffer.
function busyRange(item) {
  const status = item.status;
  const start = new Date(item.starts_at).getTime();
  const end = item.ends_at ? new Date(item.ends_at).getTime() : start + SLOT_MINUTES * 60000;
  const held = item.blocked_until ? new Date(item.blocked_until).getTime() : end + (Number(item.buffer_minutes) || 0) * 60000;
  return [start, held, status];
}

/* Slots for one day. Each slot: { start, end, taken, blocked, past, free, state }.
   state is what the slot picker shows:
     "available"  free to book
     "tentative"  held by a booking still waiting for the client to confirm (Scheduled)
     "booked"     held by a confirmed booking
     "blocked"    leave or a blocked period
     "past"       already started
   options:
     psychologistId   whose bookings count as busy
     ignoreId         appointment being rescheduled (its own slot counts as free)
     durationMinutes  length of the session (service duration)
     bufferMinutes    gap kept after each session
     blocks           blocked periods [{ psychologist_id, starts_at, ends_at }]
     now              slots before this are past */
export function slotsForDay(periods, day, appointments, options = {}) {
  const {
    psychologistId,
    ignoreId = null,
    now = new Date(),
    durationMinutes = SLOT_MINUTES,
    bufferMinutes = 0,
    blocks = [],
  } = options;
  const duration = Math.max(5, Number(durationMinutes) || SLOT_MINUTES);
  const buffer = Math.max(0, Number(bufferMinutes) || 0);
  const weekday = isoWeekday(day);
  const base = startOfDay(day);

  const busy = appointments
    .filter(
      (item) =>
        ACTIVE.includes(item.status) &&
        String(item.psychologist_id) === String(psychologistId) &&
        String(item.id) !== String(ignoreId)
    )
    .map(busyRange);

  const blocked = blocks
    .filter((item) => String(item.psychologist_id) === String(psychologistId))
    .map((item) => [new Date(item.starts_at).getTime(), new Date(item.ends_at).getTime()]);

  const seen = new Set();
  const slots = [];

  periods
    .filter((period) => Number(period.day_of_week) === weekday)
    .sort((a, b) => toMinutes(a.start_time) - toMinutes(b.start_time))
    .forEach((period) => {
      const first = toMinutes(period.start_time);
      const last = toMinutes(period.end_time);
      if (first === null || last === null) return;

      // Each period is filled from its own start, so breaks between periods are respected.
      for (let minute = first; minute + duration <= last; minute += duration + buffer) {
        if (seen.has(minute)) continue;
        seen.add(minute);
        const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, minute);
        const end = new Date(start.getTime() + duration * 60000);
        const heldUntil = end.getTime() + buffer * 60000;
        const holders = busy.filter(([busyStart, busyEnd]) => start.getTime() < busyEnd && heldUntil > busyStart);
        const taken = holders.length > 0;
        const isBlocked = blocked.some(([blockStart, blockEnd]) => start.getTime() < blockEnd && end.getTime() > blockStart);
        const past = start.getTime() <= now.getTime();
        const state = isBlocked
          ? "blocked"
          : taken
            ? holders.some(([, , status]) => status === "Confirmed") ? "booked" : "tentative"
            : past ? "past" : "available";
        slots.push({ start, end, taken, blocked: isBlocked, past, free: !taken && !isBlocked && !past, state });
      }
    });

  return slots.sort((a, b) => a.start - b.start);
}

/* Custom time: any start the psychologist can take, not only the fixed slot starts (e.g. 3:45 or 4:15).
   time: "HH:MM". Same options as slotsForDay. Returns { slot, error }: slot is { start, end, free: true,
   state: "available", custom: true } when the time fits inside a working period and clashes with nothing;
   otherwise error says why in plain words. The database checks again when saving. */
export function checkCustomTime(periods, day, appointments, time, options = {}) {
  const minute = toMinutes(time);
  if (minute === null) return { slot: null, error: "Enter a time." };
  const {
    psychologistId,
    ignoreId = null,
    now = new Date(),
    durationMinutes = SLOT_MINUTES,
    bufferMinutes = 0,
    blocks = [],
  } = options;
  const duration = Math.max(5, Number(durationMinutes) || SLOT_MINUTES);
  const buffer = Math.max(0, Number(bufferMinutes) || 0);
  const base = startOfDay(day);
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, minute);
  const end = new Date(start.getTime() + duration * 60000);
  const heldUntil = end.getTime() + buffer * 60000;

  if (start.getTime() <= now.getTime()) return { slot: null, error: "That time has already passed." };
  const weekday = isoWeekday(day);
  const fits = periods.some(
    (period) =>
      Number(period.day_of_week) === weekday &&
      toMinutes(period.start_time) <= minute &&
      minute + duration <= toMinutes(period.end_time)
  );
  if (!fits) return { slot: null, error: `Outside working hours for a ${duration}-minute session.` };
  const isBlocked = blocks.some(
    (item) =>
      String(item.psychologist_id) === String(psychologistId) &&
      start.getTime() < new Date(item.ends_at).getTime() &&
      end.getTime() > new Date(item.starts_at).getTime()
  );
  if (isBlocked) return { slot: null, error: "The psychologist is unavailable then." };
  const clash = appointments.some((item) => {
    if (!ACTIVE.includes(item.status) || String(item.psychologist_id) !== String(psychologistId) || String(item.id) === String(ignoreId)) return false;
    const [busyStart, busyEnd] = busyRange(item);
    return start.getTime() < busyEnd && heldUntil > busyStart;
  });
  if (clash) return { slot: null, error: "Clashes with another booking." };
  return { slot: { start, end, taken: false, blocked: false, past: false, free: true, state: "available", custom: true }, error: "" };
}

export function dayHasFreeSlot(periods, day, appointments, options) {
  return slotsForDay(periods, day, appointments, options).some((slot) => slot.free);
}

// Overlap check for weekly periods on one day (used before saving availability).
export function findOverlappingPeriod(periods, candidate, ignoreId = null) {
  const start = toMinutes(candidate.start_time);
  const end = toMinutes(candidate.end_time);
  return periods.find(
    (period) =>
      period.is_active &&
      String(period.id) !== String(ignoreId) &&
      Number(period.day_of_week) === Number(candidate.day_of_week) &&
      toMinutes(period.start_time) < end &&
      start < toMinutes(period.end_time)
  );
}
