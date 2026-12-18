import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUSES,
  STATUS_TRANSITIONS,
  followUpNumberError,
  followUpNumberValue,
  needsNextFollowUp,
} from "../app/lib/leads.js";
import { lowSessionDays, countSessions, MIN_SESSIONS_PER_DAY } from "../app/lib/sessionTarget.js";

test("lead statuses: renamed, Follow-up Required removed, Previous Client added", () => {
  assert.deepEqual(STATUSES, [
    "New Lead",
    "Will Inform",
    "Interested",
    "Yet to Confirm",
    "Previous Client",
    "Confirmed",
    "Not Interested",
    "Lost Lead",
  ]);
  for (const old of ["Contacted", "Awaiting Confirmation", "Follow-up Required"]) assert.equal(STATUSES.includes(old), false);
  for (const status of STATUSES) {
    for (const next of STATUS_TRANSITIONS[status]) assert.ok(STATUSES.includes(next), `${status} -> ${next}`);
  }
  assert.ok(STATUS_TRANSITIONS["Previous Client"].includes("Confirmed"));
});

test("a New Lead needs its next follow-up; other statuses do not", () => {
  assert.equal(needsNextFollowUp("New Lead"), true);
  for (const status of STATUSES.filter((s) => s !== "New Lead")) assert.equal(needsNextFollowUp(status), false, status);
});

test("previous clients need a follow-up number from 1 to 999", () => {
  assert.equal(followUpNumberError("Previous Client", ""), "Enter the follow-up number.");
  assert.match(followUpNumberError("Previous Client", "0"), /1 to 999/);
  assert.match(followUpNumberError("Previous Client", "2.5"), /1 to 999/);
  assert.match(followUpNumberError("Previous Client", "1000"), /1 to 999/);
  assert.equal(followUpNumberError("Previous Client", " 3 "), "");
  assert.equal(followUpNumberError("New Lead", ""), "");
  assert.equal(followUpNumberValue("Previous Client", "3"), 3);
  assert.equal(followUpNumberValue("Will Inform", "3"), null);
});

test("fewer than 4 sessions on a working day is flagged", () => {
  assert.equal(MIN_SESSIONS_PER_DAY, 4);
  const day = (id, booked, extra = {}) => ({ psychologist: { id, name: id }, working: true, onLeave: false, booked, ...extra });
  const low = lowSessionDays([day("a", 4), day("b", 1), day("c", 0, { working: false }), day("d", 2, { onLeave: true }), day("e", 3)]);
  assert.deepEqual(low.map((item) => [item.id, item.booked]), [["b", 1], ["e", 3]]);
  assert.equal(
    countSessions([{ status: "Scheduled" }, { status: "Cancelled" }, { status: "Completed" }, { status: "Rescheduled" }, { status: "Missed" }]),
    3
  );
});
