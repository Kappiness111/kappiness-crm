"use client";

import { useState } from "react";
import { formatClock } from "../../lib/calendar";

/* "Custom time" next to the slot buttons, for sessions that start off the usual grid (3:45, 4:15 …).
   check(time "HH:MM") -> { slot, error } (see checkCustomTime). onPick(slot) is called with the checked slot,
   onPick(null) clears it. selected: the custom slot currently chosen, or null. */
export default function CustomTimePicker({ id, check, selected = null, onPick, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState("");
  const [error, setError] = useState("");

  function apply(event) {
    if (event) event.preventDefault();
    const result = check(time);
    if (!result.slot) {
      setError(result.error);
      return;
    }
    setError("");
    setOpen(false);
    onPick(result.slot);
  }

  if (selected && !open) {
    return (
      <div className="ct-chosen" role="status">
        <span className="ct-chosen-time">
          {formatClock(selected.start)} – {formatClock(selected.end)}
        </span>
        <span className="ct-tag">Custom</span>
        <button
          type="button"
          className="ct-link"
          disabled={disabled}
          onClick={() => {
            setTime(`${String(selected.start.getHours()).padStart(2, "0")}:${String(selected.start.getMinutes()).padStart(2, "0")}`);
            setOpen(true);
          }}
        >
          Change
        </button>
        <button type="button" className="ct-link" disabled={disabled} onClick={() => onPick(null)}>
          Clear
        </button>
      </div>
    );
  }

  if (!open) {
    return (
      <button type="button" className="ct-open" disabled={disabled} onClick={() => setOpen(true)}>
        <span aria-hidden="true">＋</span> Custom time
      </button>
    );
  }

  return (
    <div className="ct-box">
      <label className="ct-label" htmlFor={id}>
        Custom start time
      </label>
      <div className="ct-row">
        <input
          id={id}
          type="time"
          step={300}
          value={time}
          disabled={disabled}
          autoFocus
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            setTime(event.target.value);
            setError("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") apply(event);
          }}
        />
        <button type="button" className="primary-button ct-use" disabled={disabled || !time} onClick={apply}>
          Use
        </button>
        <button
          type="button"
          className="ct-link"
          onClick={() => {
            setOpen(false);
            setError("");
          }}
        >
          Cancel
        </button>
      </div>
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
