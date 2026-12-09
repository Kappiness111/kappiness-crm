"use client";

import { useEffect, useState } from "react";
import TimePickerDial from "../ui/TimePickerDial";
import Icon from "../Icon";
import { formatTime } from "../../lib/leads";
import { listFreeFollowUpSlots } from "../../lib/sessionFollowUpApi";
import styles from "./checklist.module.css";

const pad = (n) => String(n).padStart(2, "0");
const hhmmOf = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/* Follow-up time for the psychologist's "Follow-up required" decision.
   The time field opens TimePickerDial; "Clear" removes a time chosen earlier.
   On OK the time is checked against the psychologist's free follow-up times for `date` (listFreeFollowUpSlots:
   weekly availability minus leave / blocked periods, booked appointments and held follow-up slots, within the
   daily follow-up capacity, using the session's service length). A time that is not free is NOT kept: a message
   lists the nearest free times instead. The database checks the slot again when it is held (Tentative).
   context: getSessionContext() result. date: "YYYY-MM-DD" (today or later). value: ISO start or "".
   onChange(isoStartOrEmpty). refreshKey: change it to load the free times again (for example after a save that
   found the time taken). hour12 is passed to the dial. */
export default function FollowUpTimeField({ id, context, date, value = "", onChange, refreshKey = 0, hour12 = true, disabled = false }) {
  const key = context && date ? `${context.id}|${date}|${refreshKey}` : "";
  const [free, setFree] = useState({ key: "", slots: [], capacityFull: false, error: "" });
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState({ key: "", text: "" });
  const message = note.key === key ? note.text : ""; // a message belongs to one day
  const setMessage = (text) => setNote({ key, text });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    listFreeFollowUpSlots(context, date)
      .then((result) => {
        if (!cancelled) setFree({ key, slots: result.slots, capacityFull: result.capacityFull, error: "" });
      })
      .catch((error) => {
        console.error("Could not load free follow-up times:", error);
        if (!cancelled) setFree({ key, slots: [], capacityFull: false, error: "Free times could not be checked. Try again or choose another date." });
      });
    return () => {
      cancelled = true;
    };
    // context and date are part of key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const loading = Boolean(key) && free.key !== key;
  const chosen = value ? new Date(value) : null;

  function confirm(hhmm) {
    setOpen(false);
    const match = free.slots.find((slot) => hhmmOf(slot.start) === hhmm);
    if (match) {
      setMessage("");
      onChange(match.start.toISOString());
      return;
    }
    // Not free: keep the previous value and suggest the nearest free times.
    const [h, m] = hhmm.split(":").map(Number);
    const wanted = h * 60 + m;
    const nearest = [...free.slots]
      .sort((a, b) => Math.abs(a.start.getHours() * 60 + a.start.getMinutes() - wanted) - Math.abs(b.start.getHours() * 60 + b.start.getMinutes() - wanted))
      .slice(0, 3)
      .sort((a, b) => a.start - b.start);
    const asked = formatTime(new Date(2000, 0, 1, h, m));
    setMessage(
      free.capacityFull
        ? `${asked} cannot be held: the follow-up slots for this day are already full. Choose another date.`
        : nearest.length
          ? `${asked} is not free for this psychologist. Nearest free times: ${nearest.map((slot) => formatTime(slot.start)).join(", ")}.`
          : `${asked} is not free, and there are no free times on this day. Choose another date.`
    );
  }

  return (
    <div className="field">
      <span className="field-label" id={`${id}-label`}>
        Follow-up time
      </span>
      {/* Same box as the date input beside it: 280 x 48 px (checklist.module.css). */}
      <button
        type="button"
        id={id}
        className={styles.followUpTimeButton}
        aria-labelledby={`${id}-label ${id}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled || !key || loading}
        onClick={() => setOpen(true)}
      >
        <span aria-live="polite">{loading ? "Checking free times…" : chosen ? formatTime(chosen) : "Select time"}</span>
        <Icon name="clock" />
      </button>
      {free.error ? (
        <p className="field-error" role="alert">
          {free.error}
        </p>
      ) : message ? (
        <p className="field-error" role="alert">
          {message}
        </p>
      ) : (
        <p className="field-hint">
          {!date
            ? "Choose a follow-up date first."
            : free.capacityFull
            ? "The follow-up slots for this day are already full. Choose another date."
            : "Choose a free time. It will be held as Tentative for the clinic team to confirm."}
        </p>
      )}
      {chosen && (
        <button
          type="button"
          className={`btn btn-sm ${styles.followUpTimeClear}`}
          disabled={disabled}
          onClick={() => {
            setMessage("");
            onChange("");
          }}
        >
          Clear time
        </button>
      )}
      {open && (
        <TimePickerDial
          value={chosen ? hhmmOf(chosen) : free.slots[0] ? hhmmOf(free.slots[0].start) : "09:00"}
          hour12={hour12}
          onCancel={() => setOpen(false)}
          onConfirm={confirm}
        />
      )}
    </div>
  );
}
