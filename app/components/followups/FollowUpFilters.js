"use client";

import { FOLLOW_UP_FILTER_STATUSES, FOLLOW_UP_TYPE_META, FOLLOW_UP_TYPES } from "../../lib/followUpsApi";

// Plural wording for the filter (the stored values stay "Type A" / "Type B").
const TYPE_FILTER_LABEL = { "Type A": "Next sessions", "Type B": "Clients to contact" };

export const EMPTY_FOLLOW_UP_FILTERS = { psychologistId: "", status: "", type: "", dueOn: "" };

/* Filters for follow-ups: psychologist, status, type and one due date ("Due on", with a clear button). Uses the existing .toolbar styles.
   show: which filters to render, e.g. { psychologist: true, type: false }. statuses: the status choices. */
export default function FollowUpFilters({
  value,
  onChange,
  psychologistNames = {},
  show = {},
  statuses = FOLLOW_UP_FILTER_STATUSES,
  count = null,
  idPrefix = "fu",
  search = null, // optional search box rendered first
}) {
  const set = (key) => (event) => onChange({ ...value, [key]: event.target.value });
  const psychologists = Object.entries(psychologistNames).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const active = Object.values(value).some(Boolean);

  return (
    <div className="toolbar">
      {search}
      {show.psychologist !== false && psychologists.length > 0 && (
        <select value={value.psychologistId} onChange={set("psychologistId")} aria-label="Filter by psychologist">
          <option value="">All psychologists</option>
          {psychologists.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
      {show.status !== false && (
        <select value={value.status} onChange={set("status")} aria-label="Filter by status">
          <option value="">All statuses</option>
          {statuses.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      )}
      {show.type !== false && (
        <select value={value.type} onChange={set("type")} aria-label="Follow-up kind">
          <option value="">All follow-ups</option>
          {FOLLOW_UP_TYPES.map((type) => (
            <option key={type} value={type}>
              {TYPE_FILTER_LABEL[type] || FOLLOW_UP_TYPE_META[type].label}
            </option>
          ))}
        </select>
      )}
      {show.date !== false && (
        <>
          <label htmlFor={`${idPrefix}-due`} className="muted">
            Due on
          </label>
          <input id={`${idPrefix}-due`} type="date" value={value.dueOn} onChange={set("dueOn")} style={{ width: "auto" }} />
          {value.dueOn && (
            <button type="button" className="btn btn-sm" onClick={() => onChange({ ...value, dueOn: "" })} aria-label="Clear the due date">
              Clear date
            </button>
          )}
        </>
      )}
      {active && (
        <button type="button" className="btn btn-sm" onClick={() => onChange({ ...EMPTY_FOLLOW_UP_FILTERS })}>
          Clear filters
        </button>
      )}
      <span className="spacer" />
      {count !== null && <span className="count">{count}</span>}
    </div>
  );
}
