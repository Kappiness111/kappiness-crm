"use client";

import { useMemo } from "react";
import DayHeading from "../ui/DayHeading";
import { SESSION_STATUSES } from "../../lib/sessionsApi";
import { sessionStatusLabel } from "../../lib/statusLabels";
import useSessionKindCounts from "./useSessionKindCounts";

// Range filter of the Sessions pages. "daily" shows the selected day; longer ranges keep their existing sort order.
export const SESSION_RANGES = [
  { id: "daily", label: "Daily" },
  { id: "upcoming", label: "Upcoming" },
  { id: "30", label: "Last 30 days" },
  { id: "90", label: "Last 90 days" },
];

// Kind filter (strict definition: a follow-up session has session_type 'Follow-up').
export const SESSION_KINDS = [
  { id: "all", label: "All sessions", count: "total" },
  { id: "new", label: "New sessions", count: "newSessions" },
  { id: "follow-up", label: "Follow-up sessions", count: "followUps" },
];

export const DEFAULT_SESSION_FILTERS = { range: "daily", kind: "all", status: "All" };

/* [from, to) for a range. day: "YYYY-MM-DD" (used by "daily"). to = null means no end. */
export function sessionRangeWindow(range, day, now = new Date()) {
  if (range === "daily") {
    const from = new Date(`${day}T00:00`);
    return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1) };
  }
  if (range === "upcoming") return { from: now, to: null };
  const days = Number(range) || 30;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - days), to: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1) };
}

// true when a session (or appointment's session) of this kind passes the kind filter.
export function matchesKind(kind, followUp) {
  if (kind === "new") return followUp === false;
  if (kind === "follow-up") return followUp === true;
  return true;
}

/* Top of the Sessions pages: the day heading and calendar picker, then range, session kind and independent status filters.
   Picking a date shows that day (Daily).
   showCounts (optional): each kind shows its count, and a line above the list gives new, follow-up and total for
   the selected day or range (the kind filter does not change these numbers). psychologistId limits the counts to
   one psychologist (a psychologist's own sessions); without it they cover everyone the viewer may see. */
export default function SessionsToolbar({
  day,
  range,
  kind,
  status = "All",
  statusCounts = {},
  onDayChange,
  onRangeChange,
  onKindChange,
  onStatusChange,
  showCounts = false,
  psychologistId = null,
}) {
  // Stable window per day / range ("Upcoming" starts now; recomputed when the filters change).
  const window = useMemo(() => sessionRangeWindow(range, day), [range, day]);
  const { counts, error } = useSessionKindCounts({ window, psychologistId, enabled: showCounts });

  return (
    <div style={{ display: "grid", gap: 8, margin: "0 0 12px" }}>
      {/* The selected date, with the day's counts beside it (they wrap below on narrow screens). */}
      <div style={{ display: "flex", alignItems: "center", gap: "8px 16px", flexWrap: "wrap" }}>
        <DayHeading
          day={day}
          showNav={range === "daily"}
          onChange={(next) => {
            onDayChange(next);
            if (range !== "daily") onRangeChange("daily");
          }}
        />
      </div>
      {showCounts && error && <p className="field-error" role="alert">{error}</p>}
      <div className="range-tabs" role="radiogroup" aria-label="Period">
        {SESSION_RANGES.map((item) => (
          <button key={item.id} type="button" role="radio" aria-checked={range === item.id} className={range === item.id ? "is-active" : ""} onClick={() => onRangeChange(item.id)}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="sessions-filter-row">
        <div className="seg" role="group" aria-label="Session kind">
          {SESSION_KINDS.map((item) => (
            <button key={item.id} type="button" aria-pressed={kind === item.id} onClick={() => onKindChange(item.id)}>
              {item.label}
              {showCounts && counts ? <span className="tab-count"> {counts[item.count]}</span> : null}
            </button>
          ))}
        </div>
        {onStatusChange && (
          <select value={status} onChange={(event) => onStatusChange(event.target.value)} aria-label="Filter by status">
            <option value="All">All statuses{statusCounts.All === undefined ? "" : ` (${statusCounts.All})`}</option>
            {SESSION_STATUSES.map((item) => (
              <option key={item} value={item}>
                {sessionStatusLabel(item)}{statusCounts[item] === undefined ? "" : ` (${statusCounts[item]})`}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
