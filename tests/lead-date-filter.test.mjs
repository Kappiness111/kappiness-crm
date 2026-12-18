// Unit tests for the server-side lead date filter helper (app/lib/leadDateFilter.js).
// The day boundaries themselves are computed by the database and tested in
// supabase/tests/lead_management_task1_test.sql (T4).
// Run with: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { clinicDayKey, isDayKey, leadDateFilterArgs, listLeadsByDate } from "../app/lib/leadDateFilter.js";

test("only real YYYY-MM-DD dates are day keys", () => {
  assert.equal(isDayKey("2026-12-16"), true);
  assert.equal(isDayKey("2028-02-29"), true);
  for (const value of ["2026-02-30", "2026-13-01", "16-12-2026", "2026-12-16T00:00", "", null, 20261216]) {
    assert.equal(isDayKey(value), false, String(value));
  }
});

test("clinic day is the Asia/Kolkata calendar day, whatever the computer's time zone", () => {
  assert.equal(clinicDayKey(new Date("2026-12-15T18:29:59Z")), "2026-12-15"); // 23:59:59 IST
  assert.equal(clinicDayKey(new Date("2026-12-15T18:30:00Z")), "2026-12-16"); // 00:00 IST
  assert.equal(clinicDayKey("2026-12-31T20:00:00Z"), "2027-01-01");
  assert.equal(clinicDayKey("not a date"), "");
});

test("filter arguments for both fields and open bounds", () => {
  assert.deepEqual(leadDateFilterArgs({ field: "created_at", from: "2026-12-01", to: "2026-12-16" }), {
    args: { p_date_field: "created_at", p_from: "2026-12-01", p_to: "2026-12-16" },
  });
  assert.deepEqual(leadDateFilterArgs({ field: "next_follow_up_at", from: "2026-12-16" }), {
    args: { p_date_field: "next_follow_up_at", p_from: "2026-12-16", p_to: null },
  });
  assert.deepEqual(leadDateFilterArgs({ field: "created_at", to: "2026-12-16" }), {
    args: { p_date_field: "created_at", p_from: null, p_to: "2026-12-16" },
  });
  assert.deepEqual(leadDateFilterArgs({ field: "created_at", from: "2026-12-16", to: "2026-12-16" }).args.p_to, "2026-12-16");
});

test("bad filters are refused before calling the database", () => {
  assert.match(leadDateFilterArgs({ field: "updated_at", from: "2026-12-16" }).error, /Created or Next follow-up/);
  assert.match(leadDateFilterArgs({ field: "created_at" }).error, /start date, an end date or both/);
  assert.match(leadDateFilterArgs({ field: "created_at", from: "16/12/2026" }).error, /YYYY-MM-DD/);
  assert.match(leadDateFilterArgs({ field: "created_at", from: "2026-12-17", to: "2026-12-16" }).error, /not be after/);
  assert.match(leadDateFilterArgs().error, /Created or Next follow-up/);
});

test("listLeadsByDate calls list_leads_by_date and returns its rows", async () => {
  const calls = [];
  const supabase = { rpc: async (name, args) => (calls.push([name, args]), { data: [{ id: "a" }], error: null }) };
  assert.deepEqual(await listLeadsByDate(supabase, { field: "created_at", from: "2026-12-16", to: "2026-12-16" }), [{ id: "a" }]);
  assert.deepEqual(calls, [["list_leads_by_date", { p_date_field: "created_at", p_from: "2026-12-16", p_to: "2026-12-16" }]]);
});

test("listLeadsByDate throws database errors and never calls it for a bad filter", async () => {
  let called = false;
  const failing = { rpc: async () => ({ data: null, error: { code: "42501", message: "permission denied" } }) };
  await assert.rejects(listLeadsByDate(failing, { field: "created_at", from: "2026-12-16" }), { code: "42501" });
  const spy = { rpc: async () => ((called = true), { data: [], error: null }) };
  await assert.rejects(listLeadsByDate(spy, { field: "created_at" }), /start date/);
  assert.equal(called, false);
  const empty = { rpc: async () => ({ data: null, error: null }) };
  assert.deepEqual(await listLeadsByDate(empty, { field: "next_follow_up_at", to: "2026-12-16" }), []);
});
