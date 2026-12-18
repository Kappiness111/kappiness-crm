// Unit tests for the follow-up booking helpers (app/lib/followUpBooking.js): the slot-fit check (working hours and
// leave, review finding M1) and the slot-clash check (bookings and holds, including the gap after a 60 + 10
// session) that keep the booking dialog from offering a time the database would refuse, and the default service.
// All moments are written in UTC and checked in clinic time (Asia/Kolkata, UTC+5:30), so the results do not
// depend on the computer's time zone. Run with: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FIT_MESSAGES,
  clinicTimeParts,
  defaultFollowUpService,
  followUpConfirmCheck,
  followUpSlotCheck,
  followUpSlotClash,
  followUpSlotFit,
  remainingFittingSlots,
} from "../app/lib/followUpBooking.js";

const PSY = "psy-1";
const OTHER = "psy-2";
// Monday 4 January 2027 in clinic time: "HH:MM" IST -> the UTC instant.
const ist = (hhmm, date = "2027-01-04") => new Date(`${date}T${hhmm}:00+05:30`).toISOString();
const period = (start, end, extra = {}) => ({ psychologist_id: PSY, day_of_week: 1, start_time: start, end_time: end, is_active: true, ...extra });
const leave = (from, to, psychologistId = PSY) => ({ psychologist_id: psychologistId, starts_at: ist(from), ends_at: ist(to) });
const fit = (start, minutes, periods, blocks = []) => followUpSlotFit(start, { durationMinutes: minutes, psychologistId: PSY, periods, blocks });

test("clinic time parts are Asia/Kolkata, across UTC midnight too", () => {
  assert.deepEqual(clinicTimeParts("2027-01-04T06:30:00Z"), { date: "2027-01-04", isoWeekday: 1, seconds: 12 * 3600 });
  // 00:30 on Monday in the clinic is still Sunday in UTC.
  assert.deepEqual(clinicTimeParts("2027-01-03T19:00:00Z"), { date: "2027-01-04", isoWeekday: 1, seconds: 30 * 60 });
  // 23:59 on Sunday in the clinic is already Sunday 18:29 UTC; one minute later it is Monday in the clinic.
  assert.equal(clinicTimeParts("2027-01-03T18:29:00Z").isoWeekday, 7);
  assert.equal(clinicTimeParts("2027-01-03T18:30:00Z").isoWeekday, 1);
  assert.equal(clinicTimeParts("not a date"), null);
});

test("M1: hours ending 12:50 do not fit a 60-minute session at 12:00 (a 50-minute one did)", () => {
  const periods = [period("10:00", "12:50")];
  const result = fit(ist("12:00"), 60, periods);
  assert.equal(result.fits, false);
  assert.equal(result.reason, "hours");
  assert.equal(result.message, "Outside working hours for a 60-minute session.");
  assert.equal(fit(ist("12:00"), 50, periods).fits, true);
  assert.equal(fit(ist("11:00"), 60, periods).fits, true);
});

test("exact period boundaries: a session may start at the period start and end exactly at its end", () => {
  const periods = [period("10:00", "12:50")];
  assert.equal(fit(ist("10:00"), 60, periods).fits, true);
  assert.equal(fit(ist("11:50"), 60, periods).fits, true); // ends 12:50
  assert.equal(fit(ist("11:51"), 60, periods).fits, false);
  assert.equal(fit(ist("09:59"), 60, periods).fits, false);
  // Seconds in the stored times count, as in the database.
  assert.equal(fit(ist("11:50"), 60, [period("10:00:00", "12:49:59")]).fits, false);
});

test("a session cannot span a break between two periods", () => {
  const periods = [period("10:00", "11:30"), period("12:00", "14:00")];
  assert.equal(fit(ist("10:30"), 60, periods).fits, true);
  assert.equal(fit(ist("11:00"), 60, periods).reason, "hours"); // runs into the break
  assert.equal(fit(ist("11:30"), 60, periods).reason, "hours"); // starts in the break
  assert.equal(fit(ist("12:00"), 60, periods).fits, true);
  assert.equal(fit(ist("13:00"), 60, periods).fits, true);
});

test("leave: any overlap with the whole session refuses it; touching ends do not overlap", () => {
  const periods = [period("09:00", "18:00")];
  // Leave from 12:55: inside a 60-minute session at 12:00, after a 50-minute one.
  const late = [leave("12:55", "14:00")];
  assert.deepEqual(fit(ist("12:00"), 60, periods, late), { fits: false, reason: "leave", message: "The psychologist is unavailable then." });
  assert.equal(fit(ist("12:00"), 50, periods, late).fits, true);
  assert.equal(fit(ist("11:00"), 60, periods, [leave("10:00", "11:00")]).fits, true); // leave ends at the start
  assert.equal(fit(ist("11:00"), 60, periods, [leave("12:00", "13:00")]).fits, true); // leave starts at the end
  assert.equal(fit(ist("11:00"), 60, periods, [leave("10:30", "11:01")]).reason, "leave");
  assert.equal(fit(ist("11:00"), 60, periods, [leave("08:00", "20:00")]).reason, "leave"); // whole day
});

test("other psychologists' periods and leave, inactive periods and other weekdays are ignored", () => {
  assert.equal(fit(ist("11:00"), 60, [period("09:00", "18:00", { psychologist_id: OTHER })]).reason, "hours");
  assert.equal(fit(ist("11:00"), 60, [period("09:00", "18:00", { is_active: false })]).reason, "hours");
  assert.equal(fit(ist("11:00"), 60, [period("09:00", "18:00", { day_of_week: 2 })]).reason, "hours");
  assert.equal(fit(ist("11:00"), 60, [period("09:00", "18:00")], [leave("10:00", "13:00", OTHER)]).fits, true);
  // A Monday 00:30 session uses Monday's hours even though it is Sunday in UTC.
  assert.equal(fit("2027-01-03T19:00:00Z", 60, [period("00:00", "02:00")]).fits, true);
  assert.equal(fit("2027-01-03T19:00:00Z", 60, [period("00:00", "02:00", { day_of_week: 7 })]).reason, "hours");
});

test("the session must end on the same clinic day; a period may run to the end of the day", () => {
  assert.equal(fit(ist("23:30"), 60, [period("20:00", "24:00")]).reason, "sameDay");
  assert.equal(fit(ist("23:00"), 60, [period("20:00", "24:00")]).fits, true);
});

test("the gap after a session is not part of the check (as in the database); other services keep their own length", () => {
  const periods = [period("10:00", "12:50")];
  // Career guidance / Child & adolescent (60 + 10): 11:50 ends at 12:50, its gap is not checked against working hours.
  assert.equal(fit(ist("11:50"), 60, periods).fits, true);
  // Home / Family / Couples counselling (120 + 10): 10:00 ends 12:00 and fits; 11:00 would end 13:00, after 12:50.
  assert.equal(fit(ist("10:00"), 120, periods).fits, true);
  assert.equal(fit(ist("11:00"), 120, periods).reason, "hours");
});

test("custom times are checked the same way, at any minute", () => {
  const periods = [period("10:00", "12:50")];
  assert.equal(fit(ist("10:15"), 60, periods).fits, true);
  assert.equal(fit(ist("11:45"), 60, periods).fits, true);
  assert.equal(fit(ist("11:55"), 60, periods).message, "Outside working hours for a 60-minute session.");
  assert.equal(fit(ist("10:15"), 60, periods, [leave("11:00", "11:30")]).reason, "leave");
});

test("no service length or a bad time is never treated as fitting", () => {
  const periods = [period("00:00", "24:00")];
  assert.equal(fit(ist("11:00"), undefined, periods).reason, "noService");
  assert.equal(fit(ist("11:00"), 0, periods).reason, "noService");
  assert.equal(fit("garbage", 60, periods).reason, "invalid");
  assert.equal(followUpSlotFit(ist("11:00"), { durationMinutes: 60, psychologistId: PSY }).reason, "hours"); // nothing loaded
});

test("daily remaining slots leave out the slots that do not fit", () => {
  const periods = [period("10:00", "12:50")];
  const fits = (slot) => fit(slot.slot_start, 60, periods).fits;
  const slots = [
    { slot_start: ist("10:00"), slot_state: "Available" },
    { slot_start: ist("11:00"), slot_state: "Booked" },
    { slot_start: ist("12:00"), slot_state: "Available" }, // M1: listed by the view, does not fit
  ];
  assert.equal(remainingFittingSlots(2, slots, fits), 1);
  // The view's own count (daily limit reached, holds counted) still caps it.
  assert.equal(remainingFittingSlots(0, slots, fits), 0);
  // Only the 12:00 slot left on the day: the day is full for a 60-minute session.
  assert.equal(remainingFittingSlots(1, [slots[2]], fits), 0);
  assert.equal(remainingFittingSlots(3, [], fits), 0);
  assert.equal(remainingFittingSlots(null, slots, fits), 0);
});

/* ----- slot clash: bookings and holds, with the gap after the session ----- */

const INDIVIDUAL = { id: "individual", name: "Individual counselling", duration_minutes: 60, buffer_minutes: 10 };
const booking = (from, to, blockedUntil, extra = {}) => ({
  psychologist_id: PSY,
  status: "Confirmed",
  starts_at: ist(from),
  ends_at: ist(to),
  blocked_until: ist(blockedUntil),
  ...extra,
});
const hold = (id, from, to, blockedUntil, extra = {}) => ({
  id,
  psychologist_id: PSY,
  status: "Tentative",
  proposed_starts_at: ist(from),
  proposed_ends_at: ist(to),
  proposed_blocked_until: ist(blockedUntil),
  ...extra,
});
const clash = (start, { appointments = [], holds = [], service = INDIVIDUAL, ownFollowUpId = "fu-own" } = {}) =>
  followUpSlotClash(start, {
    durationMinutes: service.duration_minutes,
    bufferMinutes: service.buffer_minutes,
    psychologistId: PSY,
    appointments,
    holds,
    ownFollowUpId,
  });

test("a 60 + 10 follow-up must not run its gap into the next booking (the view shows that slot Available)", () => {
  const next = [booking("12:00", "13:00", "13:10")];
  // 11:00 + 60 + 10 = 12:10, into the 12:00 booking.
  assert.deepEqual(clash(ist("11:00"), { appointments: next }), { fits: false, reason: "clash", message: FIT_MESSAGES.clash });
  assert.equal(clash(ist("11:01"), { appointments: next }).reason, "clash");
  // 10:50 holds until 12:00 exactly: touching ends do not overlap.
  assert.deepEqual(clash(ist("10:50"), { appointments: next }), { fits: true });
  // With no gap, 11:00 would end exactly at 12:00 and fit.
  assert.deepEqual(clash(ist("11:00"), { appointments: next, service: { ...INDIVIDUAL, buffer_minutes: 0 } }), { fits: true });
});

test("the booking before holds until its blocked_until (end + its own gap)", () => {
  const before = [booking("10:00", "11:00", "11:10")];
  assert.equal(clash(ist("11:00"), { appointments: before }).reason, "clash");
  assert.equal(clash(ist("11:09"), { appointments: before }).reason, "clash");
  assert.deepEqual(clash(ist("11:10"), { appointments: before }), { fits: true });
  // An existing 50 + 10 booking keeps its own times: it holds until 11:00, so 11:00 is fine.
  assert.deepEqual(clash(ist("11:00"), { appointments: [booking("10:00", "10:50", "11:00", { status: "Scheduled" })] }), { fits: true });
  // A row without blocked_until falls back to its end plus its own buffer.
  const noBlocked = { ...booking("10:00", "11:00", "11:10", { buffer_minutes: 10 }), blocked_until: null };
  assert.equal(clash(ist("11:05"), { appointments: [noBlocked] }).reason, "clash");
  assert.deepEqual(clash(ist("11:10"), { appointments: [noBlocked] }), { fits: true });
});

test("only active bookings of this psychologist count", () => {
  for (const status of ["Cancelled", "Rescheduled", "Completed", "Missed"]) {
    assert.deepEqual(clash(ist("11:00"), { appointments: [booking("11:30", "12:30", "12:40", { status })] }), { fits: true }, status);
  }
  assert.equal(clash(ist("11:00"), { appointments: [booking("11:30", "12:30", "12:40", { status: "Scheduled" })] }).reason, "clash");
  assert.deepEqual(clash(ist("11:00"), { appointments: [booking("11:30", "12:30", "12:40", { psychologist_id: OTHER })] }), { fits: true });
});

test("other follow-ups' holds count; this follow-up's own hold and released holds do not", () => {
  const other = [hold("fu-other", "12:00", "13:00", "13:10")];
  assert.equal(clash(ist("11:00"), { holds: other }).reason, "clash");
  assert.deepEqual(clash(ist("10:50"), { holds: other }), { fits: true });
  assert.equal(clash(ist("11:00"), { holds: [hold("fu-other", "12:00", "13:00", "13:10", { status: "Pending Confirmation" })] }).reason, "clash");
  // Moving this follow-up's own hold is allowed.
  assert.deepEqual(clash(ist("11:30"), { holds: [hold("fu-own", "12:00", "13:00", "13:10")] }), { fits: true });
  // A hold that was released or booked is no longer a hold; another psychologist's hold does not count.
  assert.deepEqual(clash(ist("11:00"), { holds: [hold("fu-x", "12:00", "13:00", "13:10", { status: "Upcoming" })] }), { fits: true });
  assert.deepEqual(clash(ist("11:00"), { holds: [hold("fu-x", "12:00", "13:00", "13:10", { psychologist_id: OTHER })] }), { fits: true });
});

test("the clash check refuses without a service or a valid time", () => {
  assert.equal(followUpSlotClash(ist("11:00"), { durationMinutes: null, psychologistId: PSY }).reason, "noService");
  assert.equal(followUpSlotClash("not a time", { durationMinutes: 60, psychologistId: PSY }).reason, "invalid");
});

test("followUpSlotCheck: nothing is offered until hours, leave, bookings and holds are loaded", () => {
  assert.deepEqual(followUpSlotCheck(ist("10:00"), { service: INDIVIDUAL, psychologistId: PSY, schedule: null }), {
    fits: false,
    reason: "unverified",
    message: FIT_MESSAGES.unverified,
  });
});

test("followUpConfirmCheck: a hold is confirmed only against its own psychologist's schedule", () => {
  const held = { id: "fu-own", psychologist_id: PSY, status: "Pending Confirmation", proposed_starts_at: ist("11:00") };
  const schedule = { periods: [period("10:00", "13:00")], blocks: [], appointments: [], holds: [] };
  const confirm = (followUp, psychologistId, sched = schedule, heldService = INDIVIDUAL) =>
    followUpConfirmCheck(followUp, { heldService, psychologistId, schedule: sched });
  // Its own hold (the same time) does not block it: the database releases it before booking.
  const withOwnHold = { ...schedule, holds: [hold("fu-own", "11:00", "12:00", "12:10")] };
  assert.deepEqual(confirm(held, PSY, withOwnHold), { fits: true });
  // With another psychologist chosen in the dialog, that one's schedule says nothing about the hold.
  const otherSchedule = { ...schedule, periods: [period("10:00", "13:00", { psychologist_id: OTHER })] };
  assert.deepEqual(confirm(held, OTHER, otherSchedule), {
    fits: false,
    reason: "otherPsychologist",
    message: FIT_MESSAGES.otherPsychologist,
  });
  // Back on the hold's psychologist: a booking made meanwhile in its gap is caught, and so are hours and leave.
  assert.equal(confirm(held, PSY, { ...schedule, appointments: [booking("12:05", "13:05", "13:15")] }).reason, "clash");
  assert.equal(confirm(held, PSY, { ...schedule, blocks: [leave("11:30", "12:00")] }).reason, "leave");
  // It is checked with the hold's own service: a 130-minute service from 11:00 runs past 13:00 (120 minutes would end at 13:00 exactly and fit).
  assert.equal(confirm(held, PSY, schedule, { ...INDIVIDUAL, duration_minutes: 130 }).reason, "hours");
  assert.deepEqual(confirm(held, PSY, schedule, { ...INDIVIDUAL, duration_minutes: 120 }), { fits: true });
  // Nothing is confirmed unchecked, or without a held time.
  assert.equal(confirm(held, PSY, null).reason, "unverified");
  assert.equal(confirm({ ...held, proposed_starts_at: null }, PSY).reason, "invalid");
});

test("followUpSlotCheck: working hours and leave first, then bookings and holds", () => {
  const schedule = {
    periods: [period("10:00", "13:00")],
    blocks: [leave("12:30", "13:00")],
    appointments: [booking("10:00", "11:00", "11:10")],
    holds: [hold("fu-other", "11:10", "12:10", "12:20")],
  };
  const check = (hhmm, service = INDIVIDUAL) => followUpSlotCheck(ist(hhmm), { service, psychologistId: PSY, schedule, ownFollowUpId: "fu-own" });
  assert.equal(check("09:30").reason, "hours");
  assert.equal(check("11:40").reason, "leave"); // 11:40-12:40 runs into leave at 12:30
  assert.equal(check("11:00").reason, "clash"); // inside the 10:00 booking's gap
  assert.equal(check("12:15").reason, "hours"); // would end at 13:15, after the hours end
  assert.equal(followUpSlotCheck(ist("10:00"), { service: null, psychologistId: PSY, schedule }).reason, "noService");
  // Free once nothing is in the way.
  const free = { ...schedule, blocks: [], appointments: [], holds: [] };
  assert.deepEqual(followUpSlotCheck(ist("11:00"), { service: INDIVIDUAL, psychologistId: PSY, schedule: free }), { fits: true });
  // The own hold is ignored when it is moved.
  assert.deepEqual(
    followUpSlotCheck(ist("11:30"), { service: INDIVIDUAL, psychologistId: PSY, schedule: { ...free, holds: schedule.holds }, ownFollowUpId: "fu-other" }),
    { fits: true }
  );
});

/* ----- default service ----- */

const SERVICES = [
  { id: "career", name: "Career guidance", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "individual", name: "Individual counselling", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "workshop", name: "Workshop / group session", duration_minutes: 90, buffer_minutes: 15, is_active: false },
];

test("the default service is the earlier session's service, not the first one in the list", () => {
  const result = defaultFollowUpService({ previous_session_id: "s1" }, { status: "ready", serviceId: "individual" }, SERVICES);
  assert.deepEqual(result, { status: "ready", serviceId: "individual", notice: "" });
});

test("a held follow-up keeps its held service", () => {
  assert.equal(defaultFollowUpService({ proposed_service_id: "career", previous_session_id: "s1" }, { status: "ready", serviceId: "individual" }, SERVICES).serviceId, "career");
  const inactive = defaultFollowUpService({ proposed_service_id: "workshop" }, { status: "none" }, SERVICES);
  assert.equal(inactive.serviceId, "");
  assert.match(inactive.notice, /held service \(Workshop \/ group session\) is no longer offered/);
  assert.match(defaultFollowUpService({ proposed_service_id: "gone" }, { status: "none" }, SERVICES).notice, /held service could not be found/);
});

test("nothing is chosen, with a notice, when the earlier session's service is unknown or no longer offered", () => {
  const cases = [
    [{ status: "loading" }, ""],
    [{ status: "error" }, /could not be loaded/],
    [{ status: "missing" }, /earlier session could not be found/],
    [{ status: "none" }, /no earlier session/],
    [{ status: "ready", serviceId: null }, /no booked service/],
    [{ status: "ready", serviceId: "workshop" }, /\(Workshop \/ group session\) is no longer offered/],
    [{ status: "ready", serviceId: "gone" }, /service could not be found/],
  ];
  for (const [origin, notice] of cases) {
    const result = defaultFollowUpService({ previous_session_id: "s1" }, origin, SERVICES);
    assert.equal(result.serviceId, "", origin.status);
    if (notice) assert.match(result.notice, notice, origin.status);
    else assert.equal(result.notice, "");
  }
  assert.equal(defaultFollowUpService({ previous_session_id: "s1" }, { status: "loading" }, SERVICES).status, "loading");
  // No follow-up row at all: also nothing chosen.
  assert.equal(defaultFollowUpService(null, undefined, SERVICES).serviceId, "");
});
