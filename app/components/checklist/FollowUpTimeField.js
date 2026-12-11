"use client";

import { useEffect, useState } from "react";
import { formatTime } from "../../lib/leads";
import { listFreeFollowUpSlots } from "../../lib/sessionFollowUpApi";

/* Follow-up time for the psychologist's "Follow-up recommended" decision: the day's free times as buttons.
   Tap one to choose it, tap it again to clear. Free times come from listFreeFollowUpSlots (weekly availability
   minus leave / blocked periods, booked appointments and held follow-up slots, within the daily follow-up
   capacity, using the session's service length). The database checks the slot again when it is held (Tentative).
   context: getSessionContext() result. date: "YYYY-MM-DD" (today or later). value: ISO start or "".
   onChange(isoStartOrEmpty). refreshKey: change it to load the free times again. */
export default function FollowUpTimeField({ id, context, date, value = "", onChange, refreshKey = 0, disabled = false }) {
  const key = context && date ? `${context.id}|${date}|${refreshKey}` : "";
  const [free, setFree] = useState({ key: "", slots: [], capacityFull: false, error: "" });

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
  const chosenKey = chosen ? chosen.toISOString() : "";

  return (
    <div className="field">
      <span className="field-label" id={`${id}-label`}>
        Follow-up time
      </span>
      {!date ? (
        <p className="field-hint">Choose a follow-up date first.</p>
      ) : loading ? (
        <p className="field-hint">Checking free times…</p>
      ) : free.error ? (
        <p className="field-error" role="alert">
          {free.error}
        </p>
      ) : free.capacityFull ? (
        <p className="field-error" role="alert">
          The follow-up slots for this day are full. Choose another date.
        </p>
      ) : free.slots.length === 0 ? (
        <p className="field-error" role="alert">
          No free times on this day. Choose another date.
        </p>
      ) : (
        <div className="fu-slots" role="radiogroup" aria-labelledby={`${id}-label`} id={id}>
          {free.slots.map((slot) => {
            const iso = slot.start.toISOString();
            const selected = iso === chosenKey;
            return (
              <button
                key={iso}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`fu-slot ${selected ? "is-selected" : ""}`}
                disabled={disabled}
                onClick={() => onChange(selected ? "" : iso)}
              >
                {formatTime(slot.start)}
              </button>
            );
          })}
        </div>
      )}
      {chosen && !loading && !free.slots.some((slot) => slot.start.toISOString() === chosenKey) && date && !free.error && (
        <p className="field-hint">Held now: {formatTime(chosen)}. Tap a free time to change it.</p>
      )}
    </div>
  );
}
