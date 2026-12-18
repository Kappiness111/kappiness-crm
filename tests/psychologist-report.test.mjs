// Psychologist report (app/lib/psychologistReport.js): clinic-time weeks and months, sessions per clinic day and the
// below-four rule (working days up to today only, zero included). Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { clinicDayLabel, reportDays, reportPeriod, sessionsPerClinicDay } from "../app/lib/psychologistReport.js";

const P = "psych-1";
// Monday to Friday, 09:00-17:00; Saturday and Sunday off.
const availability = [1, 2, 3, 4, 5].map((day) => ({ psychologist_id: P, day_of_week: day, start_time: "09:00", end_time: "17:00", is_active: true }));
const schedule = (blocks = []) => ({ availability, blocks, slotMinutes: 60, bufferMinutes: 10 });
const at = (iso, status = "Scheduled") => ({ psychologist_id: P, status, starts_at: new Date(iso).toISOString() });
const rowsFor = (days) => Object.fromEntries(days.map((d) => [d.day, d]));
// Friday 18 Dec 2026, 15:00 IST.
const NOW = new Date("2026-12-18T15:00:00+05:30");

test("week: Monday to Sunday in clinic time, with previous and next", () => {
  const week = reportPeriod("week", 0, NOW);
  assert.equal(week.firstDay, "2026-12-14");
  assert.equal(week.lastDay, "2026-12-20");
  assert.equal(week.start.toISOString(), "2026-12-13T18:30:00.000Z"); // Mon 00:00 IST
  assert.equal(week.end.toISOString(), "2026-12-20T18:30:00.000Z"); // next Mon 00:00 IST
  assert.equal(week.label, "14 Dec – 20 Dec 2026");
  assert.equal(reportPeriod("week", -1, NOW).firstDay, "2026-12-07");
  assert.equal(reportPeriod("week", 2, NOW).firstDay, "2026-12-28");
  // Sunday 23:30 UTC is already Monday in the clinic: a new week.
  assert.equal(reportPeriod("week", 0, new Date("2026-12-20T19:00:00Z")).firstDay, "2026-12-21");
  // Monday 04:00 IST is still Sunday in UTC: the week is the clinic's.
  assert.equal(reportPeriod("week", 0, new Date("2026-12-14T04:00:00+05:30")).firstDay, "2026-12-14");
});

test("month: the clinic calendar month, across a year end", () => {
  const month = reportPeriod("month", 0, NOW);
  assert.deepEqual([month.firstDay, month.lastDay, month.label], ["2026-12-01", "2026-12-31", "December 2026"]);
  assert.equal(month.start.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(month.end.toISOString(), "2026-12-31T18:30:00.000Z");
  assert.deepEqual([reportPeriod("month", 1, NOW).firstDay, reportPeriod("month", 1, NOW).lastDay], ["2027-01-01", "2027-01-31"]);
  assert.equal(reportPeriod("month", -10, NOW).lastDay, "2026-02-28");
  // 31 Dec 20:00 UTC is 1 Jan in the clinic.
  assert.equal(reportPeriod("month", 0, new Date("2026-12-31T20:00:00Z")).firstDay, "2027-01-01");
  assert.deepEqual(reportPeriod("all", 0, NOW), { start: null, end: null, firstDay: null, lastDay: null, label: "All time" });
});

test("sessions are grouped by clinic day, not UTC day", () => {
  const counts = sessionsPerClinicDay([
    at("2026-12-15T00:30:00+05:30"), // 14 Dec 19:00 UTC, but 15 Dec in the clinic
    at("2026-12-15T23:59:00+05:30"),
    at("2026-12-16T00:00:00+05:30"),
  ]);
  assert.deepEqual(counts, { "2026-12-15": 2, "2026-12-16": 1 });
});

test("Scheduled, Confirmed, Completed and Missed count; Cancelled and Rescheduled do not", () => {
  const day = "2026-12-15T10:00:00+05:30";
  const counts = sessionsPerClinicDay(
    ["Scheduled", "Confirmed", "Completed", "Missed", "Cancelled", "Rescheduled"].map((status) => at(day, status))
  );
  assert.deepEqual(counts, { "2026-12-15": 4 });
});

test("below four: 3 is flagged, 4 is not; zero on a working day is flagged", () => {
  const appointments = [
    ...[10, 11, 12].map((h) => at(`2026-12-14T${h}:00:00+05:30`)), // Mon: 3
    ...[10, 11, 12, 13].map((h) => at(`2026-12-15T${h}:00:00+05:30`)), // Tue: 4
    // Wed: none; Thu: 3 booked + 2 cancelled; Fri (today): 1
    ...[10, 11, 12].map((h) => at(`2026-12-17T${h}:00:00+05:30`, "Completed")),
    ...[13, 14].map((h) => at(`2026-12-17T${h}:00:00+05:30`, "Cancelled")),
    at("2026-12-18T10:00:00+05:30", "Missed"),
  ];
  const week = reportPeriod("week", 0, NOW);
  const rows = rowsFor(reportDays({ psychologistId: P, appointments, schedule: schedule(), firstDay: week.firstDay, lastDay: week.lastDay, now: NOW }));
  assert.deepEqual(
    Object.values(rows).map((d) => [d.day, d.count, d.below]),
    [
      ["2026-12-14", 3, true],
      ["2026-12-15", 4, false],
      ["2026-12-16", 0, true],
      ["2026-12-17", 3, true],
      ["2026-12-18", 1, true], // today is evaluated
      ["2026-12-19", 0, false], // future (and a day off)
      ["2026-12-20", 0, false],
    ]
  );
});

test("future days are never flagged, even on a working day with no sessions", () => {
  const next = reportPeriod("week", 1, NOW);
  const rows = reportDays({ psychologistId: P, appointments: [], schedule: schedule(), firstDay: next.firstDay, lastDay: next.lastDay, now: NOW });
  assert.equal(rows.length, 7);
  assert.ok(rows.every((d) => d.future && !d.below));
  assert.equal(rows[0].working, true); // Monday is a working day, but it has not happened yet
});

test("non-working days, full-day leave and other psychologists' hours are not flagged", () => {
  const sat = "2026-12-12";
  const blocks = [
    // Wednesday 9 Dec on leave all day
    { psychologist_id: P, starts_at: new Date("2026-12-09T00:00:00+05:30").toISOString(), ends_at: new Date("2026-12-10T00:00:00+05:30").toISOString() },
    // Thursday 10 Dec: only the morning blocked, still a working day
    { psychologist_id: P, starts_at: new Date("2026-12-10T09:00:00+05:30").toISOString(), ends_at: new Date("2026-12-10T12:00:00+05:30").toISOString() },
    // Another psychologist's leave on Friday 11 Dec does not matter
    { psychologist_id: "other", starts_at: new Date("2026-12-11T00:00:00+05:30").toISOString(), ends_at: new Date("2026-12-12T00:00:00+05:30").toISOString() },
  ];
  const rows = rowsFor(reportDays({ psychologistId: P, appointments: [], schedule: schedule(blocks), firstDay: "2026-12-07", lastDay: "2026-12-13", now: NOW }));
  assert.deepEqual([rows[sat].working, rows[sat].below], [false, false]);
  assert.deepEqual([rows["2026-12-09"].onLeave, rows["2026-12-09"].below], [true, false]);
  assert.deepEqual([rows["2026-12-10"].onLeave, rows["2026-12-10"].below], [false, true]);
  assert.deepEqual([rows["2026-12-11"].onLeave, rows["2026-12-11"].below], [false, true]);
  // Inactive hours do not make a working day.
  const inactive = availability.map((row) => ({ ...row, is_active: false }));
  const off = reportDays({ psychologistId: P, schedule: { ...schedule(), availability: inactive }, firstDay: "2026-12-07", lastDay: "2026-12-07", now: NOW });
  assert.deepEqual([off[0].working, off[0].below], [false, false]);
});

test("without working hours nothing is flagged; all time runs from the first session to today", () => {
  const appointments = [at("2026-12-16T10:00:00+05:30"), at("2026-12-25T10:00:00+05:30")];
  const unknown = reportDays({ psychologistId: P, appointments, schedule: null, firstDay: "2026-12-14", lastDay: "2026-12-20", now: NOW });
  assert.ok(unknown.every((d) => d.working === null && !d.below));
  const all = reportDays({ psychologistId: P, appointments, schedule: schedule(), now: NOW });
  assert.deepEqual([all[0].day, all.at(-1).day, all.filter((d) => d.below).map((d) => d.day)], ["2026-12-16", "2026-12-18", ["2026-12-16", "2026-12-17", "2026-12-18"]]);
  assert.deepEqual(reportDays({ psychologistId: P, appointments: [], schedule: schedule(), now: NOW }).map((d) => d.day), ["2026-12-18"]);
});

test("day labels are the clinic day", () => {
  assert.equal(clinicDayLabel("2026-12-14"), "Mon 14 Dec");
});
