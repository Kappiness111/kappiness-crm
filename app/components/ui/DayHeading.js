"use client";

import { useRef } from "react";
import Icon from "../Icon";
import { dayHeadingLabel } from "../../lib/calendar";

const pad = (n) => String(n).padStart(2, "0");
const shiftKey = (day, delta) => {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + delta);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/* Heading of a day-wise session list: "Today, 14 Nov 2026" with previous / next day buttons and a calendar icon
   button that opens a date picker to jump to any day. day: "YYYY-MM-DD". onChange(day) moves to another day.
   showNav=false hides the previous / next buttons (for a heading inside a longer list). */
export default function DayHeading({ day, onChange, showNav = true, as: Tag = "h2", id }) {
  const inputRef = useRef(null);

  function openPicker() {
    const input = inputRef.current;
    if (!input) return;
    if (typeof input.showPicker === "function") {
      try {
        input.showPicker();
        return;
      } catch {
        // Some browsers refuse showPicker; fall back to focusing the field.
      }
    }
    input.focus();
    input.click();
  }

  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      {showNav && (
        <button type="button" className="icon-btn" onClick={() => onChange(shiftKey(day, -1))} aria-label="Previous day">
          <Icon name="chevronLeft" />
        </button>
      )}
      <Tag id={id} style={{ margin: 0, fontSize: 16 }} aria-live="polite">
        <time dateTime={day}>{dayHeadingLabel(day)}</time>
      </Tag>
      <button type="button" className="icon-btn" onClick={openPicker} aria-label="Choose a date">
        <Icon name="calendar" />
      </button>
      <input
        ref={inputRef}
        type="date"
        value={day}
        aria-label="Go to date"
        onChange={(event) => {
          if (event.target.value) onChange(event.target.value);
        }}
        style={{ position: "absolute", opacity: 0, width: 1, height: 1, pointerEvents: "none" }}
        tabIndex={-1}
      />
      {showNav && (
        <button type="button" className="icon-btn" onClick={() => onChange(shiftKey(day, 1))} aria-label="Next day">
          <Icon name="chevronRight" />
        </button>
      )}
    </div>
  );
}
