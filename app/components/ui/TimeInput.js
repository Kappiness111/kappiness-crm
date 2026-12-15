"use client";

/* 12-hour time picker: hour, minute and AM / PM. Replaces <input type="time">, which shows a 24-hour clock on
   many computers. value and onChange use "HH:MM" (24-hour, what the database stores) or "" when no hour is picked.
   onChange receives an event-like object ({ target: { value } }) so it drops into existing change handlers. */

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const pad = (n) => String(n).padStart(2, "0");

function split(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
  if (!match) return { hour: "", minute: "00", pm: false };
  const h24 = Number(match[1]);
  return { hour: String(h24 % 12 === 0 ? 12 : h24 % 12), minute: match[2], pm: h24 >= 12 };
}

function join(hour, minute, pm) {
  if (!hour) return "";
  const h12 = Number(hour) % 12; // 12 -> 0
  return `${pad(h12 + (pm ? 12 : 0))}:${minute}`;
}

export default function TimeInput({ id, value = "", onChange, step = 5, disabled = false, invalid = false, describedBy, defaultPm = false }) {
  const parts = split(value);
  const pm = value ? parts.pm : defaultPm;
  const minutes = [];
  for (let m = 0; m < 60; m += step) minutes.push(pad(m));
  if (!minutes.includes(parts.minute)) minutes.push(parts.minute);
  minutes.sort();

  const emit = (next) => onChange && onChange({ target: { value: next, type: "text" } });

  return (
    <span className={`time-input ${invalid ? "is-invalid" : ""}`} role="group" aria-describedby={describedBy}>
      <select
        id={id}
        aria-label="Hour"
        value={parts.hour}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(event) => emit(join(event.target.value, parts.minute, pm))}
      >
        <option value="">--</option>
        {HOURS.map((h) => (
          <option key={h} value={String(h)}>
            {h}
          </option>
        ))}
      </select>
      <span className="time-input-colon" aria-hidden="true">
        :
      </span>
      <select aria-label="Minute" value={parts.minute} disabled={disabled} onChange={(event) => emit(join(parts.hour || "12", event.target.value, pm))}>
        {minutes.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      <span className="time-input-ampm" role="radiogroup" aria-label="AM or PM">
        {[
          ["AM", false],
          ["PM", true],
        ].map(([label, isPm]) => (
          <button
            key={label}
            type="button"
            role="radio"
            aria-checked={pm === isPm}
            className={pm === isPm ? "is-on" : ""}
            disabled={disabled}
            onClick={() => emit(join(parts.hour || "12", parts.minute, isPm))}
          >
            {label}
          </button>
        ))}
      </span>
    </span>
  );
}
