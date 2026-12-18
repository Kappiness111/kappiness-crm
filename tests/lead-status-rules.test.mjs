import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUSES,
  STATUS_TRANSITIONS,
  FOLLOW_UP_NUMBER_REQUIRED,
  followUpNumberError,
  needsFollowUpDateOnCreate,
  parseFollowUpNumber,
} from "../app/lib/leads.js";
import { lowSessionDays, countSessions, MIN_SESSIONS_PER_DAY } from "../app/lib/sessionTarget.js";

// The nine statuses production accepts (leads_status_check, 20261216120000_lead_previous_client_follow_up_number).
test("lead statuses: the production list, with Previous Client", () => {
  assert.deepEqual(STATUSES, [
    "New Lead",
    "Previous Client",
    "Contacted",
    "Interested",
    "Follow-up Required",
    "Awaiting Confirmation",
    "Confirmed",
    "Not Interested",
    "Lost Lead",
  ]);
  for (const renamed of ["Will Inform", "Yet to Confirm"]) assert.equal(STATUSES.includes(renamed), false);
  for (const status of STATUSES) {
    for (const next of STATUS_TRANSITIONS[status]) assert.ok(STATUSES.includes(next), `${status} -> ${next}`);
  }
  assert.ok(STATUS_TRANSITIONS["Previous Client"].includes("Confirmed"));
});

test("a lead created as New Lead needs its next follow-up; other starting statuses do not", () => {
  assert.equal(needsFollowUpDateOnCreate("New Lead"), true);
  for (const status of STATUSES.filter((s) => s !== "New Lead")) assert.equal(needsFollowUpDateOnCreate(status), false, status);
});

test("previous clients need the number of follow-ups already taken, 0 to 999", () => {
  assert.equal(followUpNumberError("", "Previous Client"), FOLLOW_UP_NUMBER_REQUIRED);
  assert.equal(followUpNumberError("0", "Previous Client"), "");
  assert.notEqual(followUpNumberError("2.5", "Previous Client"), "");
  assert.match(followUpNumberError("1000", "Previous Client"), /0 to 999/);
  assert.equal(followUpNumberError(" 3 ", "Previous Client"), "");
  assert.equal(followUpNumberError("", "New Lead"), "");
  assert.equal(parseFollowUpNumber("3"), 3);
  assert.equal(parseFollowUpNumber("0"), 0);
  assert.equal(parseFollowUpNumber(""), null);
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
