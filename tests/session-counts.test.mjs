// Session and follow-up counts (app/lib/sessionCounts.js): range totals from psychologist_daily_session_counts rows,
// the browser fallback with the same definition, client follow-up counts, and recommendations per session.
// Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countCompletedSessions,
  dateRangeError,
  followUpsByClient,
  recommendationCountLabel,
  recommendationCountsBySession,
  sumDailyCountRows,
} from "../app/lib/sessionCounts.js";

const day = (psychologist_id, session_date, total, fresh, followUps) => ({
  psychologist_id,
  session_date,
  total_sessions: total,
  new_sessions: fresh,
  follow_up_sessions: followUps,
});

test("range totals add every day per psychologist and keep psychologists apart", () => {
  const counts = sumDailyCountRows([
    day("p1", "2026-12-01", 3, 2, 1),
    day("p1", "2026-12-02", 4, 1, 3),
    day("p2", "2026-12-02", 1, 1, 0),
    day("p1", "2026-12-05", 2, 2, 0),
  ]);
  assert.deepEqual(counts, {
    p1: { total: 9, newSessions: 5, followUps: 4 },
    p2: { total: 1, newSessions: 1, followUps: 0 },
  });
});

test("a one-day range equals that day's view row; no rows means no entry", () => {
  assert.deepEqual(sumDailyCountRows([day("p1", "2026-12-01", 3, 2, 1)]), { p1: { total: 3, newSessions: 2, followUps: 1 } });
  assert.deepEqual(sumDailyCountRows([]), {});
  assert.deepEqual(sumDailyCountRows(null), {});
});

test("counts arriving as strings (bigint from the API) are added as numbers", () => {
  assert.deepEqual(sumDailyCountRows([day("p1", "d", "2", "1", "1"), day("p1", "e", "1", "0", "1")]), {
    p1: { total: 3, newSessions: 1, followUps: 2 },
  });
});

test("fallback counts only Completed sessions; follow-up = session_type Follow-up, every other type is new", () => {
  const counts = countCompletedSessions([
    { psychologist_id: "p1", status: "Completed", session_type: "Follow-up" },
    { psychologist_id: "p1", status: "Completed", session_type: "Initial" },
    { psychologist_id: "p1", status: "Completed", session_type: "Assessment" },
    { psychologist_id: "p1", status: "Completed", session_type: "Regular" },
    { psychologist_id: "p1", status: "Scheduled", session_type: "Follow-up" },
    { psychologist_id: "p1", status: "Missed", session_type: "Follow-up" },
    { psychologist_id: "p1", status: "Cancelled", session_type: "Follow-up" },
    { psychologist_id: "p2", status: "Completed", session_type: "Follow-up" },
  ]);
  assert.deepEqual(counts, {
    p1: { total: 4, newSessions: 3, followUps: 1 },
    p2: { total: 1, newSessions: 0, followUps: 1 },
  });
});

test("date range: both days required, from on or before to, same day allowed", () => {
  assert.equal(dateRangeError("2026-12-01", "2026-12-31"), "");
  assert.equal(dateRangeError("2026-12-05", "2026-12-05"), "");
  assert.match(dateRangeError("2026-12-06", "2026-12-05"), /on or before/);
  assert.match(dateRangeError("", "2026-12-05"), /Choose both/);
  assert.match(dateRangeError("2026-12-05", undefined), /Choose both/);
});

test("client follow-up counts: completed only, clients without a row are absent", () => {
  const map = followUpsByClient([
    { client_id: "c1", completed: 2, scheduled: 5, missed: 1 },
    { client_id: "c2", completed: 0, scheduled: 1 },
  ]);
  assert.deepEqual(map, { c1: 2, c2: 0 });
  assert.equal(map.c3, undefined);
  assert.deepEqual(followUpsByClient(null), {});
});

test("recommendations per session use the effective state and never mix sessions", () => {
  const map = recommendationCountsBySession([
    { id: "r1", session_id: "s1", status: "Scheduled", effective_status: "Open" }, // missed: effectively to book
    { id: "r2", session_id: "s1", status: "Scheduled", effective_status: "Scheduled" },
    { id: "r3", session_id: "s1", status: "Completed", effective_status: "Completed" },
    { id: "r4", session_id: "s2", status: "Dismissed", effective_status: "Dismissed" },
    { id: "r5", session_id: null, status: "Open" },
  ]);
  assert.deepEqual(map, {
    s1: { total: 3, byState: { Open: 1, Scheduled: 1, Completed: 1 } },
    s2: { total: 1, byState: { Dismissed: 1 } },
  });
});

test("plain table rows (view missing) fall back to the recommendation status", () => {
  assert.deepEqual(recommendationCountsBySession([{ session_id: "s1", status: "Open" }]), { s1: { total: 1, byState: { Open: 1 } } });
});

test("labels say recommendations, list states in a fixed order, and show None for a session without any", () => {
  assert.deepEqual(recommendationCountLabel(undefined), { headline: "None", breakdown: "" });
  assert.deepEqual(recommendationCountLabel({ total: 1, byState: { Scheduled: 1 } }), { headline: "1 recommendation", breakdown: "1 booked" });
  assert.deepEqual(recommendationCountLabel({ total: 4, byState: { Completed: 1, Open: 2, Review: 1 } }), {
    headline: "4 recommendations",
    breakdown: "2 to book, 1 completed, 1 to review",
  });
  assert.deepEqual(recommendationCountLabel({ total: 1, byState: { Unknown: 1 } }), { headline: "1 recommendation", breakdown: "1 unknown" });
});
