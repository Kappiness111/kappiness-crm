/* Server-side lead date filter (Task 1 migration 20261216110000, public.list_leads_by_date).

   Filters leads by created_at or next_follow_up_at over whole clinic days (Asia/Kolkata): from 00:00 IST on `from`
   to the end of `to`, both inclusive. Either bound may be left out, not both. The database applies the caller's
   access rules (only active CRM staff see leads). Dates are plain "YYYY-MM-DD" clinic days, never browser-local
   times, so the result does not depend on the computer's time zone. */

export const LEAD_DATE_FIELDS = ["created_at", "next_follow_up_at"];
export const CLINIC_TIME_ZONE = "Asia/Kolkata";

// True for a real calendar date written as YYYY-MM-DD.
export function isDayKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// The clinic day ("YYYY-MM-DD", Asia/Kolkata) of a moment, e.g. for "today" in a filter.
export function clinicDayKey(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return "";
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
}

// RPC arguments for a filter { field, from, to }, or { error } with a message for staff.
export function leadDateFilterArgs({ field, from = "", to = "" } = {}) {
  if (!LEAD_DATE_FIELDS.includes(field)) return { error: "Choose Created or Next follow-up." };
  const start = from || null;
  const end = to || null;
  if (!start && !end) return { error: "Choose a start date, an end date or both." };
  if ((start && !isDayKey(start)) || (end && !isDayKey(end))) return { error: "Enter dates as YYYY-MM-DD." };
  if (start && end && start > end) return { error: "The start date must not be after the end date." };
  return { args: { p_date_field: field, p_from: start, p_to: end } };
}

// Leads for a filter, newest created first (created_at) or soonest follow-up first (next_follow_up_at).
// supabase: a client from utils/supabase/client. Throws on a bad filter or a database error.
export async function listLeadsByDate(supabase, filter) {
  const { args, error: invalid } = leadDateFilterArgs(filter);
  if (invalid) throw new Error(invalid);
  const { data, error } = await supabase.rpc("list_leads_by_date", args);
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}
