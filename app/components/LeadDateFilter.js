"use client";

import { useEffect, useRef } from "react";
import Icon from "./Icon";
import MonthGrid from "./MonthGrid";
import { addDays, isSameDay, startOfDay } from "../lib/calendar";

const FIELDS = [
  { id: "created_at", label: "Added on", legend: "Leads added that day" },
  { id: "next_follow_up_at", label: "Follow-up on", legend: "Follow-ups due that day" },
];

/* Leads page date filter: one button in the toolbar; the month calendar opens in a small pop-up.
   field: "created_at" | "next_follow_up_at"; day: the chosen Date or null; countFor(day) -> leads on that day. */
export default function LeadDateFilter({ field, onField, day, onDay, open, onOpen, anchor, onAnchor, today, countFor }) {
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => ref.current && !ref.current.contains(event.target) && onOpen(false);
    const onKey = (event) => event.key === "Escape" && onOpen(false);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onOpen]);

  const current = FIELDS.find((item) => item.id === field) || FIELDS[0];
  const label = day
    ? `${field === "created_at" ? "Added" : "Follow-up"} ${day.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`
    : "Any date";
  const base = today || startOfDay(new Date());
  const pick = (value) => {
    onDay(value);
    if (value) onOpen(false);
  };

  return (
    <div className="ldf" ref={ref}>
      <button
        type="button"
        className={`ldf-btn ${day ? "is-set" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
      >
        <Icon name="calendar" />
        <span>{label}</span>
        <Icon name="chevronDown" />
      </button>
      {day && (
        <button type="button" className="ldf-clear" aria-label="Clear the date filter" onClick={() => onDay(null)}>
          <Icon name="close" />
        </button>
      )}

      {open && (
        <div className="ldf-pop" role="dialog" aria-label="Filter leads by date">
          <div className="seg ldf-seg" role="group" aria-label="Which date">
            {FIELDS.map((item) => (
              <button key={item.id} type="button" aria-pressed={field === item.id} onClick={() => onField(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="ldf-quick">
            <button type="button" className={day && isSameDay(day, base) ? "is-on" : ""} onClick={() => pick(base)}>
              Today
            </button>
            <button type="button" className={day && isSameDay(day, addDays(base, 1)) ? "is-on" : ""} onClick={() => pick(addDays(base, 1))}>
              Tomorrow
            </button>
            <button type="button" className={day && isSameDay(day, addDays(base, -1)) ? "is-on" : ""} onClick={() => pick(addDays(base, -1))}>
              Yesterday
            </button>
          </div>
          <MonthGrid
            anchor={anchor}
            onAnchorChange={onAnchor}
            selected={day}
            today={base}
            getMeta={(date) => ({ count: countFor(date) })}
            onSelect={(date) => pick(day && isSameDay(day, date) ? null : date)}
            legend={current.legend}
          />
        </div>
      )}
    </div>
  );
}
