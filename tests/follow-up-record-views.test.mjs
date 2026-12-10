import assert from "node:assert/strict";
import test from "node:test";

process.env.TZ = "Asia/Kolkata";

const {
  filterFollowUpsByDateView,
  filterRecommendationsBySessionDate,
  filterSessionsByDecisionView,
  getLocalFollowUpDueDate,
} = await import("../app/lib/followUpRecordViews.js");

const records = [
  { id: "due-today", status: "Upcoming", due_on: "2026-12-08" },
  { id: "scheduled-today", status: "Upcoming", proposed_starts_at: "2026-12-07T18:45:00Z", due_date: "2026-12-07" },
  { id: "upcoming", status: "Upcoming", due_on: "2026-12-09" },
  { id: "missed", status: "Upcoming", due_on: "2026-12-07" },
  { id: "closed", status: "Completed", due_on: "2026-12-07" },
  { id: "no-date", status: "Upcoming", due_on: null },
];

test("classifies proposed times using the psychologist's local date", () => {
  assert.equal(getLocalFollowUpDueDate(records[1]), "2026-12-08");
});

test("Today, Upcoming and Missed exclude other dates and closed records", () => {
  assert.deepEqual(filterFollowUpsByDateView(records, "today", "2026-12-08").map((row) => row.id), ["due-today", "scheduled-today"]);
  assert.deepEqual(filterFollowUpsByDateView(records, "upcoming", "2026-12-08").map((row) => row.id), ["upcoming"]);
  assert.deepEqual(filterFollowUpsByDateView(records, "missed", "2026-12-08").map((row) => row.id), ["missed"]);
});

test("All includes closed and undated records", () => {
  assert.deepEqual(filterFollowUpsByDateView(records, "all", "2026-12-08"), records);
});

test("a selected date matches due dates in local time", () => {
  assert.deepEqual(filterFollowUpsByDateView(records, "date", "2026-12-08", "2026-12-08").map((row) => row.id), ["due-today", "scheduled-today"]);
});

test("decision views use the completed session's local date", () => {
  const sessions = [
    { id: "today", starts_at: "2026-12-08T03:00:00Z" },
    { id: "missed", starts_at: "2026-12-07T17:00:00Z" },
    { id: "future", starts_at: "2026-12-08T20:00:00Z" },
  ];
  assert.deepEqual(filterSessionsByDecisionView(sessions, "today", "2026-12-08").map((row) => row.id), ["today"]);
  assert.deepEqual(filterSessionsByDecisionView(sessions, "missed", "2026-12-08").map((row) => row.id), ["missed"]);
  assert.deepEqual(filterSessionsByDecisionView(sessions, "date", "2026-12-08", "2026-12-09").map((row) => row.id), ["future"]);
});

test("recommendation date filtering uses the originating session date", () => {
  const recommendations = [
    { id: "origin-today", recommendation: { recommended_date: "2026-12-09", session: { starts_at: "2026-12-08T03:00:00Z" } } },
    { id: "origin-yesterday", recommendation: { recommended_date: "2026-12-08", session: { starts_at: "2026-12-07T18:00:00Z" } } },
  ];
  assert.deepEqual(filterRecommendationsBySessionDate(recommendations, "2026-12-08").map((row) => row.id), ["origin-today"]);
  assert.deepEqual(filterRecommendationsBySessionDate(recommendations, "").map((row) => row.id), ["origin-today", "origin-yesterday"]);
});
