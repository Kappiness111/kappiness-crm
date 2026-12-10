"use client";

import { useState } from "react";
import Dialog from "../Dialog";
import Icon from "../Icon";
import styles from "./TimePickerDial.module.css";

/* Clock-style time picker in a dialog headed "Select time".
   - An hour box and a minute box separated by a colon (select one to edit it on the dial); AM / PM in 12-hour mode.
   - A round dial: hours first (1–12, or 00–23 on two rings when hour12 is false); after an hour is chosen it moves to
     the minutes (5-minute steps). A hand points to the selected value.
   - The keyboard icon switches to typing the time; the clock icon switches back.
   - Cancel closes without a change; OK calls onConfirm("HH:MM") in 24-hour form.
   Keyboard: every dial number is a button (Tab / Enter); arrow keys move the selection on the dial.
   value: "HH:MM" (24-hour) or "". hour12 (default true) switches 12-hour display on or off in one place. */

const pad = (n) => String(n).padStart(2, "0");
const MINUTE_STEPS = Array.from({ length: 12 }, (_, i) => i * 5);
const DIAL = 184; // px, the dial's diameter
const OUTER = 75; // radius of the outer ring
const INNER = 50; // radius of the inner ring (24-hour mode)

function parse(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ""));
  if (!match) return { hour: 9, minute: 0 };
  return { hour: Math.min(23, Number(match[1])), minute: Math.min(59, Number(match[2])) };
}

// Position on the dial for slot `index` of 12 (0 = top), at `radius`.
function spot(index, radius) {
  const angle = (index / 12) * 2 * Math.PI;
  return { left: DIAL / 2 + radius * Math.sin(angle), top: DIAL / 2 - radius * Math.cos(angle) };
}

function KeyboardGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <rect x="2.5" y="6" width="19" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6 9.5h1M9 9.5h1M12 9.5h1M15 9.5h1M18 9.5h0.01M6 12.5h1M9 12.5h1M12 12.5h1M15 12.5h1M8 15.2h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export default function TimePickerDial({ value = "", hour12 = true, onConfirm, onCancel, title = "Select time" }) {
  const initial = parse(value);
  const [hour, setHour] = useState(initial.hour); // 0–23
  const [minute, setMinute] = useState(initial.minute); // 0–59
  const [mode, setMode] = useState("hour"); // "hour" | "minute"
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState(() => ({
    hour: hour12 ? String(initial.hour % 12 || 12) : pad(initial.hour),
    minute: pad(initial.minute),
  }));
  const [typedError, setTypedError] = useState("");

  const pm = hour >= 12;
  const shownHour = hour12 ? hour % 12 || 12 : hour;
  const setPeriod = (toPm) => setHour((h) => (toPm ? (h % 12) + 12 : h % 12));

  // Hour dial entries: { value (0–23), label, index (0–11), ring }.
  const hourEntries = hour12
    ? Array.from({ length: 12 }, (_, i) => {
        const label = i === 0 ? 12 : i;
        return { value: (label % 12) + (pm ? 12 : 0), label: String(label), index: i, ring: OUTER };
      })
    : [
        ...Array.from({ length: 12 }, (_, i) => ({ value: i === 0 ? 12 : i, label: String(i === 0 ? 12 : i), index: i, ring: OUTER })),
        ...Array.from({ length: 12 }, (_, i) => ({ value: i === 0 ? 0 : i + 12, label: i === 0 ? "00" : String(i + 12), index: i, ring: INNER })),
      ];
  const minuteEntries = MINUTE_STEPS.map((m, i) => ({ value: m, label: pad(m), index: i, ring: OUTER }));
  const entries = mode === "hour" ? hourEntries : minuteEntries;
  const selected = mode === "hour" ? hour : minute;
  const hand = mode === "hour" ? hourEntries.find((e) => e.value === hour) : { index: minute / 5, ring: OUTER };
  const handAngle = hand ? (hand.index / 12) * 360 : 0;
  const handLength = hand ? hand.ring : OUTER;

  function choose(entry) {
    if (mode === "hour") {
      setHour(entry.value);
      setMode("minute");
    } else {
      setMinute(entry.value);
    }
  }

  function onDialKey(event) {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    if (mode === "hour") {
      setHour((h) => (hour12 ? ((((h % 12) + step + 12) % 12) + (h >= 12 ? 12 : 0)) : (h + step + 24) % 24));
    } else {
      setMinute((m) => (Math.round(m / 5) * 5 + step * 5 + 60) % 60);
    }
  }

  function switchToTyping() {
    setTyped({ hour: hour12 ? String(shownHour) : pad(hour), minute: pad(minute) });
    setTypedError("");
    setTyping(true);
  }

  // Typed values -> 24-hour { hour, minute }, or an error message.
  function readTyped() {
    const h = Number(typed.hour);
    const m = Number(typed.minute);
    if (!/^\d{1,2}$/.test(typed.hour) || !/^\d{1,2}$/.test(typed.minute)) return { error: "Enter the hour and the minutes as numbers." };
    if (hour12 ? h < 1 || h > 12 : h < 0 || h > 23) return { error: hour12 ? "The hour must be from 1 to 12." : "The hour must be from 00 to 23." };
    if (m < 0 || m > 59) return { error: "The minutes must be from 00 to 59." };
    return { hour: hour12 ? (h % 12) + (pm ? 12 : 0) : h, minute: m };
  }

  function confirm() {
    if (typing) {
      const result = readTyped();
      if (result.error) {
        setTypedError(result.error);
        return;
      }
      onConfirm(`${pad(result.hour)}:${pad(result.minute)}`);
      return;
    }
    onConfirm(`${pad(hour)}:${pad(minute)}`);
  }

  const periodToggle = hour12 ? (
    <div className={styles.period} role="radiogroup" aria-label="Morning or afternoon">
      <button type="button" role="radio" aria-checked={!pm} className={!pm ? styles.active : ""} onClick={() => setPeriod(false)}>
        AM
      </button>
      <button type="button" role="radio" aria-checked={pm} className={pm ? styles.active : ""} onClick={() => setPeriod(true)}>
        PM
      </button>
    </div>
  ) : null;

  return (
    <Dialog
      titleId="time-picker-dial-title"
      title={title}
      onClose={onCancel}
      size="time-picker"
      footer={
        <div className={styles.footer}>
          <button
            type="button"
            className={styles.modeToggle}
            onClick={() => (typing ? setTyping(false) : switchToTyping())}
            aria-label={typing ? "Choose the time on the clock" : "Type the time"}
            title={typing ? "Choose on the clock" : "Type the time"}
          >
            {typing ? <Icon name="clock" /> : <KeyboardGlyph />}
          </button>
          <span className={styles.spacer} />
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={confirm}>
            OK
          </button>
        </div>
      }
    >
      <div className={`modal-body ${styles.body}`}>
        {typing ? (
          <div className={styles.readout}>
            <label className={styles.typedField}>
              <input
                className={styles.box}
                inputMode="numeric"
                maxLength={2}
                autoFocus
                value={typed.hour}
                aria-label={hour12 ? "Hour, 1 to 12" : "Hour, 00 to 23"}
                aria-invalid={Boolean(typedError)}
                onChange={(event) => setTyped((t) => ({ ...t, hour: event.target.value.replace(/\D/g, "") }))}
              />
              <span className={styles.caption}>Hour</span>
            </label>
            <span className={styles.colon} aria-hidden="true">
              :
            </span>
            <label className={styles.typedField}>
              <input
                className={styles.box}
                inputMode="numeric"
                maxLength={2}
                value={typed.minute}
                aria-label="Minutes, 00 to 59"
                aria-invalid={Boolean(typedError)}
                onChange={(event) => setTyped((t) => ({ ...t, minute: event.target.value.replace(/\D/g, "") }))}
              />
              <span className={styles.caption}>Minute</span>
            </label>
            {periodToggle}
          </div>
        ) : (
          <div className={styles.readout}>
            <button
              type="button"
              className={`${styles.box} ${mode === "hour" ? styles.boxActive : ""}`}
              aria-pressed={mode === "hour"}
              aria-label={`Hour: ${hour12 ? shownHour : pad(hour)}. Select to change the hour.`}
              onClick={() => setMode("hour")}
            >
              {hour12 ? pad(shownHour) : pad(hour)}
            </button>
            <span className={styles.colon} aria-hidden="true">
              :
            </span>
            <button
              type="button"
              className={`${styles.box} ${mode === "minute" ? styles.boxActive : ""}`}
              aria-pressed={mode === "minute"}
              aria-label={`Minutes: ${pad(minute)}. Select to change the minutes.`}
              onClick={() => setMode("minute")}
            >
              {pad(minute)}
            </button>
            {periodToggle}
          </div>
        )}

        {typing ? (
          typedError ? (
            <p className="field-error" role="alert">
              {typedError}
            </p>
          ) : (
            <p className="field-hint">{hour12 ? "Type the hour (1–12) and the minutes, then choose AM or PM." : "Type the hour (00–23) and the minutes."}</p>
          )
        ) : (
          <div
            className={styles.dial}
            style={{ width: DIAL, height: DIAL }}
            role="group"
            aria-label={mode === "hour" ? "Choose the hour" : "Choose the minutes"}
            onKeyDown={onDialKey}
          >
            <span className={styles.centre} aria-hidden="true" />
            <span
              className={styles.hand}
              aria-hidden="true"
              style={{ height: handLength, transform: `translateX(-50%) rotate(${handAngle}deg)` }}
            />
            {entries.map((entry) => {
              const at = spot(entry.index, entry.ring);
              const isSelected = entry.value === selected;
              return (
                <button
                  key={`${mode}-${entry.ring}-${entry.value}`}
                  type="button"
                  className={`${styles.number} ${entry.ring === INNER ? styles.inner : ""} ${isSelected ? styles.selected : ""}`}
                  style={{ left: at.left, top: at.top }}
                  aria-pressed={isSelected}
                  aria-label={mode === "hour" ? `${entry.label} hours` : `${entry.label} minutes`}
                  onClick={() => choose(entry)}
                >
                  {entry.label}
                </button>
              );
            })}
          </div>
        )}
        <p className="sr-only" aria-live="polite">
          {`Selected time ${hour12 ? `${shownHour}:${pad(minute)} ${pm ? "PM" : "AM"}` : `${pad(hour)}:${pad(minute)}`}`}
        </p>
      </div>
    </Dialog>
  );
}
