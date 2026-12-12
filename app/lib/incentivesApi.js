/* Supabase calls for psychologist incentives (migration 20261211184322).
   Reads go through RLS: an administrator sees every psychologist, a psychologist only their own rows.
   Overtime and month closing go through admin-only database functions; nothing here writes a table directly. */

import { createClient } from "../../utils/supabase/client";
import { clinicMonthRange, INCENTIVE_RULES, INCENTIVE_START_MONTH, normalizeIncentiveRow, schemeRows } from "./incentives";

const MONTH_COLUMNS =
  "psychologist_id, month, completed_sessions, goal_sessions, goal_met, base_amount, follow_up_sessions, follow_up_paid_lower, follow_up_paid_higher, follow_up_amount, adjustment_items, adjustment_amount, overtime_hours, overtime_amount, total_amount, is_closed, closed_at, closed_by_name";

// Every scheme month with activity for one psychologist (newest first), or every psychologist for one month.
// Months before the scheme start are never read (the database has none either).
export async function listIncentiveMonths({ psychologistId = null, month = null } = {}) {
  const supabase = createClient();
  let query = supabase
    .from("psychologist_incentive_months")
    .select(MONTH_COLUMNS)
    .gte("month", INCENTIVE_START_MONTH)
    .order("month", { ascending: false });
  if (psychologistId) query = query.eq("psychologist_id", psychologistId);
  if (month) query = query.eq("month", month);
  const { data, error } = await query;
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("Supabase returned an invalid incentives response.");
  return schemeRows(data).map(normalizeIncentiveRow);
}

/* Per-session follow-up incentive of one month (psychologist_incentive_follow_up_items): what a closed month paid, or
   what an open month will pay, with the client's name. Group per client with groupFollowUpItems. */
export async function listFollowUpItems({ psychologistId, month }) {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("psychologist_incentive_follow_up_items")
    .select("month, psychologist_id, client_id, client_name, session_id, session_starts_at, follow_up_number, amount, is_adjustment, is_closed")
    .eq("psychologist_id", psychologistId)
    .eq("month", month)
    .order("session_starts_at", { ascending: true });
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("Supabase returned an invalid follow-up incentive response.");
  return data;
}

// The closing record of a month, or null while it is open.
export async function getMonthClosing(month) {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("incentive_month_closings")
    .select("month, closed_at, closed_by_name")
    .eq("month", month)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// Overtime entries of a month (admin): { [psychologistId]: { hours, note, updated_by_name, updated_at } }.
export async function listOvertime(month) {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("psychologist_overtime_entries")
    .select("psychologist_id, month, hours, note, updated_by_name, updated_at")
    .eq("month", month);
  if (error) throw error;
  const map = {};
  (data || []).forEach((row) => {
    map[row.psychologist_id] = { ...row, hours: Number(row.hours) || 0 };
  });
  return map;
}

// Admin only. hours 0 removes the entry. Refused by the database for closed or future months.
export async function setOvertime({ psychologistId, month, hours, note = null }) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("set_psychologist_overtime", {
    p_psychologist_id: psychologistId,
    p_month: month,
    p_hours: hours,
    p_note: note,
  });
  if (error) throw error;
  return data;
}

// Admin only. Freezes the month's incentives; returns the number of psychologists snapshotted.
export async function closeIncentiveMonth(month) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("close_incentive_month", { p_month: month });
  if (error) throw error;
  return Number(data) || 0;
}

import { isMissingBackend, listAppointments } from "./appointmentsApi";
import { sessionKind } from "./checklistApi";

/* Incentive targets (migration 20261204130000_incentive_targets.sql).
     incentive_targets   one row per psychologist: period (week | month | quarter), sessions_target, notes.
   Rules confirmed with management: only Completed sessions count; each psychologist has their own target;
   a psychologist sees only their own progress, admins see everyone's and set the targets (row-level security).
   Completed sessions are counted from the appointment records, never stored, so the numbers always agree. */

const TABLE = "incentive_targets";
const DAY = 86400000;

/* The goal shown on every progress screen (dashboard ring, top-bar chip, Reports > Incentives, psychologist profile):
   110 Completed sessions per clinic month for every psychologist, the incentive scheme's goal (confirmed 11 Dec 2026).
   The admin-set targets in incentive_targets are no longer shown; the table and the functions below stay for now. */
export const MONTHLY_GOAL_TARGET = Object.freeze({ period: "month", sessions_target: INCENTIVE_RULES.goalSessions, notes: null });

export const INCENTIVE_PERIODS = [
  { id: "week", label: "Weekly", noun: "week" },
  { id: "month", label: "Monthly", noun: "month" },
  { id: "quarter", label: "Quarterly", noun: "quarter" },
];
export const DEFAULT_INCENTIVE_PERIOD = "month";

export function periodNoun(period) {
  const found = INCENTIVE_PERIODS.find((item) => item.id === period);
  return found ? found.noun : "month";
}

/* The current period containing `now`: { start, end, label, daysLeft, totalDays }. end is exclusive.
   "month" is the clinic's calendar month (Asia/Kolkata), the same month the incentive scheme counts; weeks (starting
   Monday) and quarters (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec) use the browser's local days. */
export function periodRange(period, now = new Date()) {
  if (period !== "week" && period !== "quarter") return clinicMonthRange(now);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start;
  let end;
  let label;
  if (period === "week") {
    start = new Date(today);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
    const fmt = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    label = `${fmt(start)} – ${fmt(last)}`;
  } else {
    const q = Math.floor(today.getMonth() / 3);
    start = new Date(today.getFullYear(), q * 3, 1);
    end = new Date(today.getFullYear(), q * 3 + 3, 1);
    const fmt = (d) => d.toLocaleDateString("en-GB", { month: "short" });
    label = `${fmt(start)} – ${fmt(new Date(end.getFullYear(), end.getMonth() - 1, 1))} ${start.getFullYear()}`;
  }
  const totalDays = Math.round((end - start) / DAY);
  const daysLeft = Math.max(0, Math.round((end - today) / DAY)); // today included
  return { start, end, label, totalDays, daysLeft };
}

/* Progress for one psychologist from their appointments (any statuses; only Completed in the period count). */
export function computeProgress(target, appointments, now = new Date()) {
  const period = (target && target.period) || DEFAULT_INCENTIVE_PERIOD;
  const range = periodRange(period, now);
  const completed = appointments.filter((item) => {
    if (item.status !== "Completed") return false;
    const at = new Date(item.starts_at);
    return at >= range.start && at < range.end;
  });
  const followUps = completed.filter((item) => sessionKind(item).followUp).length;
  const required = target ? Number(target.sessions_target) || 0 : 0;
  const done = completed.length;
  const remaining = Math.max(0, required - done);
  const elapsedDays = range.totalDays - range.daysLeft; // full days before today
  // Expected by now if sessions were spread evenly; used to say ahead / on track / behind.
  const expected = required ? Math.round((required * elapsedDays) / range.totalDays) : 0;
  let pace = "none";
  if (required) {
    if (done >= required) pace = "achieved";
    else if (done >= expected) pace = "on-track";
    else pace = "behind";
  }
  return {
    period,
    range,
    required,
    completed: done,
    followUps,
    newSessions: done - followUps,
    remaining,
    percent: required ? Math.min(100, Math.round((done / required) * 100)) : null,
    perDayNeeded: remaining && range.daysLeft ? Math.ceil((remaining / range.daysLeft) * 10) / 10 : 0,
    expected,
    pace,
  };
}

export const PACE_LABELS = {
  achieved: "Target reached",
  "on-track": "On track",
  behind: "Behind pace",
  none: "No target set",
};

// Targets the signed-in user may see: all for admins, their own for a psychologist, none for other staff.
export async function listIncentiveTargets() {
  const supabase = createClient();
  const { data, error } = await supabase.from(TABLE).select("*");
  if (error) {
    if (isMissingBackend(error)) return { supported: false, rows: [] };
    throw error;
  }
  return { supported: true, rows: data || [] };
}

// Admin only (row-level security refuses anyone else). Creates or replaces one psychologist's target.
export async function saveIncentiveTarget(psychologistId, { sessionsTarget, period, notes = "" }) {
  const value = Number(sessionsTarget);
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error("Enter a target between 1 and 1000 sessions.");
  if (!INCENTIVE_PERIODS.some((item) => item.id === period)) throw new Error("Choose weekly, monthly or quarterly.");
  const supabase = createClient();
  const { data, error } = await supabase
    .from(TABLE)
    .upsert(
      { psychologist_id: psychologistId, sessions_target: value, period, notes: notes.trim() ? notes.trim().slice(0, 300) : null },
      { onConflict: "psychologist_id" }
    )
    .select()
    .single();
  if (error) {
    if (error.code === "42501") throw new Error("Only admins can set incentive targets.");
    throw error;
  }
  return data;
}

export async function removeIncentiveTarget(psychologistId) {
  const supabase = createClient();
  const { error, count } = await supabase.from(TABLE).delete({ count: "exact" }).eq("psychologist_id", psychologistId);
  if (error) throw error;
  if (count === 0) throw new Error("Only admins can remove incentive targets.");
}

export async function isCrmAdmin() {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("is_crm_admin");
  if (error) return false;
  return data === true;
}

// Completed appointments from the start of the earliest period in use, for one psychologist or everyone.
export function listCompletedSince(from, psychologistId = null) {
  return listAppointments({ from, statuses: ["Completed"], ...(psychologistId ? { psychologistId } : {}) });
}

// The earliest period start among these targets (so one query covers every period shown).
export function earliestStart(targets, now = new Date()) {
  const periods = new Set((targets.length ? targets : [{ period: DEFAULT_INCENTIVE_PERIOD }]).map((t) => t.period));
  return [...periods].map((p) => periodRange(p, now).start).reduce((a, b) => (a < b ? a : b));
}
