"use client";

import Icon from "./Icon";
import { addMonthsClamped, isSameDay, monthGrid } from "../lib/calendar";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// Follow-ups not booked yet: dashed outline (same convention as the other calendars).
const FOLLOW_UP_MARK = { background: "var(--surface)", color: "var(--text-2)", outline: "1px dashed var(--warning-dot)", outlineOffset: -1 };

/* Month calendar. getMeta(day) -> { available, count, disabled, followUps }.
   available = the day has bookable slots, count = appointments already on the day,
   followUps (optional) = assigned follow-ups not booked yet on the day (dashed marker; legend shown only when given).
   legend (optional) = text for the count badge instead of the booking legend (for example on the Leads page). */
export default function MonthGrid({ anchor, onAnchorChange, selected, onSelect, getMeta, today, showFollowUps = false, legend = "" }) {
  const weeks = monthGrid(anchor);
  const title = anchor.toLocaleDateString("en-GB", { month: "long", year: "numeric" });

  return (
    <div className="cal">
      <div className="cal-head">
        <button type="button" className="cal-nav" aria-label="Previous month" onClick={() => onAnchorChange(addMonthsClamped(anchor, -1))}>
          <Icon name="chevronLeft" />
        </button>
        <strong className="cal-title">{title}</strong>
        <button type="button" className="cal-nav next" aria-label="Next month" onClick={() => onAnchorChange(addMonthsClamped(anchor, 1))}>
          <Icon name="chevronRight" />
        </button>
      </div>

      <div className="cal-grid cal-weekdays" aria-hidden="true">
        {WEEKDAYS.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>

      <div className="cal-grid">
        {weeks.flat().map((day) => {
          const meta = getMeta(day) || {};
          const outside = day.getMonth() !== anchor.getMonth();
          const classes = [
            "cal-day",
            outside ? "outside" : "",
            selected && isSameDay(day, selected) ? "selected" : "",
            today && isSameDay(day, today) ? "today" : "",
            meta.available ? "has-slots" : "",
            meta.count ? "has-appts" : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <button
              type="button"
              key={day.toISOString()}
              className={classes}
              disabled={Boolean(meta.disabled)}
              aria-pressed={Boolean(selected && isSameDay(day, selected))}
              aria-label={`${day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}${
                meta.available ? ", slots available" : ""
              }${meta.count ? `, ${meta.count} appointment${meta.count > 1 ? "s" : ""}` : ""}${
                meta.followUps ? `, ${meta.followUps} follow-up${meta.followUps > 1 ? "s" : ""} not booked yet` : ""
              }`}
              onClick={() => onSelect(day)}
            >
              <span className="cal-num">{day.getDate()}</span>
              {/* Markers sit in their own row under the date, so they never cover it. */}
              <span className="cal-marks" aria-hidden="true">
                {meta.available ? <span className="cal-dot" /> : null}
                {meta.count ? <span className="cal-count">{meta.count}</span> : null}
                {meta.followUps ? (
                  <span className="cal-count" style={FOLLOW_UP_MARK}>
                    {meta.followUps}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      {legend ? (
        <p className="cal-legend">
          <span className="cal-count">n</span> {legend}
        </p>
      ) : (
      <p className="cal-legend">
        <span className="cal-dot" aria-hidden="true" /> Slots available
        <span className="cal-count">n</span> Booked
        {showFollowUps ? (
          <>
            <span className="cal-count" style={FOLLOW_UP_MARK}>
              n
            </span>{" "}
            Follow-ups not booked yet
          </>
        ) : null}
      </p>
      )}
    </div>
  );
}