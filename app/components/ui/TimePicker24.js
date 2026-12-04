"use client";

/* 24-hour time picker (for example 14:30): an hour list 00–23 and a minute list in 5-minute steps.
   A native <input type="time"> follows the browser's locale and can show AM/PM, so it is not used here.
   value / onChange use "HH:MM" ("" when nothing is chosen). */
const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, index) => String(index * 5).padStart(2, "0"));

export default function TimePicker24({ id, value = "", onChange, disabled = false, invalid = false, label = "Time" }) {
  const [hour = "", minute = ""] = value ? value.split(":") : [];
  const emit = (nextHour, nextMinute) => onChange(nextHour ? `${nextHour}:${nextMinute || "00"}` : "");

  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }} role="group" aria-label={`${label} (24-hour)`}>
      <select id={id} value={hour} disabled={disabled} aria-invalid={invalid} aria-label={`${label}: hour (00–23)`} onChange={(event) => emit(event.target.value, minute)}>
        <option value="">HH</option>
        {HOURS.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
      <span aria-hidden="true">:</span>
      <select value={minute} disabled={disabled || !hour} aria-invalid={invalid} aria-label={`${label}: minutes`} onChange={(event) => emit(hour, event.target.value)}>
        <option value="">MM</option>
        {MINUTES.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
    </span>
  );
}
