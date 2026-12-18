/* Shared constants and helpers for the Kappiness CRM lead screens. */

import { normalizePhone } from "./phone.js";

// These values must match the leads_status_check constraint and the update_lead_with_history RPC
// (supabase/migrations/20261123161850_lead_status_workflow_eight_statuses.sql; Previous Client added by
// 20261216120000_lead_previous_client_follow_up_number.sql).
export const STATUSES = [
  "New Lead",
  "Previous Client",
  "Contacted",
  "Interested",
  "Follow-up Required",
  "Awaiting Confirmation",
  "Confirmed",
  "Not Interested",
  "Lost Lead",
];
// Closed leads stay in the CRM for reporting, but drop out of follow-up reminders.
export const CLOSED_STATUSES = ["Not Interested", "Lost Lead"];
export const DEFAULT_STATUS = "New Lead";
// Leads in these statuses have no confirmed appointment yet.
export const UNCONFIRMED_STATUSES = ["New Lead", "Previous Client", "Contacted", "Interested", "Follow-up Required", "Awaiting Confirmation"];
export const CONFIRMED_STATUS = "Confirmed";
// A returning client's enquiry. Open, like New Lead; it needs the number of follow-ups already taken.
export const PREVIOUS_CLIENT_STATUS = "Previous Client";
export const LOST_STATUS = "Lost Lead";
// Both closed statuses need a reason (leads.not_converted_reason); the database refuses them without one.
export const REASON_REQUIRED_STATUSES = ["Not Interested", "Lost Lead"];

// Allowed lead status changes. Confirmed, Not Interested and Lost Lead are final. The database trigger
// enforce_lead_workflow (migration 20261123150448) applies the same table, so this only keeps the menus honest.
export const STATUS_TRANSITIONS = {
  "New Lead": ["Previous Client", "Contacted", "Interested", "Follow-up Required", "Awaiting Confirmation", "Confirmed", "Not Interested", "Lost Lead"],
  "Previous Client": ["Contacted", "Interested", "Follow-up Required", "Awaiting Confirmation", "Confirmed", "Not Interested", "Lost Lead"],
  Contacted: ["Previous Client", "Interested", "Follow-up Required", "Awaiting Confirmation", "Confirmed", "Not Interested", "Lost Lead"],
  Interested: ["Follow-up Required", "Awaiting Confirmation", "Confirmed", "Not Interested", "Lost Lead"],
  "Follow-up Required": ["Contacted", "Interested", "Awaiting Confirmation", "Confirmed", "Not Interested", "Lost Lead"],
  "Awaiting Confirmation": ["Follow-up Required", "Confirmed", "Not Interested", "Lost Lead"],
  Confirmed: [],
  "Not Interested": [],
  "Lost Lead": [],
};

// The current status plus the statuses it may move to, in pipeline order.
export function statusOptions(current) {
  const next = STATUS_TRANSITIONS[current] || [];
  return STATUSES.filter((status) => status === current || next.includes(status));
}

// Explains how an open lead reaches Confirmed when it cannot move there directly. Derived from STATUS_TRANSITIONS:
// every open status can now move to Confirmed directly (migration 20261204140000), so this returns "" for them.
export function confirmPathHint(current) {
  const next = STATUS_TRANSITIONS[current] || [];
  if (next.length === 0 || next.includes(CONFIRMED_STATUS)) return "";
  const steps = next.filter((status) => (STATUS_TRANSITIONS[status] || []).includes(CONFIRMED_STATUS));
  if (steps.length === 0) return "";
  const list = steps.length === 1 ? steps[0] : `${steps.slice(0, -1).join(", ")} or ${steps[steps.length - 1]}`;
  return `To confirm: move to ${list} first, then Confirmed.`;
}

export function canMoveStatus(from, to) {
  return from === to || (STATUS_TRANSITIONS[from] || []).includes(to);
}

// Day 23: a lead can be converted (Confirmed + client + first appointment, one transaction) only from a status that
// may move straight to Confirmed: Interested, Follow-up Required or Awaiting Confirmation. The database
// (convert_lead_to_appointment -> enforce_lead_workflow) applies the same rule.
export function canConvertLead(status) {
  return status !== CONFIRMED_STATUS && (STATUS_TRANSITIONS[status] || []).includes(CONFIRMED_STATUS);
}

/* ----- required fields of the 20261216120000 migration ----- */

// A lead created as New Lead needs its next follow-up date (the database refuses it otherwise). Existing leads can
// still clear it: the rule is only for creation.
export const NEW_LEAD_NEEDS_FOLLOW_UP = "Add a next follow-up date for a new lead.";
export function needsFollowUpDateOnCreate(status) {
  return (status || DEFAULT_STATUS) === DEFAULT_STATUS;
}

// leads.follow_up_number: how many follow-ups a Previous Client has already taken. A whole number 0-999, required
// while the lead is Previous Client and only set or changed in that status; a lead that moves on keeps it.
export const FOLLOW_UP_NUMBER_MIN = 0;
export const FOLLOW_UP_NUMBER_MAX = 999;
export const FOLLOW_UP_NUMBER_REQUIRED = "Enter how many follow-ups this previous client has taken.";

export function isPreviousClient(status) {
  return status === PREVIOUS_CLIENT_STATUS;
}

// "" for an empty field, otherwise the trimmed text the user typed.
function followUpNumberText(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

// The saved value for a form field: an integer, or null when empty.
export function parseFollowUpNumber(value) {
  const text = followUpNumberText(value);
  return /^\d+$/.test(text) ? Number(text) : null;
}

// Error message for the follow-up number of a lead in `status`, or "" when it is fine (or not used).
export function followUpNumberError(value, status) {
  if (!isPreviousClient(status)) return "";
  const text = followUpNumberText(value);
  if (!text) return FOLLOW_UP_NUMBER_REQUIRED;
  if (!/^\d+$/.test(text)) return "Enter a whole number, for example 3.";
  const number = Number(text);
  if (number < FOLLOW_UP_NUMBER_MIN || number > FOLLOW_UP_NUMBER_MAX) {
    return `Enter a number from ${FOLLOW_UP_NUMBER_MIN} to ${FOLLOW_UP_NUMBER_MAX}.`;
  }
  return "";
}

// History text for a changed number ("" when it did not change).
export function followUpNumberChangeText(before, after) {
  const from = parseFollowUpNumber(before);
  const to = parseFollowUpNumber(after);
  if (from === to) return "";
  return from === null ? `Follow-up number set to ${to}` : `Follow-up number changed from ${from} to ${to}`;
}

// The page-level check before a save, like missingReasonMessage: a lead moving into or staying in Previous Client
// needs its number. Returns "" when fine.
export function missingFollowUpNumberMessage(lead, changes) {
  const status = changes.status || lead.status;
  if (!isPreviousClient(status)) return "";
  const number = "follow_up_number" in changes ? changes.follow_up_number : lead.follow_up_number;
  return followUpNumberError(number, status);
}

/* ----- psychologist assignment ----- */

// leads.assigned_psychologist_id -> psychologists.id (added by the migration above).
export const PSYCHOLOGIST_COLUMN = "assigned_psychologist_id";
export const CONFIRM_NEEDS_PSYCHOLOGIST = "Assign a psychologist before setting this lead to Confirmed.";

/* ----- lost reason (stored in the existing leads.not_converted_reason column) ----- */

export const LOST_REASONS = [
  "Not interested",
  "Budget constraints",
  "No response",
  "Chose another service provider",
  "Not suitable for the service",
  "Other",
];
export const LOST_REASON_OTHER = "Other";
export const LOST_DETAIL_LIMIT = 200;

// "Other" is saved as "Other: <explanation>" so the explanation is kept with the reason.
export function buildLostReason(choice, detail = "") {
  if (choice === LOST_REASON_OTHER) return `${LOST_REASON_OTHER}: ${detail.trim()}`;
  return choice || "";
}

// Splits a saved reason back into the dropdown choice and the free-text explanation.
export function parseLostReason(value) {
  const text = (value || "").trim();
  if (!text) return { choice: "", detail: "" };
  if (LOST_REASONS.includes(text) && text !== LOST_REASON_OTHER) return { choice: text, detail: "" };
  const other = /^Other:\s*(.*)$/s.exec(text);
  // Anything else (older free-text reasons) is shown as an "Other" explanation so it is not lost.
  return { choice: LOST_REASON_OTHER, detail: other ? other[1] : text };
}

// Returns { choice?, detail? } error messages for a closed-status reason (Lost Lead by default).
export function validateLostReason(choice, detail = "", status = LOST_STATUS) {
  const errors = {};
  if (!LOST_REASONS.includes(choice)) {
    errors.choice = status === LOST_STATUS ? "Choose why this lead was lost." : "Choose why this lead is not interested.";
  } else if (choice === LOST_REASON_OTHER && !detail.trim()) errors.detail = "Add a short explanation for Other.";
  if (detail.length > LOST_DETAIL_LIMIT) errors.detail = `Keep the explanation under ${LOST_DETAIL_LIMIT} characters.`;
  return errors;
}

/* ----- closed statuses (Not Interested, Lost Lead): one reason mechanism for both ----- */

export function isReasonRequired(status) {
  return REASON_REQUIRED_STATUSES.includes(status);
}

// Field label for the reason of a closed status.
export function reasonLabel(status) {
  return status === LOST_STATUS ? "Lost reason" : `Reason (${status})`;
}

// The dropdown choice and explanation for a lead's saved reason; empty unless the lead is in a closed status.
export function reasonFieldsFor(lead) {
  const parsed = parseLostReason(isReasonRequired(lead.status) ? lead.not_converted_reason : "");
  return { lost_reason: parsed.choice, lost_detail: parsed.detail };
}

// True when a draft's reason differs from the one saved on the lead.
export function reasonEdited(draft, lead) {
  const base = reasonFieldsFor(lead);
  return draft.lost_reason !== base.lost_reason || draft.lost_detail !== base.lost_detail;
}

// Errors for the reason of a draft. Checked when the lead moves into a closed status or its reason is edited,
// so older closed records without a reason stay editable (the database applies the same rule).
export function closedReasonErrors(draft, lead) {
  if (!isReasonRequired(draft.status)) return {};
  if (draft.status === lead.status && !reasonEdited(draft, lead)) return {};
  const found = validateLostReason(draft.lost_reason, draft.lost_detail, draft.status);
  const errors = {};
  if (found.choice) errors.lost_reason = found.choice;
  if (found.detail) errors.lost_detail = found.detail;
  return errors;
}

// What not_converted_reason should hold for a draft: the reason while in a closed status, cleared otherwise.
// An untouched reason on a lead that is already in that status is kept exactly as saved.
export function closedReasonFor(draft, lead) {
  if (!isReasonRequired(draft.status)) return "";
  if (draft.status === lead.status && !reasonEdited(draft, lead)) return lead.not_converted_reason || "";
  return buildLostReason(draft.lost_reason, draft.lost_detail);
}

// not_converted_reason for a save: set when moving into a closed status, cleared when leaving one,
// left out otherwise so other records keep whatever they already hold.
export function reasonChangeFor(fromStatus, toStatus, reason) {
  if (isReasonRequired(toStatus)) return { not_converted_reason: reason };
  if (isReasonRequired(fromStatus)) return { not_converted_reason: "" };
  return {};
}

// History text for a status change; closed statuses include their reason.
export function statusChangeText(fromStatus, toStatus, reason = "") {
  const text = `Status changed from ${fromStatus} to ${toStatus}`;
  return isReasonRequired(toStatus) ? `${text}. Reason: ${reason}` : text;
}

// History text for an edited reason on a lead that stays in its closed status.
export function reasonUpdateText(status, reason) {
  return status === LOST_STATUS ? `Lost reason updated: ${reason}` : `${status} reason updated: ${reason}`;
}

// The page-level check before a save: a lead moving into a closed status needs a reason. Returns "" when fine.
export function missingReasonMessage(lead, changes) {
  if (!isReasonRequired(changes.status) || changes.status === lead.status) return "";
  if ((changes.not_converted_reason || "").trim()) return "";
  return changes.status === LOST_STATUS
    ? "Choose a lost reason before marking this lead as Lost Lead."
    : `Choose a reason before marking this lead as ${changes.status}.`;
}

/* ----- Supabase errors on lead saves ----- */

// Short, specific messages for the lead form and drawer. Full details still go to the console.
export function describeLeadError(error, fallback = "Could not save your changes. Please try again.") {
  const code = error && error.code;
  const text = `${(error && error.message) || ""} ${(error && error.details) || ""}`;
  if (code === "23514" && /leads_status_check/.test(text)) {
    console.error("leads_status_check rejected the status; migration 202611030002 may be missing:", error);
    return "This status can't be saved yet because the database needs an update. Please let your administrator know.";
  }
  if (code === "23514" && /assigned psychologist is not active/i.test(text)) {
    return "The selected psychologist is no longer active. Choose an active psychologist.";
  }
  if (code === "23514") return "One of these values isn't allowed. Please check the form and try again.";
  if (code === "23503") return "The selected psychologist no longer exists. Refresh the page and choose again.";
  if (code === "23502") return "A required field is missing. Please fill in every required field.";
  if (code === "23505") return "A lead with these details already exists.";
  if (code === "42501") return "You do not have permission to save this change. Please ask your administrator to check access.";
  if (code === "PGRST116") return "This lead wasn't updated. It may have been removed, or you may not have permission to edit it.";
  if (code === "PGRST204" || code === "42703") {
    console.error("The leads table is missing a column this change needs:", error);
    return "This change can't be saved yet because the database needs an update. Please let your administrator know.";
  }
  // Raised on purpose by update_lead_with_history with a message written for staff.
  if ((code === "P0001" || code === "22023") && error.message) return error.message;
  return fallback;
}

export const SOURCES = [
  "Google Ad",
  "Meta Ad",
  "Other",
];

export const SERVICES = [
  "Individual counselling",
  "Couples counselling",
  "Family counselling",
  "Child & adolescent",
  "Career guidance",
  "Home counselling",
  "Not sure yet",
];

export const LANGUAGES = ["Malayalam", "English", "Hindi", "Tamil", "Other"];
export const CONTACT_METHODS = ["Call", "WhatsApp", "Other"];
export const CONTACT_TIMES = ["Any time", "Morning", "Afternoon", "Evening"];
export const PRIORITIES = ["Normal", "High", "Urgent"];
export const NOTES_LIMIT = 500;

/* ----- dates ----- */

function pad(value) {
  return String(value).padStart(2, "0");
}

export function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Converts any date value into the format <input type="datetime-local"> needs.
export function toInputValue(value) {
  const date = parseDate(value);
  if (!date) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

// A datetime-local value for `days` from now at 10:00 AM (used by quick picks).
export function quickFollowUpValue(days, now = new Date()) {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  date.setHours(10, 0, 0, 0);
  return toInputValue(date);
}

export function formatDate(value) {
  const date = parseDate(value);
  if (!value) return "Not scheduled";
  if (!date) return value;
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatTime(value) {
  const date = parseDate(value);
  if (!date) return "";
  return date
    .toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true })
    .toUpperCase();
}

export function formatDateTime(value) {
  const date = parseDate(value);
  if (!value) return "Not scheduled";
  if (!date) return value;
  return `${date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}, ${formatTime(value)}`;
}

export function formatShort(value) {
  const date = parseDate(value);
  if (!date) return "";
  return `${date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" })}, ${formatTime(value)}`;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function dayDiff(value, now) {
  const date = parseDate(value);
  if (!date || !now) return null;
  return Math.round((startOfDay(date) - startOfDay(now)) / 86400000);
}

// "overdue" | "today" | "upcoming" | null (closed, unscheduled, or clock not ready)
export function getFollowUpState(lead, now) {
  if (!lead.next_follow_up_at || CLOSED_STATUSES.includes(lead.status)) return null;
  const diff = dayDiff(lead.next_follow_up_at, now);
  if (diff === null) return null;
  if (diff < 0) return "overdue";
  if (diff === 0) return "today";
  return "upcoming";
}

export function dueLabel(lead, now) {
  const diff = dayDiff(lead.next_follow_up_at, now);
  if (diff === null) return "";
  if (diff < 0) return `${Math.abs(diff)} day${Math.abs(diff) > 1 ? "s" : ""} overdue`;
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return formatDate(lead.next_follow_up_at);
}

export function relativeTime(value, now) {
  const date = parseDate(value);
  if (!date) return "";
  if (!now) return formatDateTime(value);

  const minutes = Math.round((now - date) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days > 1 ? "s" : ""} ago`;
  return formatDateTime(value);
}

export function getGreeting(now) {
  if (!now) return "Welcome";
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/* ----- contact ----- */

// wa.me needs the full international number without "+". Built on normalizePhone, so every Indian format the CRM
// accepts (10 digits, 0 + 10 digits, 91 + 10 digits, +91, 0091) and any number entered with + or 00 and its country
// code links to the right chat; an extension is dropped. A number without a recognisable country code returns null
// (no link): guessing its country could open a chat with someone else.
export function whatsappLink(phone) {
  const normalized = normalizePhone(phone);
  return normalized && normalized.startsWith("+") ? `https://wa.me/${normalized.slice(1)}` : null;
}

/* ----- records ----- */

export function nextLeadCode(leads) {
  const highest = leads.reduce((max, lead) => {
    const match = /KAP-(\d+)/.exec(lead.lead_code || "");
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `KAP-${String(highest + 1).padStart(3, "0")}`;
}

export function makeActivity(type, text) {
  return {
    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    text,
    at: new Date().toISOString(),
  };
}

// Chronological activity (oldest first). Older records get a synthetic "created" entry.
export function ensureActivity(lead) {
  if (Array.isArray(lead.activity) && lead.activity.length > 0) return lead.activity;
  return [
    {
      id: `${lead.id}-created`,
      type: "created",
      text: lead.source ? `Lead created from ${lead.source}` : "Lead created",
      at: lead.created_at,
    },
  ];
}

// Newest first, for display.
export function getActivity(lead) {
  return [...ensureActivity(lead)].reverse();
}