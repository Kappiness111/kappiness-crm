/* Psychologist leave requests (psychologist_leave_requests).
   A psychologist asks for whole days off (a week off, one day) or part of a day. The first day off must be at least
   LEAVE_NOTICE_DAYS ahead: a Friday off is requested by Wednesday; asking on Thursday is refused. Staff approve
   (the database blocks exactly that time) or decline. The database checks every rule again. */

import { createClient } from "../../utils/supabase/client";
import { dateKey } from "./calendar";

export const LEAVE_NOTICE_DAYS = 2;

// Earliest date ("YYYY-MM-DD") that can be requested today.
export function earliestLeaveDate(now = new Date()) {
  return dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + LEAVE_NOTICE_DAYS));
}

/* values: { from: "YYYY-MM-DD", to: "YYYY-MM-DD", partDay: boolean, startTime: "HH:MM", endTime: "HH:MM", reason }
   Returns { startsAt, endsAt, errors }. Whole days run from 00:00 of `from` to 00:00 after `to`. */
export function leaveRange(values, now = new Date()) {
  const errors = {};
  const earliest = earliestLeaveDate(now);
  if (!values.from) errors.from = "Choose the first day off.";
  else if (values.from < earliest) {
    errors.from = `Leave must be requested at least ${LEAVE_NOTICE_DAYS} days ahead. The earliest day now is ${new Date(`${earliest}T00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" })}.`;
  }
  let startsAt = null;
  let endsAt = null;
  if (values.partDay) {
    if (!values.startTime || !values.endTime) errors.time = "Choose the start and end time.";
    else if (values.endTime <= values.startTime) errors.time = "The end time must be after the start time.";
    if (values.from) {
      startsAt = new Date(`${values.from}T${values.startTime || "00:00"}`);
      endsAt = new Date(`${values.from}T${values.endTime || "00:00"}`);
    }
  } else {
    const to = values.to || values.from;
    if (values.from && to < values.from) errors.to = "The last day must be on or after the first day.";
    if (values.from && to) {
      startsAt = new Date(`${values.from}T00:00`);
      const last = new Date(`${to}T00:00`);
      endsAt = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
      if ((endsAt - startsAt) / 86400000 > 31) errors.to = "Request at most 31 days at a time.";
    }
  }
  if (values.reason && values.reason.length > 300) errors.reason = "Keep the reason under 300 characters.";
  return { startsAt, endsAt, errors };
}

export async function listLeaveRequests({ psychologistId = null, status = null } = {}) {
  const supabase = createClient();
  let query = supabase.from("psychologist_leave_requests").select("*").order("starts_at", { ascending: true });
  if (psychologistId) query = query.eq("psychologist_id", psychologistId);
  if (status) query = query.eq("status", status);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function requestLeave(startsAt, endsAt, reason = "") {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("request_leave", {
    p_starts_at: startsAt.toISOString(),
    p_ends_at: endsAt.toISOString(),
    p_reason: reason || null,
  });
  if (error) throw error;
  return data;
}

export async function withdrawLeaveRequest(id) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("withdraw_leave_request", { p_id: id });
  if (error) throw error;
  return data;
}

export async function decideLeaveRequest(id, approve, note = "") {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("decide_leave_request", { p_id: id, p_approve: approve, p_note: note || null });
  if (error) throw error;
  return data;
}

// "Fri 18 Dec – Thu 24 Dec" for whole days, "Fri 18 Dec, 14:00–16:00" for part of a day.
export function describeLeave(row) {
  const start = new Date(row.starts_at);
  const end = new Date(row.ends_at);
  const day = (date) => date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const clock = (date) => date.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase();
  const wholeDays = start.getHours() === 0 && start.getMinutes() === 0 && end.getHours() === 0 && end.getMinutes() === 0;
  if (wholeDays) {
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
    const days = Math.round((end - start) / 86400000);
    return dateKey(last) === dateKey(start) ? `${day(start)} (whole day)` : `${day(start)} – ${day(last)} (${days} days)`;
  }
  return `${day(start)}, ${clock(start)}–${clock(end)}`;
}

export function describeLeaveError(error, fallback) {
  if (!error) return fallback;
  if (error.code === "42P01" || /psychologist_leave_requests|request_leave|decide_leave_request/.test(error.message || "")) {
    if (/does not exist|schema cache/i.test(error.message || "")) return "Leave requests are not set up in the database yet.";
  }
  return error.message || fallback;
}
