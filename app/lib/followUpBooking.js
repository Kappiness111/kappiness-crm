/* Pure helpers for the staff follow-up booking dialog (FollowUpBookingDialog). No Supabase calls, so they can be
   unit-tested (tests/follow-up-booking.test.mjs).

   1. Slot fit. The follow-up slot grid (view follow_up_slot_status) is built from a fixed 50 + 10 minutes, so with a
      longer session (Individual counselling and the other 60-minute services are 60 + 10) it can offer a slot whose
      session would run past the end of working hours or into leave. followUpSlotFit repeats the working-hours and leave part of the database check
      public._assert_slot_available (202611040001), in clinic time (Asia/Kolkata), for the chosen service's length:
        - the session starts and ends on the same clinic day;
        - one active working period of the psychologist on that clinic weekday holds the whole session
          (period start <= session start and session end <= period end; a session cannot span a break);
        - no leave / blocked period of the psychologist overlaps [start, end) (touching ends do not overlap).
      The gap after a session (buffer) is not part of this check, as in the database.

   2. Slot clash. The same grid only checks [start, start + 60 minutes) against bookings and holds, so a 60 + 10
      session whose gap runs into the next booking (11:00 before a 12:00 booking holds until 12:10) is shown as
      Available. followUpSlotClash repeats the overlap checks of propose_follow_up_slot (202611210003) for the chosen
      service: [start, start + duration + gap) must not overlap
        - an active booking (Scheduled / Confirmed) of the psychologist, [starts_at, blocked_until);
        - another follow-up's hold (Tentative / Pending Confirmation), [proposed_starts_at, proposed_blocked_until).
      This follow-up's own hold is left out (moving a hold is allowed). Touching ends do not overlap.
      followUpSlotCheck runs both checks, and refuses every time until hours, leave, bookings and holds are loaded.
      The database checks everything again when a slot is held or booked (and a booking made meanwhile is refused
      there); this only stops the dialog from offering a time the database would refuse.

   3. Default service. A follow-up is booked with the service of the session it follows (follow_ups.previous_session_id
      -> sessions.appointment_id -> appointments.service_id), or with the service of its current hold. When that
      service is unknown or no longer offered, nothing is chosen for the user. */

import { CLINIC_TIME_ZONE } from "./leadDateFilter.js";

const DAY_SECONDS = 24 * 60 * 60;

const clinicFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: CLINIC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

// "HH:MM" or "HH:MM:SS" -> seconds after midnight ("24:00" is the end of the day), or null.
function toSeconds(value) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value || ""));
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0);
}

function toInstant(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/* Clinic (Asia/Kolkata) calendar parts of a moment: { date: "YYYY-MM-DD", isoWeekday: 1 (Mon) .. 7 (Sun),
   seconds: seconds after clinic midnight }, or null for an invalid moment. */
export function clinicTimeParts(value) {
  const instant = toInstant(value);
  if (!instant) return null;
  const parts = Object.fromEntries(clinicFormat.formatToParts(instant).map((part) => [part.type, part.value]));
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 = Sunday
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    isoWeekday: weekday === 0 ? 7 : weekday,
    seconds: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second),
  };
}

export const FIT_MESSAGES = {
  invalid: "Enter a time.",
  noService: "Choose a service first.",
  sameDay: "A session must start and end on the same day.",
  hours: (minutes) => `Outside working hours for a ${minutes}-minute session.`,
  leave: "The psychologist is unavailable then.",
  clash: "Too close to another booking or held time: the session and the gap after it would overlap it.",
  unverified: "Working hours, leave and bookings are not checked yet.",
  otherPsychologist: "The time is held with another psychologist. Choose that psychologist again to book it.",
};

const ACTIVE_BOOKING_STATUSES = ["Scheduled", "Confirmed"];
const HOLD_STATUSES = ["Tentative", "Pending Confirmation"];

/* Would a session of `durationMinutes` plus its `bufferMinutes` gap, starting at `start`, overlap one of the
   psychologist's active bookings or another follow-up's hold? (The overlap part of propose_follow_up_slot.)
   options: { durationMinutes, bufferMinutes, psychologistId,
              appointments: appointment rows (status, starts_at, ends_at, buffer_minutes, blocked_until),
              holds: follow-up rows (id, status, proposed_starts_at, proposed_ends_at, proposed_blocked_until),
              ownFollowUpId: the follow-up being booked (its own hold is ignored) }
   Returns { fits: true } or { fits: false, reason: "invalid" | "noService" | "clash", message }. */
export function followUpSlotClash(
  start,
  { durationMinutes, bufferMinutes = 0, psychologistId, appointments = [], holds = [], ownFollowUpId = null } = {}
) {
  const minutes = Number(durationMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return { fits: false, reason: "noService", message: FIT_MESSAGES.noService };
  const startAt = toInstant(start);
  if (!startAt) return { fits: false, reason: "invalid", message: FIT_MESSAGES.invalid };
  const gap = Math.max(0, Number(bufferMinutes) || 0);
  const from = startAt.getTime();
  const until = from + (minutes + gap) * 60000;
  const own = (row) => String(row.psychologist_id) === String(psychologistId);
  const overlaps = (rowStart, rowEnd) => {
    const a = toInstant(rowStart);
    const b = toInstant(rowEnd);
    return Boolean(a && b) && a.getTime() < until && from < b.getTime();
  };
  // blocked_until is set by the database (ends_at + buffer); ends_at + buffer_minutes only if a row lacks it.
  const bookingEnd = (row) =>
    row.blocked_until ||
    (row.ends_at ? new Date(new Date(row.ends_at).getTime() + Math.max(0, Number(row.buffer_minutes) || 0) * 60000) : null);
  const booked = appointments.some(
    (row) => own(row) && ACTIVE_BOOKING_STATUSES.includes(row.status) && overlaps(row.starts_at, bookingEnd(row))
  );
  const held = holds.some(
    (row) =>
      own(row) &&
      HOLD_STATUSES.includes(row.status) &&
      String(row.id) !== String(ownFollowUpId) &&
      overlaps(row.proposed_starts_at, row.proposed_blocked_until || row.proposed_ends_at)
  );
  return booked || held ? { fits: false, reason: "clash", message: FIT_MESSAGES.clash } : { fits: true };
}

/* Every check the dialog makes before it offers a time for `service` (a services row: duration_minutes,
   buffer_minutes): working hours and leave (followUpSlotFit), then bookings and holds (followUpSlotClash).
   schedule: { periods, blocks, appointments, holds } once all four are loaded, otherwise null: then nothing fits
   (reason "unverified"), so a time is never offered unchecked. */
export function followUpSlotCheck(start, { service, psychologistId, schedule, ownFollowUpId = null } = {}) {
  if (!schedule) return { fits: false, reason: "unverified", message: FIT_MESSAGES.unverified };
  const durationMinutes = service ? service.duration_minutes : null;
  const fit = followUpSlotFit(start, { durationMinutes, psychologistId, periods: schedule.periods, blocks: schedule.blocks });
  if (!fit.fits) return fit;
  return followUpSlotClash(start, {
    durationMinutes,
    bufferMinutes: service.buffer_minutes,
    psychologistId,
    appointments: schedule.appointments,
    holds: schedule.holds,
    ownFollowUpId,
  });
}

/* Can the follow-up's current hold be booked as it is ("Client confirmed")? confirm_follow_up_slot books the hold's
   own time, service and psychologist, so it is checked with the hold's service (heldService) and only against the
   schedule of the hold's psychologist: when the dialog shows another psychologist (`psychologistId`, for moving
   the hold), the loaded schedule is not that one's, so nothing is confirmed (reason "otherPsychologist").
   The follow-up's own hold is left out, as the database releases it before booking. */
export function followUpConfirmCheck(followUp, { heldService, psychologistId, schedule } = {}) {
  if (!followUp || !followUp.proposed_starts_at) return { fits: false, reason: "invalid", message: FIT_MESSAGES.invalid };
  if (String(followUp.psychologist_id) !== String(psychologistId)) {
    return { fits: false, reason: "otherPsychologist", message: FIT_MESSAGES.otherPsychologist };
  }
  return followUpSlotCheck(followUp.proposed_starts_at, {
    service: heldService,
    psychologistId,
    schedule,
    ownFollowUpId: followUp.id,
  });
}

/* Does a session of `durationMinutes` starting at `start` fit the psychologist's working hours and leave?
   options: { durationMinutes, psychologistId, periods: psychologist_availability rows, blocks: leave / blocked rows }
   Returns { fits: true } or { fits: false, reason: "invalid" | "noService" | "sameDay" | "hours" | "leave", message }. */
export function followUpSlotFit(start, { durationMinutes, psychologistId, periods = [], blocks = [] } = {}) {
  const minutes = Number(durationMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return { fits: false, reason: "noService", message: FIT_MESSAGES.noService };
  const startAt = toInstant(start);
  if (!startAt) return { fits: false, reason: "invalid", message: FIT_MESSAGES.invalid };
  const endAt = new Date(startAt.getTime() + minutes * 60000);

  const first = clinicTimeParts(startAt);
  const last = clinicTimeParts(new Date(endAt.getTime() - 1));
  if (first.date !== last.date) return { fits: false, reason: "sameDay", message: FIT_MESSAGES.sameDay };

  const startSeconds = first.seconds;
  const endSeconds = startSeconds + minutes * 60; // same clinic day, so at most the end of the day
  const own = (row) => String(row.psychologist_id) === String(psychologistId);
  const inHours = periods.some((period) => {
    if (!own(period) || period.is_active === false || Number(period.day_of_week) !== first.isoWeekday) return false;
    const from = toSeconds(period.start_time);
    const to = toSeconds(period.end_time);
    return from !== null && to !== null && from <= startSeconds && endSeconds <= Math.min(to, DAY_SECONDS);
  });
  if (!inHours) return { fits: false, reason: "hours", message: FIT_MESSAGES.hours(minutes) };

  const onLeave = blocks.some((block) => {
    if (!own(block)) return false;
    const from = toInstant(block.starts_at);
    const to = toInstant(block.ends_at);
    return from && to && from.getTime() < endAt.getTime() && startAt.getTime() < to.getTime();
  });
  if (onLeave) return { fits: false, reason: "leave", message: FIT_MESSAGES.leave };

  return { fits: true };
}

/* Follow-up slots left on one day once slots that do not fit are taken out: the view's own count
   (day_remaining_slots: daily limit, holds and bookings already counted) capped at the number of Available
   slots that fit. slots: the day's view rows; fits(slot) -> boolean. */
export function remainingFittingSlots(viewRemaining, slots, fits) {
  const fitting = (slots || []).filter((slot) => slot.slot_state === "Available" && fits(slot)).length;
  return Math.max(0, Math.min(Number(viewRemaining) || 0, fitting));
}

/* The service the dialog starts with, or none with a notice saying why.
   followUp: the follow-up row (proposed_service_id = the service of its current hold, previous_session_id).
   origin:   the session it follows, as loaded: { status: "none" } (no earlier session), { status: "loading" },
             { status: "error" }, { status: "missing" } (not found or not visible) or { status: "ready", serviceId }
             (serviceId null when the session has no appointment).
   services: every service, active or not ({ id, name, is_active }).
   Returns { status: "loading" | "ready", serviceId: string ("" = nothing chosen), notice: string ("" = none). */
export function defaultFollowUpService(followUp, origin, services = []) {
  const find = (id) => services.find((item) => String(item.id) === String(id)) || null;
  const offered = (service) => Boolean(service) && service.is_active !== false;

  // A held follow-up keeps the service it is held with.
  if (followUp && followUp.proposed_service_id) {
    const held = find(followUp.proposed_service_id);
    if (offered(held)) return { status: "ready", serviceId: held.id, notice: "" };
    return {
      status: "ready",
      serviceId: "",
      notice: held
        ? `The held service (${held.name}) is no longer offered. Choose the service for this follow-up.`
        : "The held service could not be found. Choose the service for this follow-up.",
    };
  }

  const state = origin && origin.status ? origin.status : "none";
  if (state === "loading") return { status: "loading", serviceId: "", notice: "" };
  if (state === "error") {
    return { status: "ready", serviceId: "", notice: "The earlier session's service could not be loaded. Choose the service for this follow-up." };
  }
  if (state === "missing") {
    return { status: "ready", serviceId: "", notice: "The earlier session could not be found. Choose the service for this follow-up." };
  }
  if (state === "none") {
    return { status: "ready", serviceId: "", notice: "This follow-up has no earlier session to take the service from. Choose the service." };
  }
  if (!origin.serviceId) {
    return { status: "ready", serviceId: "", notice: "The earlier session has no booked service. Choose the service for this follow-up." };
  }
  const service = find(origin.serviceId);
  if (offered(service)) return { status: "ready", serviceId: service.id, notice: "" };
  return {
    status: "ready",
    serviceId: "",
    notice: service
      ? `The earlier session's service (${service.name}) is no longer offered. Choose the service for this follow-up.`
      : "The earlier session's service could not be found. Choose the service for this follow-up.",
  };
}
