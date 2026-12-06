// Reminder display rule (app/lib/reminderDue.js): past appointments never ask staff to send a reminder.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { filterRemindersToSend, isReminderDue, isReminderPastAppointment } from "../app/lib/reminderDue.js";

const now = new Date("2026-12-05T10:00:00Z");
const at = (iso) => new Date(iso).toISOString();
const pending = (dueIso) => ({ delivery_status: "Pending", due_at: at(dueIso) });
const appt = (status, startIso) => ({ status, starts_at: at(startIso) });

test("without an appointment the old rule applies: Pending and due time passed", () => {
  assert.equal(isReminderDue(pending("2026-12-05T09:00:00Z"), now), true);
  assert.equal(isReminderDue(pending("2026-12-05T11:00:00Z"), now), false);
  assert.equal(isReminderDue({ ...pending("2026-12-05T09:00:00Z"), delivery_status: "Sent" }, now), false);
  assert.equal(isReminderDue(null, now), false);
});

test("due while the appointment is active and has not started", () => {
  assert.equal(isReminderDue(pending("2026-12-05T09:00:00Z"), now, appt("Scheduled", "2026-12-05T12:00:00Z")), true);
  assert.equal(isReminderDue(pending("2026-12-05T09:00:00Z"), now, appt("Confirmed", "2026-12-06T08:00:00Z")), true);
});

test("not due once the appointment has started, even if never recorded", () => {
  const r = pending("2026-12-04T08:00:00Z");
  assert.equal(isReminderDue(r, now, appt("Scheduled", "2026-12-05T10:00:00Z")), false); // starts exactly now
  assert.equal(isReminderDue(r, now, appt("Scheduled", "2026-12-04T10:00:00Z")), false);
  assert.equal(isReminderPastAppointment(r, now, appt("Scheduled", "2026-12-04T10:00:00Z")), true);
});

test("not due for inactive appointments", () => {
  for (const status of ["Completed", "Missed", "Cancelled", "Rescheduled"]) {
    assert.equal(isReminderDue(pending("2026-12-05T09:00:00Z"), now, appt(status, "2026-12-06T10:00:00Z")), false, status);
  }
});

test("past-appointment flag is only for Pending reminders with a known appointment", () => {
  assert.equal(isReminderPastAppointment(pending("2026-12-05T09:00:00Z"), now, appt("Scheduled", "2026-12-05T12:00:00Z")), false);
  assert.equal(isReminderPastAppointment({ delivery_status: "Sent", due_at: at("2026-12-04T09:00:00Z") }, now, appt("Scheduled", "2026-12-04T10:00:00Z")), false);
  assert.equal(isReminderPastAppointment(pending("2026-12-04T09:00:00Z"), now, null), false);
});

test("the rule never mutates the reminder", () => {
  const r = Object.freeze(pending("2026-12-04T09:00:00Z"));
  const a = Object.freeze(appt("Scheduled", "2026-12-04T10:00:00Z"));
  isReminderDue(r, now, a);
  isReminderPastAppointment(r, now, a);
  assert.equal(r.delivery_status, "Pending");
});

test("filterRemindersToSend keeps only sendable rows", () => {
  const rows = [
    { id: 1, ...pending("2026-12-05T09:00:00Z"), appointment: appt("Scheduled", "2026-12-05T12:00:00Z") },
    { id: 2, ...pending("2026-12-04T09:00:00Z"), appointment: appt("Scheduled", "2026-12-04T10:00:00Z") },
    { id: 3, ...pending("2026-12-05T09:00:00Z"), appointment: appt("Cancelled", "2026-12-05T12:00:00Z") },
    { id: 4, ...pending("2026-12-05T09:00:00Z"), appointment: null },
    { id: 5, ...pending("2026-12-05T11:00:00Z"), appointment: appt("Confirmed", "2026-12-05T12:00:00Z") },
  ];
  assert.deepEqual(filterRemindersToSend(rows, now).map((r) => r.id), [1]);
});
