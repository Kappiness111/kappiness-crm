import { dateKey } from "./calendar.js";
import { CLOSED_FOLLOW_UP_STATUSES } from "./followUpStatuses.js";

export function getLocalDateKey(value) {
  const dateValue = String(value || "").trim();
  if (!dateValue) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return dateValue;
  const date = new Date(dateValue);
  return Number.isNaN(date.getTime()) ? "" : dateKey(date);
}

export function getLocalFollowUpDueDate(row) {
  if (!row) return "";
  return getLocalDateKey(row.proposed_starts_at) || getLocalDateKey(row.due_on) || getLocalDateKey(row.due_date);
}

export function getLocalFollowUpDueState(row, today) {
  if (row && CLOSED_FOLLOW_UP_STATUSES.includes(row.status)) return null;
  const dueDate = getLocalFollowUpDueDate(row);
  if (!dueDate) return "No Date";
  if (dueDate < today) return "Overdue";
  if (dueDate === today) return "Due Today";
  return "Later";
}

export function filterFollowUpsByDateView(rows, view, today, selectedDate = "") {
  return rows.filter((row) => {
    const dueDate = getLocalFollowUpDueDate(row);
    if (view === "date") return Boolean(selectedDate) && dueDate === selectedDate;
    const dueState = getLocalFollowUpDueState(row, today);
    if (view === "today") return dueState === "Due Today";
    if (view === "upcoming") return dueState === "Later";
    if (view === "missed") return dueState === "Overdue";
    return true;
  });
}

export function filterSessionsByDecisionView(rows, view, today, selectedDate = "") {
  return rows.filter((row) => {
    const sessionDate = getLocalDateKey(row.starts_at);
    if (view === "date") return Boolean(selectedDate) && sessionDate === selectedDate;
    if (view === "missed") return Boolean(sessionDate) && sessionDate < today;
    return sessionDate === today;
  });
}

export function filterRecommendationsBySessionDate(rows, date) {
  if (!date) return rows;
  return rows.filter((row) => {
    const session = row.recommendation && row.recommendation.session;
    return getLocalDateKey(session && session.starts_at) === date;
  });
}
