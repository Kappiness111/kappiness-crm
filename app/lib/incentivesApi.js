import { createClient } from "../../utils/supabase/client";
import { isMissingBackend, listAppointments } from "./appointmentsApi";
import { sessionKind } from "./checklistApi";

/* Incentive targets (migration 20261204130000_incentive_targets.sql).
     incentive_targets   one row per psychologist: period (week | month | quarter), sessions_target, notes.
   Rules confirmed with management: only Completed sessions count; each psychologist has their own target;
   a psychologist sees only their own progress, admins see everyone's and set the targets (row-level security).
   Completed sessions are counted from the appointment records, never stored, so the numbers always agree. */

const TABLE = "incentive_targets";
const DAY = 86400000;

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

/* The current period containing `now`, in local (clinic) days: { start, end, label, daysLeft, totalDays }.
   end is exclusive. Week starts Monday; quarters are Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec. */
export function periodRange(period, now = new Date()) {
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
  } else if (period === "quarter") {
    const q = Math.floor(today.getMonth() / 3);
    start = new Date(today.getFullYear(), q * 3, 1);
    end = new Date(today.getFullYear(), q * 3 + 3, 1);
    const fmt = (d) => d.toLocaleDateString("en-GB", { month: "short" });
    label = `${fmt(start)} – ${fmt(new Date(end.getFullYear(), end.getMonth() - 1, 1))} ${start.getFullYear()}`;
  } else {
    start = new Date(today.getFullYear(), today.getMonth(), 1);
    end = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    label = start.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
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
