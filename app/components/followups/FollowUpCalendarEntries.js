"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatClock24 } from "../../lib/calendar";
import { listFollowUpCalendarEntries } from "../../lib/followUpsApi";

/* Staff calendar, selected day: assigned follow-ups that are NOT booked yet. A held time (Tentative, Pending
   Confirmation, or confirmed without an appointment) is listed at that time; a follow-up with a date but no time is
   listed first as "Follow-up - time to be set". Booked follow-ups are already in the day's appointment list, so they
   are not repeated here. Each entry opens the consolidated Follow-ups page.
   psychologistId: "all" or one psychologist. psychologistNames: { [id]: name }. */
export default function FollowUpCalendarEntries({ day, psychologistId = "all", psychologistNames = {} }) {
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const key = `${+from}|${psychologistId}`;
  const [state, setState] = useState({ key: "", items: [], error: "" });

  useEffect(() => {
    let cancelled = false;
    listFollowUpCalendarEntries({ psychologistId: psychologistId === "all" ? null : psychologistId, from, to })
      .then((items) => {
        if (!cancelled) setState({ key, items, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load follow-ups for the day:", error);
        if (!cancelled) setState({ key, items: [], error: "Follow-ups could not be loaded." });
      });
    return () => {
      cancelled = true;
    };
    // from / to are derived from key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (state.key !== key) return <p className="appt-empty inline">Loading follow-ups…</p>;
  if (state.error) return <p className="field-error" role="alert">{state.error}</p>;
  if (state.items.length === 0) return <p className="appt-empty inline">No follow-ups waiting to be booked on this day.</p>;

  return (
    <ul className="list">
      {state.items.map((entry) => (
        <li key={entry.id} className="list-row" style={{ borderLeft: "3px dashed var(--warning-dot)" }}>
          <span className="when num">{entry.allDay ? "All day" : formatClock24(entry.start)}</span>
          <span className="grow">
            <strong>{entry.clientName}</strong>
            <span>
              {entry.allDay ? entry.statusLabel : `Follow-up, not booked yet · ${entry.statusLabel}`}
              {psychologistNames[entry.psychologistId] ? ` · ${psychologistNames[entry.psychologistId]}` : ""}
            </span>
          </span>
          <Link className="btn btn-sm" href={`/follow-ups?focus=${entry.id}`}>
            Open in Follow-ups
          </Link>
        </li>
      ))}
    </ul>
  );
}
