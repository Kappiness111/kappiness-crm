"use client";

import Icon from "../Icon";
import { MIN_SESSIONS_PER_DAY, sessionCountText } from "../../lib/sessionTarget";

/* Red alert: psychologists with fewer than MIN_SESSIONS_PER_DAY sessions.
   One day: items=[{ id, name, booked }] with dayLabel ("today", "tomorrow", "on Monday 21 December").
   Several days in one compact box: groups=[{ label: "Today", items }, { label: "Tomorrow", items }].
   With `self`, the wording is for the psychologist themself (one item). */
export default function LowSessionsAlert({ items = [], groups = null, dayLabel = "today", self = false, actionLabel = "", onAction = null }) {
  const rows = groups ? groups.filter((group) => group.items.length) : items.length ? [{ label: "", items }] : [];
  if (!rows.length) return null;

  let title;
  if (self) title = `Only ${items[0].booked} session${items[0].booked === 1 ? "" : "s"} booked ${dayLabel}`;
  else if (groups) title = `Fewer than ${MIN_SESSIONS_PER_DAY} sessions booked`;
  else title = `${items.length} psychologist${items.length === 1 ? " has" : "s have"} fewer than ${MIN_SESSIONS_PER_DAY} sessions ${dayLabel}`;

  return (
    <div className="low-sessions" role="alert">
      <Icon name="alert" />
      <div className="low-sessions-body">
        <strong>{title}</strong>
        {self ? (
          <span>The daily target is {MIN_SESSIONS_PER_DAY} sessions. Staff have been alerted to fill the open slots.</span>
        ) : (
          rows.map((group) => (
            <ul key={group.label || "day"}>
              {group.label ? <li className="low-sessions-day">{group.label}</li> : null}
              {group.items.map((item) => (
                <li key={item.id}>
                  {item.name} <b>{sessionCountText(item.booked)}</b>
                </li>
              ))}
            </ul>
          ))
        )}
      </div>
      {onAction && actionLabel ? (
        <button type="button" className="low-sessions-btn" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
