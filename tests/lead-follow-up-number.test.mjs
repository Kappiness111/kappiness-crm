// Unit tests for the Task 1 lead rules in app/lib/leads.js and app/lib/newLead.js: Previous Client status,
// follow-up number, and the required next follow-up date for a new New Lead.
// The database enforces the same rules: supabase/tests/lead_management_task1_test.sql.
// Run with: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLOSED_STATUSES,
  FOLLOW_UP_NUMBER_REQUIRED,
  NEW_LEAD_NEEDS_FOLLOW_UP,
  PREVIOUS_CLIENT_STATUS,
  STATUSES,
  STATUS_TRANSITIONS,
  UNCONFIRMED_STATUSES,
  canConvertLead,
  canMoveStatus,
  followUpNumberChangeText,
  followUpNumberError,
  missingFollowUpNumberMessage,
  needsFollowUpDateOnCreate,
  parseFollowUpNumber,
  statusOptions,
} from "../app/lib/leads.js";
import { newLeadEvents, newLeadFieldErrors, newLeadPayload } from "../app/lib/newLead.js";

const form = (overrides = {}) => ({
  full_name: "Asha",
  phone: "98765 43210",
  email: "",
  source: "Other",
  contact_method: "Call",
  service_interest: "Individual counselling",
  notes: "",
  assigned_staff: "",
  next_follow_up_at: "",
  status: "New Lead",
  assigned_psychologist_id: "",
  separate_client_key: "",
  follow_up_number: "",
  ...overrides,
});

test("Previous Client is one of the eight statuses, open, after Yet to Confirm", () => {
  assert.equal(PREVIOUS_CLIENT_STATUS, "Previous Client");
  assert.deepEqual(STATUSES, [
    "New Lead", "Will Inform", "Interested", "Yet to Confirm", "Previous Client",
    "Confirmed", "Not Interested", "Lost Lead",
  ]);
  assert.equal(UNCONFIRMED_STATUSES.includes("Previous Client"), true);
  assert.equal(CLOSED_STATUSES.includes("Previous Client"), false);
});

test("transitions match the database matrix (enforce_lead_workflow, migration 20261216120000)", () => {
  assert.deepEqual(STATUS_TRANSITIONS["Previous Client"], [
    "Will Inform", "Interested", "Yet to Confirm", "Confirmed", "Not Interested", "Lost Lead",
  ]);
  const into = Object.entries(STATUS_TRANSITIONS).filter(([, next]) => next.includes("Previous Client")).map(([from]) => from);
  assert.deepEqual(into.sort(), ["New Lead", "Will Inform"]);
  // Every transition target is a known status; 28 moves in total, as in the SQL suite.
  const all = Object.values(STATUS_TRANSITIONS).flat();
  assert.equal(all.length, 28);
  assert.equal(all.every((status) => STATUSES.includes(status)), true);
  assert.equal(canMoveStatus("Interested", "Previous Client"), false);
  assert.equal(canMoveStatus("Previous Client", "New Lead"), false);
  assert.equal(canConvertLead("Previous Client"), true);
  assert.deepEqual(statusOptions("Previous Client"), [
    "Will Inform", "Interested", "Yet to Confirm", "Previous Client", "Confirmed", "Not Interested", "Lost Lead",
  ]);
});

test("follow-up number: required only for Previous Client, whole number 0..999", () => {
  assert.equal(followUpNumberError("", "Previous Client"), FOLLOW_UP_NUMBER_REQUIRED);
  assert.equal(followUpNumberError(null, "Previous Client"), FOLLOW_UP_NUMBER_REQUIRED);
  assert.equal(followUpNumberError("  ", "Previous Client"), FOLLOW_UP_NUMBER_REQUIRED);
  assert.equal(followUpNumberError("0", "Previous Client"), "");
  assert.equal(followUpNumberError(999, "Previous Client"), "");
  assert.match(followUpNumberError("1000", "Previous Client"), /0 to 999/);
  for (const bad of ["-1", "2.5", "1e2", "abc"]) {
    assert.notEqual(followUpNumberError(bad, "Previous Client"), "", bad);
  }
  assert.equal(followUpNumberError(" 3 ", "Previous Client"), "");
  assert.equal(followUpNumberError("", "Will Inform"), "");
  assert.equal(followUpNumberError("abc", "New Lead"), "");
  assert.equal(parseFollowUpNumber(" 7 "), 7);
  assert.equal(parseFollowUpNumber(""), null);
  assert.equal(parseFollowUpNumber(null), null);
  assert.equal(parseFollowUpNumber(4), 4);
});

test("follow-up number history text", () => {
  assert.equal(followUpNumberChangeText("", "3"), "Follow-up number set to 3");
  assert.equal(followUpNumberChangeText("3", "5"), "Follow-up number changed from 3 to 5");
  assert.equal(followUpNumberChangeText(3, "3"), "");
});

test("page-level check before saving: Previous Client needs its number", () => {
  const contacted = { status: "Will Inform", follow_up_number: null };
  assert.equal(missingFollowUpNumberMessage(contacted, { status: "Previous Client" }), FOLLOW_UP_NUMBER_REQUIRED);
  assert.equal(missingFollowUpNumberMessage(contacted, { status: "Previous Client", follow_up_number: "2" }), "");
  const previous = { status: "Previous Client", follow_up_number: 4 };
  assert.equal(missingFollowUpNumberMessage(previous, { notes: "x" }), "");
  assert.equal(missingFollowUpNumberMessage(previous, { follow_up_number: "" }), FOLLOW_UP_NUMBER_REQUIRED);
  assert.equal(missingFollowUpNumberMessage(previous, { status: "Interested" }), "");
});

test("a new New Lead needs its next follow-up date; other starting statuses do not", () => {
  assert.equal(needsFollowUpDateOnCreate("New Lead"), true);
  assert.equal(needsFollowUpDateOnCreate(undefined), true); // the default status
  assert.equal(newLeadFieldErrors(form()).next_follow_up_at, NEW_LEAD_NEEDS_FOLLOW_UP);
  assert.equal(newLeadFieldErrors(form({ next_follow_up_at: "2026-12-20T10:00" })).next_follow_up_at, undefined);
  for (const status of STATUSES.filter((item) => item !== "New Lead")) {
    assert.equal(newLeadFieldErrors(form({ status, follow_up_number: "1" })).next_follow_up_at, undefined, status);
  }
});

test("a new Previous Client needs its follow-up number, which is saved as an integer", () => {
  assert.equal(newLeadFieldErrors(form({ status: "Previous Client" })).follow_up_number, FOLLOW_UP_NUMBER_REQUIRED);
  assert.deepEqual(newLeadFieldErrors(form({ status: "Previous Client", follow_up_number: "0" })), {});
  const payload = newLeadPayload(form({ status: "Previous Client", follow_up_number: " 12 " }), "id-1");
  assert.equal(payload.follow_up_number, 12);
  assert.equal(payload.next_follow_up_at, null);
});

test("other statuses never send a follow-up number, even if one was typed before switching", () => {
  for (const status of STATUSES.filter((item) => item !== "Previous Client")) {
    const payload = newLeadPayload(form({ status, follow_up_number: "5", next_follow_up_at: "2026-12-20T10:00" }), "id-2");
    assert.equal("follow_up_number" in payload, false, status);
    assert.equal(newLeadFieldErrors(form({ status, follow_up_number: "abc" })).follow_up_number, undefined, status);
  }
});

test("the creation history of a Previous Client lead names the status and the number", () => {
  const [created] = newLeadEvents({ source: "Other", status: "Previous Client", follow_up_number: 0 });
  assert.equal(created.text, "Lead created from Other as Previous Client. Follow-ups already taken: 0");
  const [plain] = newLeadEvents({ source: "Other", status: "Will Inform" });
  assert.equal(plain.text, "Lead created from Other");
});
