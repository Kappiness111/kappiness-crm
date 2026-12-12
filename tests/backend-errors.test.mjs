// Missing-backend detection and load-failure triage (app/lib/backendErrors.js): a migration that is not applied yet
// is an expected state and is not logged; every other failure is logged and reported as an error.
// Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLoadError, isMissingBackend } from "../app/lib/backendErrors.js";

function recorder() {
  const calls = [];
  const log = (...args) => calls.push(args);
  return { calls, log };
}

test("missing table, view or function codes are recognised; other errors and non-errors are not", () => {
  for (const code of ["PGRST205", "42P01", "PGRST202", "42883"]) assert.equal(isMissingBackend({ code }), true, code);
  for (const code of ["42501", "PGRST301", "P0001", "08006", "", undefined]) assert.equal(isMissingBackend({ code }), false, String(code));
  assert.equal(isMissingBackend(null), false);
  assert.equal(isMissingBackend(undefined), false);
  assert.equal(isMissingBackend(new Error("Failed to fetch")), false);
});

test("expected missing backend (incentives migration not applied): 'missing', nothing logged", () => {
  const { calls, log } = recorder();
  const error = { code: "PGRST205", message: "Could not find the table 'public.psychologist_incentive_months' in the schema cache" };
  assert.equal(classifyLoadError(error, "Failed to load incentives:", log), "missing");
  assert.equal(classifyLoadError({ code: "42883" }, "Failed to load incentives:", log), "missing");
  assert.deepEqual(calls, []);
});

test("genuine failures (permission, network, unknown): 'error', logged once with the label and the error", () => {
  const { calls, log } = recorder();
  const denied = { code: "42501", message: "permission denied for view psychologist_incentive_months" };
  const network = new TypeError("Failed to fetch");
  assert.equal(classifyLoadError(denied, "Failed to load incentives:", log), "error");
  assert.equal(classifyLoadError(network, "Failed to load incentive progress:", log), "error");
  assert.equal(classifyLoadError(undefined, "Failed to load incentives:", log), "error");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], ["Failed to load incentives:", denied]);
  assert.equal(calls[1][1], network);
});

test("the default logger is console.error", () => {
  const original = console.error;
  const { calls, log } = recorder();
  console.error = log;
  try {
    assert.equal(classifyLoadError({ code: "42501" }, "Failed to load incentives:"), "error");
    assert.equal(classifyLoadError({ code: "PGRST205" }, "Failed to load incentives:"), "missing");
  } finally {
    console.error = original;
  }
  assert.equal(calls.length, 1);
});
