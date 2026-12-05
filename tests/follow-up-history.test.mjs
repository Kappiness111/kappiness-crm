// Client follow-up history (app/lib/followUpHistory.js): one entry per requirement, no duplicates, the agreed states,
// reschedule timelines, and the production shapes D1–D4 kept exactly as they are. Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appointmentState,
  buildFollowUpHistory,
  deriveFollowUpHistory,
  entryKindLabel,
  historyAnchorId,
  newFollowUpBlockedReason,
  openRequirementsByRecommendation,
  originLabel,
  recommendationBookingAction,
  rescheduleChain,
  schedulingOptions,
  summarizeHistory,
} from "../app/lib/followUpHistory.js";

const now = new Date("2026-12-05T10:00:00Z");
const PAST = "2026-12-01T10:00:00Z";
const PAST2 = "2026-12-03T10:00:00Z";
const FUTURE = "2026-12-10T10:00:00Z";
const FUTURE2 = "2026-12-12T10:00:00Z";

const appt = (id, status, starts_at, extra = {}) => ({ id, status, starts_at, ends_at: starts_at, psychologist_id: "p1", ...extra });
const session = (id, appointment_id, status, session_type = "Follow-up", extra = {}) => ({ id, appointment_id, status, session_type, starts_at: PAST, psychologist_id: "p1", ...extra });
const fu = (id, extra = {}) => ({ id, follow_up_type: "Type A", status: "Upcoming", appointment_id: null, psychologist_id: "p1", due_on: "2026-12-08", ...extra });
const rec = (id, extra = {}) => ({ id, session_id: "s-origin", status: "Open", psychologist_id: "p1", recommended_date: "2026-12-08", appointment_id: null, ...extra });

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

test("appointmentState: booked is not done; started but unrecorded is awaiting attendance", () => {
  assert.equal(appointmentState(appt("a", "Scheduled", FUTURE), null, now), "scheduled");
  assert.equal(appointmentState(appt("a", "Confirmed", PAST), null, now), "awaiting_attendance");
  assert.equal(appointmentState(appt("a", "Completed", PAST), session("s", "a", "Completed"), now), "completed");
  assert.equal(appointmentState(appt("a", "Completed", PAST), session("s", "a", "Completed", "Regular"), now), "needs_review");
  assert.equal(appointmentState(appt("a", "Missed", PAST), null, now), "missed");
  assert.equal(appointmentState(appt("a", "Cancelled", PAST), null, now), "cancelled");
  assert.equal(appointmentState(appt("a", "Rescheduled", PAST), null, now), null);
});

test("a requirement, its recommendation, appointment and session appear once", () => {
  const entries = buildFollowUpHistory({
    followUps: [fu("f1", { recommendation_id: "r1", appointment_id: "a1", status: "Upcoming" })],
    recommendations: [rec("r1", { status: "Scheduled", appointment_id: "a1" })],
    appointments: [appt("a1", "Scheduled", FUTURE, { recommendation_id: "r1" })],
    sessions: [session("s1", "a1", "Scheduled"), { id: "s-origin", status: "Completed", session_type: "Regular", appointment_id: "a0", starts_at: PAST }],
    now,
  });
  assert.equal(entries.length, 1);
  const [e] = entries;
  assert.equal(e.kind, "requirement");
  assert.equal(e.state, "scheduled");
  assert.equal(e.recommendation.id, "r1");
  assert.equal(e.originSessionId, "s-origin");
  assert.equal(e.originReliable, true);
  assert.equal(e.originSession.id, "s-origin");
  assert.deepEqual(e.timeline.map((t) => t.appointmentId), ["a1"]);
  assert.equal(e.needsScheduling, false);
});

test("rescheduled: one entry, the whole chain as its timeline, the replacement decides the state", () => {
  const appointments = [
    appt("a1", "Rescheduled", PAST),
    appt("a2", "Rescheduled", PAST2, { rescheduled_from_id: "a1" }),
    appt("a3", "Confirmed", FUTURE, { rescheduled_from_id: "a2" }),
  ];
  const sessions = [session("s1", "a1", "Cancelled"), session("s2", "a2", "Cancelled"), session("s3", "a3", "Scheduled")];
  // After Milestone 1 the requirement points at the replacement; before it, it still points at the original.
  for (const pointer of ["a3", "a1"]) {
    const entries = buildFollowUpHistory({ followUps: [fu("f1", { appointment_id: pointer, confirmation_status: "Confirmed" })], appointments, sessions, now });
    assert.equal(entries.length, 1, `pointer ${pointer}`);
    assert.equal(entries[0].state, "scheduled");
    assert.equal(entries[0].currentAppointmentId, "a3");
    assert.deepEqual(entries[0].timeline.map((t) => `${t.appointmentId}:${t.status}`), ["a1:Rescheduled", "a2:Rescheduled", "a3:Confirmed"]);
    assert.equal(entries[0].followUp.confirmation_status, "Confirmed");
  }
});

test("rescheduleChain follows both directions and survives a loop", () => {
  const map = new Map([
    ["a1", appt("a1", "Rescheduled", PAST)],
    ["a2", appt("a2", "Scheduled", FUTURE, { rescheduled_from_id: "a1" })],
  ]);
  const replacementOf = new Map([["a1", "a2"]]);
  assert.deepEqual(rescheduleChain("a2", map, replacementOf), ["a1", "a2"]);
  assert.deepEqual(rescheduleChain("a1", map, replacementOf), ["a1", "a2"]);
  const loop = new Map([
    ["x", appt("x", "Rescheduled", PAST, { rescheduled_from_id: "y" })],
    ["y", appt("y", "Rescheduled", PAST, { rescheduled_from_id: "x" })],
  ]);
  assert.deepEqual(rescheduleChain("x", loop, new Map([["x", "y"], ["y", "x"]])), ["y", "x"]);
});

test("missed then reopened: the missed appointment stays in the history and the requirement needs booking again", () => {
  const entries = buildFollowUpHistory({
    followUps: [fu("f1", { appointment_id: null, status: "Upcoming" })],
    appointments: [appt("a1", "Missed", PAST)],
    sessions: [session("s1", "a1", "Missed")],
    events: [{ entity_type: "follow_up", entity_id: "f1", action: "Follow-up reopened: appointment missed", details: { previous_appointment_id: "a1" } }],
    now,
  });
  assert.equal(entries.length, 1, "the missed Follow-up session is not listed again on its own");
  assert.equal(entries[0].state, "open");
  assert.equal(entries[0].reopenedAfter, "Missed");
  assert.equal(entries[0].needsScheduling, true);
  assert.deepEqual(entries[0].timeline.map((t) => t.status), ["Missed"]);
});

test("still linked to a missed appointment (before the lifecycle sync): shown as missed, not offered for booking", () => {
  const [e] = buildFollowUpHistory({ followUps: [fu("f1", { appointment_id: "a1" })], appointments: [appt("a1", "Missed", PAST)], now });
  assert.equal(e.state, "missed");
  assert.equal(e.needsScheduling, false);
});

test("held slot waits for the client: hold -> confirmation, not offered as a new booking", () => {
  const [e] = buildFollowUpHistory({ followUps: [fu("f1", { status: "Pending Confirmation", proposed_starts_at: FUTURE })], now });
  assert.equal(e.state, "held");
  assert.equal(e.needsScheduling, false);
  assert.equal(e.date, FUTURE);
});

test("completed session that is not a Follow-up session: needs review, requirement kept open", () => {
  const [byAppt] = buildFollowUpHistory({
    followUps: [fu("f1", { appointment_id: "a1" })],
    appointments: [appt("a1", "Completed", PAST)],
    sessions: [session("s1", "a1", "Completed", "Regular")],
    now,
  });
  assert.equal(byAppt.state, "needs_review");
  const [byEvent] = buildFollowUpHistory({
    followUps: [fu("f1", { appointment_id: "a1" })],
    appointments: [appt("a1", "Scheduled", FUTURE)],
    sessions: [session("s1", "a1", "Scheduled", "Regular")],
    events: [{ entity_type: "follow_up", entity_id: "f1", action: "Follow-up needs review: attended session is not Follow-up", details: { appointment_id: "a-old" } }],
    now,
  });
  assert.equal(byEvent.state, "scheduled", "a review flag for an older appointment does not apply to the current one");
});

test("closed requirements keep their history", () => {
  const entries = buildFollowUpHistory({
    followUps: [
      fu("f1", { status: "Completed", appointment_id: "a1" }),
      fu("f2", { status: "No Follow-up Required" }),
      { id: "b1", follow_up_type: "Type B", status: "Contact Needed", source_follow_up_id: "f2" },
    ],
    appointments: [appt("a1", "Completed", PAST)],
    sessions: [session("s1", "a1", "Completed")],
    now,
  });
  const states = Object.fromEntries(entries.map((e) => [e.followUp.id, e.state]));
  assert.deepEqual(states, { f1: "completed", f2: "not_required", b1: "contact_needed" });
  assert.equal(entries[0].followUp.id, "b1", "open items come first");
  assert.deepEqual(entries.find((e) => e.followUp.id === "f1").timeline.map((t) => t.appointmentId), ["a1"]);
});

test("D1: two open Type A requirements from different sessions stay two entries", () => {
  const entries = buildFollowUpHistory({
    followUps: [fu("f1", { recommendation_id: "r1" }), fu("f2", { recommendation_id: "r2" })],
    recommendations: [rec("r1", { session_id: "sA" }), rec("r2", { session_id: "sB" })],
    now,
  });
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => e.originSessionId).sort(), ["sA", "sB"]);
  const options = schedulingOptions(entries);
  assert.equal(options.bookable.length, 2);
  assert.equal(options.canCreateNew, false, "book an existing requirement instead of adding a third");
});

test("D2: one session with two scheduled recommendations: both shown, nothing merged", () => {
  const entries = buildFollowUpHistory({
    recommendations: [rec("r1", { status: "Scheduled", appointment_id: "a1" }), rec("r2", { status: "Scheduled", appointment_id: "a2" })],
    appointments: [appt("a1", "Scheduled", FUTURE, { recommendation_id: "r1" }), appt("a2", "Scheduled", FUTURE2, { recommendation_id: "r2" })],
    sessions: [session("s1", "a1", "Scheduled"), session("s2", "a2", "Scheduled")],
    now,
  });
  assert.equal(entries.length, 2);
  assert.ok(entries.every((e) => e.kind === "recommendation" && e.state === "scheduled"));
});

test("D3: an appointment past its start with attendance unrecorded shows as awaiting attendance and is not changed", () => {
  const input = deepFreeze({
    followUps: [fu("f1", { appointment_id: "a1" })],
    appointments: [appt("a1", "Scheduled", PAST)],
    sessions: [session("s1", "a1", "Scheduled")],
    now,
  });
  const [e] = buildFollowUpHistory(input);
  assert.equal(e.state, "awaiting_attendance");
  assert.equal(input.appointments[0].status, "Scheduled");
});

test("D4: a completed Follow-up session with no requirement or recommendation is shown once, as it is", () => {
  const entries = buildFollowUpHistory({
    appointments: [appt("a1", "Completed", PAST)],
    sessions: [session("s1", "a1", "Completed")],
    now,
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, "session");
  assert.equal(entries[0].state, "completed");
  assert.equal(entries[0].needsScheduling, false);
});

test("an unlinked rescheduled Follow-up session chain is one entry; non-Follow-up sessions are not listed", () => {
  const entries = buildFollowUpHistory({
    appointments: [appt("a1", "Rescheduled", PAST), appt("a2", "Scheduled", FUTURE, { rescheduled_from_id: "a1" }), appt("a9", "Completed", PAST)],
    sessions: [session("s1", "a1", "Cancelled"), session("s2", "a2", "Scheduled"), session("s9", "a9", "Completed", "Regular")],
    now,
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].key, "session:a2");
  assert.deepEqual(entries[0].timeline.map((t) => t.appointmentId), ["a1", "a2"]);
});

test("recommendation states, including one that came back to Open after a cancellation", () => {
  const entries = buildFollowUpHistory({
    recommendations: [rec("r1", { status: "Open" }), rec("r2", { status: "Dismissed" }), rec("r3", { status: "Completed", outcome: "Seen" })],
    appointments: [appt("a1", "Cancelled", PAST, { recommendation_id: "r1" })],
    now,
  });
  const by = Object.fromEntries(entries.map((e) => [e.recommendation.id, e]));
  assert.equal(by.r1.state, "open");
  assert.equal(by.r1.reopenedAfter, "Cancelled");
  assert.equal(by.r2.state, "dismissed");
  assert.equal(by.r3.state, "completed");
  assert.equal(by.r3.outcome, "Seen");
  const options = schedulingOptions(entries);
  assert.deepEqual(options.recommendations.map((e) => e.recommendation.id), ["r1"]);
  assert.equal(options.canCreateNew, false, "book the Open recommendation instead of adding a new follow-up");
});

test("summarizeHistory counts states; empty input is fine; inputs are never modified", () => {
  assert.deepEqual(buildFollowUpHistory(), []);
  assert.deepEqual(buildFollowUpHistory({}), []);
  const input = deepFreeze({
    followUps: [fu("f1", { appointment_id: "a1" }), fu("f2")],
    appointments: [appt("a1", "Scheduled", FUTURE)],
    sessions: [session("s1", "a1", "Scheduled")],
    events: [],
    now,
  });
  const entries = buildFollowUpHistory(input);
  assert.deepEqual(summarizeHistory(entries), { scheduled: 1, open: 1 });
});

test("list booking: only open next-session follow-ups without an appointment; held ones are answered, not re-booked", async () => {
  const { isHeldFollowUp, needsBooking } = await import("../app/lib/followUpHistory.js");
  assert.equal(needsBooking(fu("f1")), true);
  assert.equal(needsBooking(fu("f1", { status: "Tentative", proposed_starts_at: FUTURE })), true);
  assert.equal(isHeldFollowUp(fu("f1", { status: "Pending Confirmation" })), true);
  assert.equal(needsBooking(fu("f1", { appointment_id: "a1" })), false);
  assert.equal(needsBooking(fu("f1", { status: "Completed" })), false);
  assert.equal(needsBooking(fu("f1", { status: "No Follow-up Required" })), false);
  assert.equal(needsBooking({ id: "b1", follow_up_type: "Type B", status: "Contact Needed" }), false);
  assert.equal(needsBooking(null), false);
});

/* ----- regression tests for the Milestone 2 UI review (bugs 1–6) ----- */

test("bug 1: the history follows the profile's appointment changes without fetching the follow-up sources again", () => {
  const sources = deepFreeze({ followUps: [fu("f1", { appointment_id: "a1" })], recommendations: [], events: [] });
  const before = deriveFollowUpHistory(sources, [appt("a1", "Scheduled", FUTURE)], [session("s1", "a1", "Scheduled")], now);
  assert.equal(before[0].state, "scheduled");
  // Same sources object (no refetch); the profile reloaded its appointments after a cancellation.
  const after = deriveFollowUpHistory(sources, [appt("a1", "Cancelled", FUTURE)], [session("s1", "a1", "Cancelled")], now);
  assert.equal(after[0].state, "cancelled");
  assert.deepEqual(after[0].timeline.map((t) => t.status), ["Cancelled"]);
  assert.deepEqual(deriveFollowUpHistory(null, [], [], now), [], "nothing before the sources arrive");
});

test("bug 1: the component derives the history from its inputs (no suppressed dependencies, no length-based reload key)", () => {
  const source = readFileSync(new URL("../app/components/clients/ClientFollowUpHistory.js", import.meta.url), "utf8");
  assert.ok(!/eslint-disable/.test(source), "no eslint-disable in the history component");
  assert.ok(!/appointments\.length|sessions\.length/.test(source), "reload must not depend on list lengths");
  assert.match(source, /useMemo\(\(\) => deriveFollowUpHistory\(state\.sources, appointments, sessions\), \[state\.sources, appointments, sessions\]\)/);
});

test("bug 2: no new requirement while an open Type A requirement exists in any state", () => {
  const cases = {
    held: { followUps: [fu("f1", { status: "Pending Confirmation", proposed_starts_at: FUTURE })] },
    tentative: { followUps: [fu("f1", { status: "Tentative", proposed_starts_at: FUTURE })] },
    scheduled: { followUps: [fu("f1", { appointment_id: "a1" })], appointments: [appt("a1", "Scheduled", FUTURE)] },
    awaiting_attendance: { followUps: [fu("f1", { appointment_id: "a1" })], appointments: [appt("a1", "Scheduled", PAST)] },
    needs_review: { followUps: [fu("f1", { appointment_id: "a1" })], appointments: [appt("a1", "Completed", PAST)], sessions: [session("s1", "a1", "Completed", "Regular")] },
    missed_still_linked: { followUps: [fu("f1", { appointment_id: "a1" })], appointments: [appt("a1", "Missed", PAST)] },
    not_booked: { followUps: [fu("f1")] },
  };
  for (const [name, input] of Object.entries(cases)) {
    const options = schedulingOptions(buildFollowUpHistory({ ...input, now }));
    assert.equal(options.canCreateNew, false, name);
    assert.equal(options.blockedBy.followUp.id, "f1", name);
    assert.match(newFollowUpBlockedReason(options), /already has an open next-session follow-up/, name);
  }
});

test("bug 2: a genuinely new requirement is allowed once earlier ones are closed; Type B tasks do not block it", () => {
  const entries = buildFollowUpHistory({
    followUps: [
      fu("f1", { status: "Completed", appointment_id: "a1" }),
      fu("f2", { status: "No Follow-up Required" }),
      { id: "b1", follow_up_type: "Type B", status: "Contact Needed" },
    ],
    appointments: [appt("a1", "Completed", PAST)],
    sessions: [session("s1", "a1", "Completed")],
    recommendations: [rec("r9", { status: "Dismissed" }), rec("r8", { status: "Completed" })],
    now,
  });
  const options = schedulingOptions(entries);
  assert.equal(options.canCreateNew, true);
  assert.equal(options.blockedBy, null);
  assert.equal(newFollowUpBlockedReason(options), "");
  assert.equal(entries.length, 5, "nothing merged or hidden");
});

test("bug 2: an Open recommendation blocks a new unlinked requirement (book the recommendation instead)", () => {
  const options = schedulingOptions(buildFollowUpHistory({ recommendations: [rec("r1")], now }));
  assert.equal(options.canCreateNew, false);
  assert.match(newFollowUpBlockedReason(options), /open recommendation/);
});

test("bug 3: rescheduled to an earlier date then missed reads Rescheduled > Missed, and the reopened requirement says book again", () => {
  const appointments = [
    appt("a1", "Rescheduled", "2026-12-20T10:00:00Z", { created_at: "2026-11-25T09:00:00Z" }),
    appt("a2", "Missed", "2026-12-02T10:00:00Z", { rescheduled_from_id: "a1", created_at: "2026-11-28T09:00:00Z" }),
  ];
  const linked = buildFollowUpHistory({ followUps: [fu("f1", { appointment_id: "a2" })], appointments, now });
  assert.deepEqual(linked[0].timeline.map((t) => t.status), ["Rescheduled", "Missed"]);
  const reopened = buildFollowUpHistory({
    followUps: [fu("f1")],
    appointments,
    events: [{ entity_type: "follow_up", entity_id: "f1", details: { previous_appointment_id: "a2" } }],
    now,
  });
  assert.deepEqual(reopened[0].timeline.map((t) => t.status), ["Rescheduled", "Missed"]);
  assert.equal(reopened[0].reopenedAfter, "Missed");
  assert.equal(reopened[0].needsScheduling, true);
});

test("bug 3: Missed, then a new booking that was rescheduled: Missed > Rescheduled > Scheduled, by booking order", () => {
  const appointments = [
    // The new booking's original was set for an EARLIER date than the missed one: dates alone would misorder it.
    appt("b1", "Rescheduled", "2026-11-29T10:00:00Z", { created_at: "2026-11-27T09:00:00Z" }),
    appt("b2", "Scheduled", FUTURE, { rescheduled_from_id: "b1", created_at: "2026-11-28T09:00:00Z" }),
    appt("a1", "Missed", "2026-12-01T10:00:00Z", { created_at: "2026-11-20T09:00:00Z" }),
  ];
  const [e] = buildFollowUpHistory({
    followUps: [fu("f1", { appointment_id: "b2" })],
    appointments,
    events: [{ entity_type: "follow_up", entity_id: "f1", details: { previous_appointment_id: "a1" } }],
    now,
  });
  assert.deepEqual(e.timeline.map((t) => `${t.appointmentId}:${t.status}`), ["a1:Missed", "b1:Rescheduled", "b2:Scheduled"]);
  assert.deepEqual(e.timeline.map((t) => t.chainIndex), [0, 1, 1]);
  assert.equal(e.state, "scheduled");
  assert.equal(e.reopenedAfter, null, "booked again: no book-again badge");
});

test("bug 3: without created_at, chains fall back to the original appointment's date", () => {
  const [e] = buildFollowUpHistory({
    followUps: [fu("f1", { appointment_id: "b2" })],
    appointments: [appt("a1", "Cancelled", PAST), appt("b1", "Rescheduled", PAST2), appt("b2", "Scheduled", "2026-12-04T10:00:00Z", { rescheduled_from_id: "b1" })],
    events: [{ entity_type: "follow_up", entity_id: "f1", details: { previous_appointment_id: "a1" } }],
    now,
  });
  assert.deepEqual(e.timeline.map((t) => t.appointmentId), ["a1", "b1", "b2"]);
});

test("bug 5: only a recommendation confirms the originating session; previous_session_id is probable; Type B shows none", () => {
  const sessions = [{ id: "s-origin", status: "Completed", session_type: "Regular", starts_at: "2026-11-30T10:00:00Z", appointment_id: "a0" }];
  const fmt = (v) => String(v).slice(0, 10);
  const entries = buildFollowUpHistory({
    followUps: [
      fu("viaRec", { recommendation_id: "r1", previous_session_id: "s-other" }),
      fu("guess", { previous_session_id: "s-origin" }),
      { id: "taskB", follow_up_type: "Type B", status: "Contact Needed", previous_session_id: "s-origin" },
    ],
    recommendations: [rec("r1", { session_id: "s-origin" })],
    sessions,
    now,
  });
  const by = Object.fromEntries(entries.map((e) => [e.followUp.id, e]));
  assert.equal(by.viaRec.originReliable, true);
  assert.equal(by.viaRec.originSessionId, "s-origin", "the recommendation wins over previous_session_id");
  assert.equal(originLabel(by.viaRec, fmt), "From the Regular session on 2026-11-30");
  assert.equal(by.guess.originReliable, false);
  assert.equal(originLabel(by.guess, fmt), "Probably from the Regular session on 2026-11-30 (not confirmed)");
  assert.equal(by.taskB.originSessionId, null);
  assert.equal(originLabel(by.taskB, fmt), "");
  assert.equal(originLabel({ originSessionId: "x", originSession: null, originReliable: false }), "Probably from an earlier session (not confirmed)");
});

test("bug 6: only staff are told a record does not exist; others get neutral wording", () => {
  const recEntry = { kind: "recommendation", type: "Type A" };
  const sessionEntry = { kind: "session", type: "Type A" };
  assert.equal(entryKindLabel(recEntry, { isStaff: true }), "Recommendation (no follow-up record yet)");
  assert.equal(entryKindLabel(sessionEntry, { isStaff: true }), "Follow-up session · no linked requirement");
  for (const viewer of [{ isStaff: false }, {}, null, undefined]) {
    assert.match(entryKindLabel(recEntry, viewer), /linked follow-up details aren't available in this view/);
    assert.match(entryKindLabel(sessionEntry, viewer), /linked follow-up details aren't available in this view/);
    assert.doesNotMatch(entryKindLabel(recEntry, viewer), /no follow-up record/);
  }
  assert.equal(entryKindLabel({ kind: "requirement", type: "Type B" }, {}), "Contact task");
  assert.equal(entryKindLabel({ kind: "requirement", type: "Type A" }, {}), "Follow-up requirement");
});

/* Milestone 2 part 1: after a miss the database reopens both the requirement and its recommendation. The
   recommendations list must send staff to the requirement rather than book the recommendation directly beside it. */
test("part 1: a requirement and its recommendation reopened after a miss -> staff go to the requirement", () => {
  const entries = buildFollowUpHistory({
    followUps: [fu("f1", { recommendation_id: "r1", appointment_id: null, status: "Upcoming" })],
    recommendations: [rec("r1", { status: "Open", appointment_id: null })],
    appointments: [appt("a1", "Missed", PAST, { recommendation_id: "r1" })],
    sessions: [session("s1", "a1", "Missed")],
    now,
  });
  assert.equal(entries.length, 1, "the reopened recommendation is shown once, under its requirement");
  const map = openRequirementsByRecommendation(entries);
  assert.deepEqual(Object.keys(map), ["r1"]);
  assert.equal(map.r1.followUp.id, "f1");
  assert.equal(map.r1.reopenedAfter, "Missed");
  const action = recommendationBookingAction("r1", { status: "ready", map });
  assert.equal(action.action, "requirement");
  assert.equal(action.entry.key, "follow-up:f1");
  assert.equal(historyAnchorId(action.entry), "follow-up-history-follow-up-f1");
});

test("part 1: held, scheduled and needs-review requirements also count; closed ones and Type B do not", () => {
  const entries = buildFollowUpHistory({
    followUps: [
      fu("held", { recommendation_id: "r-held", status: "Tentative", proposed_starts_at: FUTURE }),
      fu("booked", { recommendation_id: "r-booked", appointment_id: "a-b" }),
      fu("done", { recommendation_id: "r-done", status: "Completed", closed_at: PAST }),
      fu("none", { recommendation_id: "r-none", status: "No Follow-up Required", closed_at: PAST }),
      fu("typeb", { recommendation_id: "r-b", follow_up_type: "Type B", status: "Contact Needed" }),
      fu("unlinked", { recommendation_id: null }),
    ],
    recommendations: [rec("r-held"), rec("r-booked", { status: "Scheduled", appointment_id: "a-b" }), rec("r-done", { status: "Completed" }), rec("r-none"), rec("r-b"), rec("r-free")],
    appointments: [appt("a-b", "Scheduled", FUTURE, { recommendation_id: "r-booked" })],
    sessions: [],
    now,
  });
  const map = openRequirementsByRecommendation(entries);
  assert.deepEqual(Object.keys(map).sort(), ["r-booked", "r-held"]);
  const ready = { status: "ready", map };
  assert.equal(recommendationBookingAction("r-held", ready).action, "requirement");
  for (const id of ["r-none", "r-b", "r-free"]) assert.equal(recommendationBookingAction(id, ready).action, "direct", id);
});

test("part 1: while the history loads nothing is booked directly; if it fails the old direct booking stays", () => {
  assert.equal(recommendationBookingAction("r1", undefined).action, "checking");
  assert.equal(recommendationBookingAction("r1", { status: "loading", map: {} }).action, "checking");
  assert.equal(recommendationBookingAction("r1", { status: "error", map: {} }).action, "direct");
  assert.equal(recommendationBookingAction("r1", { status: "ready", map: {} }).action, "direct");
  assert.equal(openRequirementsByRecommendation(null).constructor, Object);
  assert.deepEqual(openRequirementsByRecommendation(undefined), {});
});

test("part 1: anchor ids are stable and safe for any entry key", () => {
  assert.equal(historyAnchorId({ key: "recommendation:r 1/x" }), "follow-up-history-recommendation-r-1-x");
  assert.equal(historyAnchorId(null), "follow-up-history-");
});

test("part 1: ClientDetails only offers direct booking through the requirement check, and only staff are redirected", () => {
  const details = readFileSync(new URL("../app/components/clients/ClientDetails.js", import.meta.url), "utf8");
  assert.match(details, /viewer\.isStaff \? recommendationBookingAction\(rec\.id, recRequirements\)/);
  assert.match(details, /onRequirementsChange=\{setRecRequirements\}/);
  assert.match(details, /disabled=\{booking\.action === "checking"\}/);
  const history = readFileSync(new URL("../app/components/clients/ClientFollowUpHistory.js", import.meta.url), "utf8");
  assert.match(history, /id=\{historyAnchorId\(entry\)\}/);
  assert.match(history, /openRequirementsByRecommendation\(entries\)/);
});
