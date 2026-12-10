// Staff permissions in the UI follow active CRM staff membership (app/lib/staffMembership.js), like the database.
// Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { membershipFromRpc, resolveStaffViewer, staffAccessNotice } from "../app/lib/staffMembership.js";

test("fails closed until membership is known or when it cannot be read", () => {
  assert.deepEqual(resolveStaffViewer({ status: "loading" }), { isStaff: false, isAdmin: false, membershipChecked: false, membershipError: false });
  assert.deepEqual(resolveStaffViewer({ status: "error", isStaff: true, isAdmin: true }), { isStaff: false, isAdmin: false, membershipChecked: false, membershipError: true });
  assert.equal(resolveStaffViewer(null).isStaff, false);
});

test("active staff (admin or not) are staff; admin needs staff too", () => {
  assert.deepEqual(resolveStaffViewer({ status: "ready", isStaff: true, isAdmin: false }), { isStaff: true, isAdmin: false, membershipChecked: true, membershipError: false });
  assert.equal(resolveStaffViewer({ status: "ready", isStaff: true, isAdmin: true }).isAdmin, true);
  assert.equal(resolveStaffViewer({ status: "ready", isStaff: false, isAdmin: true }).isAdmin, false);
  assert.equal(resolveStaffViewer({ status: "ready", isStaff: "true" }).isStaff, false, "only a real true counts");
});

test("rpc results: anything but a clean true means no", () => {
  assert.deepEqual(membershipFromRpc({ data: true }, { data: false }), { status: "ready", isStaff: true, isAdmin: false });
  assert.deepEqual(membershipFromRpc({ data: true }, { data: true }), { status: "ready", isStaff: true, isAdmin: true });
  assert.deepEqual(membershipFromRpc({ data: false }, { data: true }), { status: "ready", isStaff: false, isAdmin: false });
  assert.deepEqual(membershipFromRpc({ data: true }, { error: { code: "42883" } }), { status: "ready", isStaff: true, isAdmin: false });
  assert.deepEqual(membershipFromRpc({ error: { code: "42883" } }, { data: true }), { status: "error", isStaff: false, isAdmin: false });
  assert.deepEqual(membershipFromRpc(null, null), { status: "error", isStaff: false, isAdmin: false });
  assert.deepEqual(membershipFromRpc({ data: null }, { data: null }), { status: "ready", isStaff: false, isAdmin: false });
});

test("bug 4: a membership error is explained, loading is silent, and neither grants anything", () => {
  const error = resolveStaffViewer({ status: "error" });
  assert.equal(error.isStaff, false);
  assert.equal(error.isAdmin, false);
  const notice = staffAccessNotice(error);
  assert.equal(notice.title, "Staff access could not be verified");
  assert.match(notice.message, /hidden until your CRM staff membership is confirmed/);
  const loading = resolveStaffViewer({ status: "loading", isStaff: true, isAdmin: true });
  assert.equal(loading.isStaff, false);
  assert.equal(staffAccessNotice(loading), null, "no alarm while still checking");
  assert.equal(staffAccessNotice(resolveStaffViewer({ status: "ready", isStaff: false })), null, "a psychologist is not told their access failed");
  assert.equal(staffAccessNotice(resolveStaffViewer({ status: "ready", isStaff: true })), null);
  assert.equal(staffAccessNotice(null), null);
});

test("bug 4: staff pages show the notice, and schedule redirects to a protected page", () => {
  for (const page of ["clients/page.js", "clients/[id]/page.js", "follow-ups/page.js", "services/page.js", "sessions/page.js"]) {
    const source = readFileSync(new URL(`../app/${page}`, import.meta.url), "utf8");
    assert.match(source, /<StaffAccessNotice viewer=\{viewer\} \/>/, page);
  }
  const schedule = readFileSync(new URL("../app/schedule/page.js", import.meta.url), "utf8");
  assert.match(schedule, /redirect\("\/follow-ups"\)/);
});
