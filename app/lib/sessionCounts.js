/* Session and follow-up counts for the psychologist and client views. Pure functions only (no database access), so
   they can be tested on their own; the rows come from existing database views:
     public.psychologist_daily_session_counts  (202612040004)  completed sessions per psychologist per clinic day
     public.client_follow_up_session_counts    (20261205120000) follow-up sessions per client
     public.follow_up_recommendations_with_state (20261205120000) recommendations with an effective state
   Definitions (agreed):
     session handled        a session with status 'Completed'
     follow-up handled      a Completed session with session_type 'Follow-up'; scheduled, missed, cancelled or merely
                            recommended follow-ups are never counted as handled
     new session            a Completed session of any other type (Initial, Regular, Assessment)
   Follow-up RECOMMENDATIONS linked to a session are a separate figure and are never added to the counts above. */

// Same value as FOLLOW_UP_SESSION_TYPE in sessionsApi.js (kept here so this file has no database import).
const FOLLOW_UP_SESSION_TYPE = "Follow-up";

const zeroCounts = () => ({ total: 0, newSessions: 0, followUps: 0 });

/* Totals per psychologist from psychologist_daily_session_counts rows (one row per psychologist per day), summed over
   every day returned: { [psychologistId]: { total, newSessions, followUps } }. */
export function sumDailyCountRows(rows) {
  const counts = {};
  (rows || []).forEach((row) => {
    const entry = counts[row.psychologist_id] || (counts[row.psychologist_id] = zeroCounts());
    entry.total += Number(row.total_sessions) || 0;
    entry.newSessions += Number(row.new_sessions) || 0;
    entry.followUps += Number(row.follow_up_sessions) || 0;
  });
  return counts;
}

/* The same totals counted from session rows, with the view's definition (used only while the view is missing).
   Rows that are not Completed are ignored. */
export function countCompletedSessions(sessions) {
  const counts = {};
  (sessions || []).forEach((row) => {
    if (row.status !== "Completed") return;
    const entry = counts[row.psychologist_id] || (counts[row.psychologist_id] = zeroCounts());
    entry.total += 1;
    if (row.session_type === FOLLOW_UP_SESSION_TYPE) entry.followUps += 1;
    else entry.newSessions += 1;
  });
  return counts;
}

/* A day range "YYYY-MM-DD" .. "YYYY-MM-DD", both included. Returns an error message, or "" when the range is usable. */
export function dateRangeError(from, to) {
  const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
  if (!valid(from) || !valid(to)) return "Choose both a 'from' and a 'to' day.";
  if (from > to) return "The 'from' day must be on or before the 'to' day.";
  return "";
}

/* Completed follow-up sessions per client from client_follow_up_session_counts rows: { [clientId]: number }.
   Clients without a row have none. */
export function followUpsByClient(rows) {
  const map = {};
  (rows || []).forEach((row) => {
    map[row.client_id] = Number(row.completed) || 0;
  });
  return map;
}

/* Recommendation states shown per session, in display order. effective_status comes from
   follow_up_recommendations_with_state; the plain table (view missing) only has status. */
export const RECOMMENDATION_COUNT_STATES = [
  { key: "Open", label: "to book" },
  { key: "Scheduled", label: "booked" },
  { key: "Completed", label: "completed" },
  { key: "Review", label: "to review" },
  { key: "Dismissed", label: "dismissed" },
  { key: "Inconsistent", label: "to check" },
];

/* Follow-up recommendations per originating session: { [sessionId]: { total, byState: { [state]: n } } }. */
export function recommendationCountsBySession(recommendations) {
  const map = {};
  (recommendations || []).forEach((rec) => {
    if (!rec.session_id) return;
    const entry = map[rec.session_id] || (map[rec.session_id] = { total: 0, byState: {} });
    const state = rec.effective_status || rec.status || "Inconsistent";
    entry.total += 1;
    entry.byState[state] = (entry.byState[state] || 0) + 1;
  });
  return map;
}

/* "2 recommendations" / "1 booked, 1 to book": the headline and the status breakdown, for display. */
export function recommendationCountLabel(entry) {
  if (!entry || !entry.total) return { headline: "None", breakdown: "" };
  const known = new Set(RECOMMENDATION_COUNT_STATES.map((item) => item.key));
  const parts = RECOMMENDATION_COUNT_STATES.filter((item) => entry.byState[item.key]).map((item) => `${entry.byState[item.key]} ${item.label}`);
  Object.keys(entry.byState)
    .filter((key) => !known.has(key))
    .forEach((key) => parts.push(`${entry.byState[key]} ${key.toLowerCase()}`));
  return { headline: `${entry.total} recommendation${entry.total === 1 ? "" : "s"}`, breakdown: parts.join(", ") };
}
