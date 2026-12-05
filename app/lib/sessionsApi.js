/* Sessions (what actually happened) and follow-up recommendations (migration 202611040001).
   A session is created with its appointment and follows its attendance; details are edited through
   update_session. Recommendations have their own status, separate from appointment status. */

import { createClient } from "../../utils/supabase/client";
import { countCompletedSessions, sumDailyCountRows } from "./sessionCounts";

export const SESSION_STATUSES = ["Scheduled", "Completed", "Cancelled", "Missed"];
export const SESSION_TYPES = ["Initial", "Regular", "Follow-up", "Assessment"];
export const RECOMMENDATION_STATUSES = ["Open", "Scheduled", "Completed", "Dismissed"];
export const RECOMMENDATION_PRIORITIES = ["Normal", "High", "Urgent"];

/* New vs follow-up sessions, strict definition agreed with Aswathy: a follow-up session is a session with
   session_type = 'Follow-up'. Initial, Regular and Assessment are new sessions. */
export const FOLLOW_UP_SESSION_TYPE = "Follow-up";

export function isFollowUpSession(session) {
  return Boolean(session) && session.session_type === FOLLOW_UP_SESSION_TYPE;
}

export function sessionKindLabel(session) {
  return isFollowUpSession(session) ? "Follow-up session" : "New session";
}

const SESSION_SELECT = "*, client:clients(id, lead_id, full_name)";
const RECOMMENDATION_SELECT = "*, client:clients(id, lead_id, full_name, phone), session:sessions(id, starts_at, session_type)";

function mapSession(row) {
  const client = row.client || {};
  return { ...row, client_name: client.full_name || "Client", lead_id: client.lead_id || null };
}

function mapRecommendation(row) {
  const client = row.client || {};
  return { ...row, client_name: client.full_name || "Client", client_phone: client.phone || "", lead_id: client.lead_id || null };
}

// filters: { psychologistId?, clientId?, from?, to?, statuses? }
export async function listSessions(filters = {}) {
  const supabase = createClient();
  let query = supabase.from("sessions").select(SESSION_SELECT).order("starts_at", { ascending: false });
  if (filters.psychologistId) query = query.eq("psychologist_id", filters.psychologistId);
  if (filters.clientId) query = query.eq("client_id", filters.clientId);
  if (filters.from) query = query.gte("starts_at", new Date(filters.from).toISOString());
  if (filters.to) query = query.lt("starts_at", new Date(filters.to).toISOString());
  if (filters.statuses && filters.statuses.length) query = query.in("status", filters.statuses);
  const { data, error } = await query.limit(5000);
  if (error) throw error;
  return (data || []).map(mapSession);
}

export async function getSessionByAppointment(appointmentId) {
  const supabase = createClient();
  const { data, error } = await supabase.from("sessions").select(SESSION_SELECT).eq("appointment_id", appointmentId).maybeSingle();
  if (error) throw error;
  return data ? mapSession(data) : null;
}

// Clinical notes are only readable by the session's psychologist and administrators (RLS); others get none.
export async function listSessionNotes(sessionIds) {
  if (!sessionIds.length) return {};
  const supabase = createClient();
  const { data, error } = await supabase.from("session_notes").select("*").in("session_id", sessionIds);
  if (error) throw error;
  const map = {};
  (data || []).forEach((row) => {
    map[row.session_id] = row;
  });
  return map;
}

export async function listSessionHistory(sessionIds) {
  if (!sessionIds.length) return [];
  const supabase = createClient();
  const { data, error } = await supabase
    .from("session_status_history")
    .select("*")
    .in("session_id", sessionIds)
    .order("changed_at", { ascending: true });
  if (error) throw error;
  return data || [];
}

// values: { sessionType?, outcome?, notes? } — only the supplied fields change.
export async function updateSession(sessionId, values) {
  const supabase = createClient();
  const { error } = await supabase.rpc("update_session", {
    p_session_id: sessionId,
    p_session_type: values.sessionType ?? null,
    p_outcome: values.outcome ?? null,
    p_notes: values.notes ?? null,
    p_starts_at: null,
    p_ends_at: null,
  });
  if (error) throw error;
}

/* ----- recommendations ----- */

// filters: { psychologistId?, clientId?, statuses? }
export async function listRecommendations(filters = {}) {
  const supabase = createClient();
  let query = supabase
    .from("follow_up_recommendations")
    .select(RECOMMENDATION_SELECT)
    .order("recommended_date", { ascending: true });
  if (filters.psychologistId) query = query.eq("psychologist_id", filters.psychologistId);
  if (filters.clientId) query = query.eq("client_id", filters.clientId);
  if (filters.statuses && filters.statuses.length) query = query.in("status", filters.statuses);
  const { data, error } = await query.limit(5000);
  if (error) throw error;
  return (data || []).map(mapRecommendation);
}

// values: { sessionId, recommendation, date: "YYYY-MM-DD", time?: "HH:MM", priority? }
export async function createRecommendation(values) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("create_recommendation", {
    p_session_id: values.sessionId,
    p_recommendation: values.recommendation,
    p_recommended_date: values.date,
    p_recommended_time: values.time || null,
    p_priority: values.priority || "Normal",
  });
  if (error) throw error;
  return data;
}

export async function updateRecommendation(id, values) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("update_recommendation", {
    p_id: id,
    p_recommendation: values.recommendation,
    p_recommended_date: values.date,
    p_recommended_time: values.time || null,
    p_priority: values.priority || "Normal",
  });
  if (error) throw error;
  return data;
}

// status: "Completed" | "Dismissed"
export async function closeRecommendation(id, status, outcome) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("close_recommendation", { p_id: id, p_status: status, p_outcome: outcome });
  if (error) throw error;
  return data;
}

// Open recommendations whose date has passed are overdue.
export function recommendationState(rec, now = new Date()) {
  if (rec.status !== "Open") return rec.status.toLowerCase();
  const due = new Date(`${rec.recommended_date}T${rec.recommended_time || "23:59"}`);
  return due.getTime() < now.getTime() ? "overdue" : "open";
}

/* ----- daily session counts (items 12-14) ----- */

const MISSING_VIEW = new Set(["PGRST205", "42P01"]);

/* Completed ("handled") sessions per psychologist on one day: { [psychologistId]: { total, newSessions, followUps } }.
   Same as listSessionCountsForRange with from = to = day.
   Reads public.psychologist_daily_session_counts (migration 202612040004, security_invoker so RLS applies).
   Until that view exists, the same numbers are counted here from public.sessions with the same definition:
   status Completed, day = local day of starts_at, follow-up = session_type 'Follow-up' (strict definition).
   day: "YYYY-MM-DD". psychologistId: optional (a psychologist only ever sees their own rows anyway). */
export async function listDailySessionCounts({ day, psychologistId = null }) {
  return listSessionCountsForRange({ from: day, to: day, psychologistId });
}

/* The same totals summed over a range of clinic days, from and to "YYYY-MM-DD", both included. One view row exists per
   psychologist per day, so a long range is read page by page (the API returns at most 1000 rows per request). */
const COUNT_PAGE = 1000;
export async function listSessionCountsForRange({ from, to, psychologistId = null }) {
  const supabase = createClient();
  const rows = [];
  for (let offset = 0; ; offset += COUNT_PAGE) {
    let query = supabase
      .from("psychologist_daily_session_counts")
      .select("psychologist_id, session_date, total_sessions, new_sessions, follow_up_sessions")
      .gte("session_date", from)
      .lte("session_date", to)
      .order("session_date", { ascending: true })
      .order("psychologist_id", { ascending: true })
      .range(offset, offset + COUNT_PAGE - 1);
    if (psychologistId) query = query.eq("psychologist_id", psychologistId);
    const { data, error } = await query;
    if (error) {
      if (!MISSING_VIEW.has(error.code)) throw error;
      // View not deployed: count from the sessions themselves with the view's definition.
      const start = new Date(`${from}T00:00`);
      const last = new Date(`${to}T00:00`);
      const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
      const sessions = await listSessions({ psychologistId, from: start, to: end, statuses: ["Completed"] });
      return { counts: countCompletedSessions(sessions), source: "browser" };
    }
    rows.push(...(data || []));
    if (!data || data.length < COUNT_PAGE) break;
  }
  return { counts: sumDailyCountRows(rows), source: "view" };
}
