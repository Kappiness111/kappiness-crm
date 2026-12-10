/* Supabase calls for psychologist incentives (migration 20261207120000).
   Reads go through RLS: an administrator sees every psychologist, a psychologist only their own rows.
   Overtime and month closing go through admin-only database functions; nothing here writes a table directly. */

import { createClient } from "../../utils/supabase/client";
import { INCENTIVE_START_MONTH, normalizeIncentiveRow, schemeRows } from "./incentives";

const MONTH_COLUMNS =
  "psychologist_id, month, completed_sessions, goal_sessions, goal_met, base_amount, f5_clients, f5_amount, f10_clients, f10_amount, f5_adjustment, f10_adjustment, adjustment_amount, overtime_hours, overtime_amount, total_amount, is_closed, closed_at, closed_by_name";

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
