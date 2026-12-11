import { test } from "node:test";
import assert from "node:assert/strict";
import { notificationViewer } from "../app/lib/notificationViewer.js";

const nameOf = (user) => (user.user_metadata && user.user_metadata.full_name) || "";

test("no session: the bell loads nothing (requests would run as anon and be refused)", () => {
  assert.equal(notificationViewer(null, nameOf), null);
  assert.equal(notificationViewer(undefined, nameOf), null);
  assert.equal(notificationViewer({}, nameOf), null);
  assert.equal(notificationViewer({ user: null }, nameOf), null);
});

test("a session without a usable user id is treated as signed out", () => {
  assert.equal(notificationViewer({ user: {} }, nameOf), null);
  assert.equal(notificationViewer({ user: { id: "" } }, nameOf), null);
  assert.equal(notificationViewer({ user: { id: 42 } }, nameOf), null);
});

test("a signed-in account gives its id and display name", () => {
  const session = { user: { id: "u-1", user_metadata: { full_name: "Asha" } } };
  assert.deepEqual(notificationViewer(session, nameOf), { id: "u-1", name: "Asha" });
  assert.deepEqual(notificationViewer(session), { id: "u-1", name: "" });
});
