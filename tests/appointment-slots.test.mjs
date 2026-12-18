// Unit tests for the slot generator (app/lib/appointmentSlots.js) with Individual counselling at
// 60 minutes and no gap (Task 2). The database checks are in supabase/tests/individual_counselling_60_test.sql.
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
const INDIVIDUAL = { psychologistId: PSY, now: NOW, durationMinutes: 60, bufferMinutes: 0 };

const SERVICES = [
  { id: "career", name: "Career guidance", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "child", name: "Child & adolescent counselling", duration_minutes: 60, buffer_minutes: 10, is_active: true },
  { id: "couples", name: "Couples counselling", duration_minutes: 120, buffer_minutes: 10, is_active: true },
  { id: "individual", name: "Individual counselling", duration_minutes: 60, buffer_minutes: 0, is_active: true },
  { id: "workshop", name: "Workshop", duration_minutes: 30, buffer_minutes: 0, is_active: false },
];

test("1. 60 + 0 fills 10:00-13:00 with back-to-back 60-minute slots", () => {
  const slots = slotsForDay([period("10:00", "13:00")], DAY, [], INDIVIDUAL);
  assert.deepEqual(slots.map((slot) => hhmm(slot.start)), ["10:00", "11:00", "12:00"]);
  assert.deepEqual(slots.map((slot) => hhmm(slot.end)), ["11:00", "12:00", "13:00"]);
  assert.ok(slots.every((slot) => slot.free && slot.state === "available"));
});

test("2. a 60 + 0 booking at 10:00 takes only its own slot; 11:00 is free straight after", () => {
  const slots = slotsForDay([period("10:00", "13:00")], DAY, [appt("a1", at(10), 60, 0)], INDIVIDUAL);
  assert.deepEqual(slots.map((slot) => [hhmm(slot.start), slot.state]), [["10:00", "booked"], ["11:00", "available"], ["12:00", "available"]]);
});

test("3. an existing 50 + 10 booking keeps its own times and still leaves 11:00 free", () => {
  const legacy = appt("legacy", at(10), 50, 10, "Scheduled");
  assert.equal(new Date(legacy.blocked_until).getTime(), at(11).getTime());
  const slots = slotsForDay([period("10:00", "13:00")], DAY, [legacy], INDIVIDUAL);
  assert.deepEqual(slots.map((slot) => [hhmm(slot.start), slot.state]), [["10:00", "tentative"], ["11:00", "available"], ["12:00", "available"]]);
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [legacy], "11:00", INDIVIDUAL).error, "");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [legacy], "10:55", INDIVIDUAL).error, "Clashes with another booking.");
});

test("4. the whole 60 minutes must fit in working hours: no 12:00 slot when hours end at 12:50", () => {
  const periods = [period("10:00", "12:50")];
  assert.deepEqual(slotsForDay(periods, DAY, [], INDIVIDUAL).map((slot) => hhmm(slot.start)), ["10:00", "11:00"]);
  // The old 50 + 10 fitted a 12:00 session; the change to 60 + 0 is what removes it.
  const old = slotsForDay(periods, DAY, [], { ...INDIVIDUAL, durationMinutes: 50, bufferMinutes: 10 });
  assert.deepEqual(old.map((slot) => hhmm(slot.start)), ["10:00", "11:00", "12:00"]);
  assert.match(checkCustomTime(periods, DAY, [], "12:00", INDIVIDUAL).error, /Outside working hours for a 60-minute session/);
});

test("5. custom time: 11:00 right after a 10:00 60 + 0 booking is fine, 10:59 clashes", () => {
  const booked = [appt("a1", at(10), 60, 0)];
  const ok = checkCustomTime([period("10:00", "13:00")], DAY, booked, "11:00", INDIVIDUAL);
  assert.equal(ok.error, "");
  assert.equal(hhmm(ok.slot.start), "11:00");
  assert.equal(hhmm(ok.slot.end), "12:00");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, booked, "10:59", INDIVIDUAL).error, "Clashes with another booking.");
  // A new 60 + 0 session may end exactly when the next booking starts.
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [appt("a2", at(12), 60, 0)], "11:00", INDIVIDUAL).error, "");
});

test("6. other services keep their gap: Career guidance 60 + 10 at 10:00 holds until 11:10", () => {
  const career = appt("c1", at(10), 60, 10);
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [career], "11:00", INDIVIDUAL).error, "Clashes with another booking.");
  assert.equal(checkCustomTime([period("10:00", "13:00")], DAY, [career], "11:10", INDIVIDUAL).error, "");
  // Booking Career guidance itself still steps 70 minutes and keeps the gap before the next slot.
  const careerSlots = slotsForDay([period("10:00", "13:00")], DAY, [], { ...INDIVIDUAL, bufferMinutes: 10 });
  assert.deepEqual(careerSlots.map((slot) => hhmm(slot.start)), ["10:00", "11:10"]);
});

test("7. slotServiceFor picks Individual counselling (60 + 0) over the 60 + 10 services, whatever the order", () => {
  assert.equal(slotServiceFor(SERVICES).id, "individual");
  assert.equal(slotServiceFor([...SERVICES].reverse()).id, "individual");
  assert.equal(slotServiceFor(SERVICES.slice(0, 3)).id, "career"); // 60 + 10 ties broken by name
  // Before the migration (50 + 10) the grid is still 60 minutes, so shipping the helper first changes nothing.
  const before = SERVICES.map((item) => (item.id === "individual" ? { ...item, duration_minutes: 50, buffer_minutes: 10 } : item));
  assert.equal(slotServiceFor(before).id, "individual");
  // Inactive services are ignored; services without is_active (already filtered lists) are kept.
  assert.equal(slotServiceFor(SERVICES.filter((item) => item.id === "workshop")), null);
  assert.equal(slotServiceFor([{ id: "x", name: "X", duration_minutes: 45, buffer_minutes: 15 }]).id, "x");
  assert.equal(slotServiceFor([]), null);
  assert.equal(slotServiceFor(undefined), null);
});
