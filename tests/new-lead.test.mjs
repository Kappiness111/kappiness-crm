// Unit tests for the Add Lead rules (app/lib/newLead.js): starting status, Confirmed checks, payload, errors, history.
// Saving and retrying are covered by tests/lead-saver.test.mjs.
// The database side is covered by supabase/tests/direct_confirmed_lead_test.sql. Run with:  node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIRM_NEEDS_PSYCHOLOGIST, DEFAULT_STATUS, STATUS_TRANSITIONS } from "../app/lib/leads.js";
import {
  CONFIRM_NEEDS_ACTIVE_PSYCHOLOGIST,
  CONFIRM_NEEDS_CLIENT_CHOICE,
  INITIAL_STATUSES,
  clientsWithPhone,
  confirmedLeadErrors,
  isAlreadySaved,
  isRejected,
  matchKey,
  newLeadEvents,
  newLeadPayload,
} from "../app/lib/newLead.js";

const psychologists = [
  { id: "p-active", name: "Active", active: true },
  { id: "p-off", name: "Off", active: false },
];
const clients = [
  { id: "c2", phone: "+91 98765-43210" },
  { id: "c1", phone: "anything", phone_normalized: "+919876543210" },
  { id: "c3", phone: "+44 98765 43210" },
];
const form = (overrides = {}) => ({
  full_name: "Asha",
  phone: "98765 43210",
  email: "",
  source: "Meta Ad",
  contact_method: "Call",
  service_interest: "Individual counselling",
  notes: "",
  assigned_staff: "",
  next_follow_up_at: "",
  status: DEFAULT_STATUS,
  assigned_psychologist_id: "",
  separate_client_key: "",
  ...overrides,
});
const confirmed = (overrides = {}) => form({ status: "Confirmed", assigned_psychologist_id: "p-active", ...overrides });

test("a new lead starts as New Lead by default, or as Confirmed; the workflow is unchanged", () => {
  assert.equal(DEFAULT_STATUS, "New Lead");
  assert.deepEqual(INITIAL_STATUSES, ["New Lead", "Confirmed"]);
  assert.equal(STATUS_TRANSITIONS["New Lead"].includes("Confirmed"), false);
});

test("New Lead: no extra checks, and the same row as before plus its id", () => {
  assert.deepEqual(confirmedLeadErrors(form(), { psychologists, matches: clients }), {});
  // A psychologist chosen before switching back to New Lead is not sent.
  assert.deepEqual(newLeadPayload(form({ assigned_psychologist_id: "p-active" }), "lead-1"), {
    id: "lead-1",
    full_name: "Asha",
    phone: "98765 43210",
    email: null,
    source: "Meta Ad",
    contact_method: "Call",
    service_interest: "Individual counselling",
    notes: null,
    assigned_staff: null,
    next_follow_up_at: null,
    status: "New Lead",
  });
});

test("Confirmed: needs an active, known psychologist", () => {
  const errorFor = (id) =>
    confirmedLeadErrors(confirmed({ assigned_psychologist_id: id }), { psychologists }).assigned_psychologist_id;
  assert.equal(errorFor(""), CONFIRM_NEEDS_PSYCHOLOGIST);
  assert.equal(errorFor("p-off"), CONFIRM_NEEDS_ACTIVE_PSYCHOLOGIST);
  assert.equal(errorFor("p-unknown"), CONFIRM_NEEDS_ACTIVE_PSYCHOLOGIST);
  assert.equal(errorFor("p-active"), undefined);
});

test("Confirmed: the psychologist is sent; the form-only fields and any appointment data are not", () => {
  const payload = newLeadPayload(confirmed({ separate_client_key: "c1" }), "lead-1");
  assert.equal(payload.status, "Confirmed");
  assert.equal(payload.assigned_psychologist_id, "p-active");
  for (const key of ["separate_client_key", "client_id", "starts_at", "service_id"]) assert.equal(key in payload, false, key);
});

test("Confirmed with a shared number: staff must say it is a different person, and nothing is chosen for them", () => {
  const matches = clientsWithPhone("098765 43210", clients);
  assert.deepEqual(matches.map((item) => item.id), ["c2", "c1"]);
  assert.deepEqual(clientsWithPhone("not a number", clients), []);

  const errorFor = (key, found = matches) =>
    confirmedLeadErrors(confirmed({ separate_client_key: key }), { psychologists, matches: found }).separate_client;
  assert.equal(errorFor(""), CONFIRM_NEEDS_CLIENT_CHOICE);
  assert.equal(errorFor(matchKey(matches)), undefined);
  // The order does not matter, but a new match makes staff answer again.
  assert.equal(errorFor(matchKey([...matches].reverse())), undefined);
  assert.equal(errorFor(matchKey(matches), [...matches, { id: "c9" }]), CONFIRM_NEEDS_CLIENT_CHOICE);
  // No matches: nothing to answer.
  assert.equal(errorFor("", []), undefined);
});

test("retry: only this lead's own id conflict counts as already saved", () => {
  const conflict = (name) => ({ code: "23505", message: `duplicate key value violates unique constraint "${name}"` });
  assert.equal(isAlreadySaved(conflict("leads_pkey")), true);
  assert.equal(isAlreadySaved(conflict("leads_lead_code_key")), false);
  assert.equal(isAlreadySaved({ code: "P0001", message: "leads_pkey" }), false);
  assert.equal(isAlreadySaved(null), false);
});

test("retry: only a clear refusal counts as not saved", () => {
  for (const code of ["P0001", "42501", "23514", "23503", "22P02", "PGRST204", "PGRST301"]) {
    assert.equal(isRejected({ code }), true, code);
  }
  // No answer, gateway errors, timeouts and lost connections: the lead may have been saved.
  for (const error of [null, {}, { code: "" }, { message: "TypeError: Failed to fetch" }, { code: "57014" }, { code: "57P01" },
    { code: "08006" }, { code: "40003" }, { code: "PGRST000" }, { code: "PGRST116" }, { code: "504" }]) {
    assert.equal(isRejected(error), false, JSON.stringify(error));
  }
});

test("history: one creation entry, and never an invented status change", () => {
  assert.deepEqual(newLeadEvents({ status: "New Lead", source: "Meta Ad" }), [
    { type: "created", text: "Lead created from Meta Ad" },
  ]);
  assert.deepEqual(newLeadEvents({ status: "Confirmed", source: "Meta Ad" }, "Dr A"), [
    { type: "created", text: "Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr A" },
  ]);
  const withFollowUp = newLeadEvents({ status: "Confirmed", source: "Other", next_follow_up_at: "2030-01-02T10:00" });
  assert.deepEqual(withFollowUp.map((event) => event.type), ["created", "followup"]);
});
