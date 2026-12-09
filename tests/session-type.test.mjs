import { test } from "node:test";
import assert from "node:assert/strict";
import { isFollowUpSession, sessionKind } from "../app/lib/sessionType.js";

test("only the persisted Follow-up session type qualifies", () => {
  assert.equal(isFollowUpSession({ session_type: "Follow-up" }), true);
  assert.equal(isFollowUpSession({ session_type: "Regular", recommendation_id: "rec-1", follow_up_id: "fu-1" }), false);
  assert.equal(isFollowUpSession({ recommendation_id: "rec-1" }), false);
  assert.equal(isFollowUpSession(null), false);
});

test("a missing session type stays unclassified instead of using appointment metadata", () => {
  assert.deepEqual(sessionKind(null), { followUp: null, label: null });
  assert.deepEqual(sessionKind({ recommendation_id: "rec-1" }), { followUp: null, label: null });
});
