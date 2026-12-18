// Unit tests for the slot generator (app/lib/appointmentSlots.js) with Individual counselling at 60 minutes plus a
// 10-minute gap (60 + 10), as production has it. The database checks are in
// supabase/tests/individual_counselling_60_test.sql.
// Run with: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCustomTime, slotServiceFor, slotsForDay } from "../app/lib/appointmentSlots.js";

// Monday 4 January 2027, local time, so the tests do not depend on the computer's time zone.
const DAY = new Date(2027, 0, 4);
const NOW = new Date(2027, 0, 1, 9, 0);
const PSY = "psy-1";
const at = (hour, minute = 0) => new Date(2027, 0, 4, hour, minute);
const hhmm = (date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
const period = (start, end) => ({ id: `p-${start}`, psychologist_id: PSY, day_of_week: 1, start_time: start, end_time: end, is_active: true });
const appt = (id, start, minutes, buffer, status = "Confirmed") => {
  const ends = new Date(start.getTime() + minutes * 60000);
  return {
    id,
    psychologist_id: PSY,
    status,
    starts_at: start.toISOString(),
    ends_at: ends.toISOString(),
    buffer_minutes: buffer,
    blocked_until: new Date(ends.getTime() + buffer * 60000).toISOString(),
  };
};
const INDIVIDUAL = { psychologistId: PSY, now: NOW, durationMinutes: 60, bufferMinutes: 10 };

const SERVICES = [
  { id: "career", name: "Career guidance", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "child", name: "Child & adolescent counselling", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "couples", name: "Couples counselling", duration_minutes: 120, buffer_minutes: 10, is_active: true },
  { id: "individual", name: "Individual counselling", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "workshop", name: "Workshop", duration_minutes: 30, buffer_minutes: 0, is_active: false },
];

test("1. 60 + 10 fills 10:00-13:00 with 60-minute slots 70 minutes apart", () => {
  const slots = slotsForDay([period("10:00", "13:00")], DAY, [], INDIVIDUAL);
  assert.deepEqual(slots.map((slot) => hhmm(slot.start)), ["10:00", "11:10"]);
  assert.deepEqual(slots.map((slot) => hhmm(slot.end)), ["11:00", "12:10"]);
  assert.ok(slots.every((slot) => slot.free && slot.state === "available"));
});

test("2. a 60 + 10 booking at 10:00 holds until 11:10; the next slot starts at 11:10", () => {
  const booking = appt("a1", at(10), 60, 10);
  assert.equal(new Date(booking.blocked_until).getTime(), at(11, 10).getTime());
  const slots = slotsForDay([period("10:00", "13:00")], DAY, [booking], INDIVIDUAL);
  assert.deepEqual(slots.map((slot) => [hhmm(slot.start), slot.state]), [["10:00", "booked"], ["11:10", "available"]]);
});

test("3. an existing 50 + 10 booking keeps its own times; 11:00 is free after it, 10:55 is not", () => {
  const legacy = appt("legacy", at(10), 50, 10, "Scheduled");
  assert.equal(new Date(legacy.blocked_until).getTime(), at(11).getTime());
  const slots = slotsForDay([period("10:00", "13:00")], DAY, [legacy], INDIVIDUAL);
  assert.deepEqual(slots.map((slot) => [hhmm(slot.start), slot.state]), [["10:00", "tentative"], ["11:10", "available"]]);
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [legacy], "11:00", INDIVIDUAL).error, "");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [legacy], "10:55", INDIVIDUAL).error, "Clashes with another booking.");
});

test("4. the whole 60 minutes must fit in working hours (the gap may run past the end): hours ending 12:50", () => {
  const periods = [period("10:00", "12:50")];
  assert.deepEqual(slotsForDay(periods, DAY, [], INDIVIDUAL).map((slot) => hhmm(slot.start)), ["10:00", "11:10"]);
  // The old 50 + 10 fitted three sessions, the last at 12:00.
  const old = slotsForDay(periods, DAY, [], { ...INDIVIDUAL, durationMinutes: 50, bufferMinutes: 10 });
  assert.deepEqual(old.map((slot) => hhmm(slot.start)), ["10:00", "11:00", "12:00"]);
  assert.match(checkCustomTime(periods, DAY, [], "12:00", INDIVIDUAL).error, /Outside working hours for a 60-minute session/);
  // 11:50 ends at 12:50 exactly; its gap after the end of the day does not matter (as in the database).
  assert.equal(checkCustomTime(periods, DAY, [], "11:50", INDIVIDUAL).error, "");
});

test("5. custom time: the gap must clear the booking before and the booking after", () => {
  const before = [appt("a1", at(10), 60, 10)];
  const ok = checkCustomTime([period("10:00", "13:00")], DAY, before, "11:10", INDIVIDUAL);
  assert.equal(ok.error, "");
  assert.equal(hhmm(ok.slot.start), "11:10");
  assert.equal(hhmm(ok.slot.end), "12:10");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, before, "11:00", INDIVIDUAL).error, "Clashes with another booking.");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, before, "11:09", INDIVIDUAL).error, "Clashes with another booking.");
  // A booking at 12:00: 11:00 would hold until 12:10, into it; 10:50 holds until 12:00 exactly, which is fine.
  const after = [appt("a2", at(12), 60, 10)];
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, after, "11:00", INDIVIDUAL).error, "Clashes with another booking.");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, after, "10:50", INDIVIDUAL).error, "");
});

test("6. other services keep their own stored gap: Couples counselling 120 + 10 at 10:00 holds until 12:10", () => {
  const couples = appt("c1", at(10), 120, 10);
  assert.equal(checkCustomTime([period("10:00", "15:00")], DAY, [couples], "12:00", INDIVIDUAL).error, "Clashes with another booking.");
  assert.equal(checkCustomTime([period("10:00", "15:00")], DAY, [couples], "12:10", INDIVIDUAL).error, "");
  // Booking Couples counselling itself steps 130 minutes.
  const couplesSlots = slotsForDay([period("10:00", "15:00")], DAY, [], { ...INDIVIDUAL, durationMinutes: 120 });
  assert.deepEqual(couplesSlots.map((slot) => hhmm(slot.start)), ["10:00", "12:10"]);
});

test("7. slotServiceFor: the 60 + 10 services tie, so the name decides, whatever the order", () => {
  assert.equal(slotServiceFor(SERVICES).id, "career");
  assert.equal(slotServiceFor([...SERVICES].reverse()).id, "career");
  assert.equal(slotServiceFor(SERVICES.filter((item) => item.id !== "career")).id, "child");
  const chosen = slotServiceFor(SERVICES);
  assert.equal(Number(chosen.duration_minutes) + Number(chosen.buffer_minutes), 70);
  // Back when Individual counselling was 50 + 10 it was the shortest, so the grid stepped every 60 minutes.
  const before = SERVICES.map((item) => (item.id === "individual" ? { ...item, duration_minutes: 50, buffer_minutes: 10 } : item));
  assert.equal(slotServiceFor(before).id, "individual");
  // A shorter session plus gap still wins; ties on the total go to the smaller gap.
  assert.equal(slotServiceFor([...SERVICES, { id: "short", name: "Short", duration_minutes: 45, buffer_minutes: 15 }]).id, "short");
  assert.equal(slotServiceFor([{ id: "x", name: "X", duration_minutes: 60, buffer_minutes: 10 }, { id: "y", name: "Y", duration_minutes: 70, buffer_minutes: 0 }]).id, "y");
  // Inactive services are ignored; services without is_active (already filtered lists) are kept.
  assert.equal(slotServiceFor(SERVICES.filter((item) => item.id === "workshop")), null);
  assert.equal(slotServiceFor([{ id: "x", name: "X", duration_minutes: 45, buffer_minutes: 15 }]).id, "x");
  assert.equal(slotServiceFor([]), null);
  assert.equal(slotServiceFor(undefined), null);
});
