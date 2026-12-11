"use client";

import { useEffect, useState } from "react";
import Icon from "../Icon";
import { ACTIVE_APPOINTMENT_STATUSES, listAppointments } from "../../lib/appointmentsApi";
import { listChecklists } from "../../lib/checklistApi";

/* Top of the psychologist dashboard: today's clients in time order, the current or next one first.
   Shows when staff mark the client as arrived (checked every 15 seconds while the tab is open). */

const POLL_MS = 15000;
const clock = (value) => new Date(value).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });

export default function NextClientCard({ psychologistId, onOpenAppointment, onOpenClient }) {
  const [state, setState] = useState({ status: "loading", items: [], arrivals: {}, at: 0 });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    async function load() {
      const today = new Date();
      const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
      try {
        const rows = await listAppointments({ psychologistId, from, to });
        const items = rows.filter((row) => ACTIVE_APPOINTMENT_STATUSES.includes(row.status));
        const arrivals = await listChecklists(items.map((row) => row.id));
        if (!cancelled) setState({ status: "ready", items, arrivals, at: Date.now() });
      } catch (error) {
        console.error("Could not load today's clients:", error);
        if (!cancelled) setState((current) => ({ ...current, status: current.items.length ? "ready" : "error" }));
      }
    }
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [psychologistId, tick]);

  const now = state.at; // when the list was last loaded (every 15 seconds)
  const arrived = (item) => Boolean(state.arrivals[item.id] && state.arrivals[item.id].client_arrived);
  // Still to see: not finished yet, or the client is here (a late start).
  const left = state.items
    .filter((item) => new Date(item.ends_at || item.starts_at).getTime() > now || arrived(item))
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  const next = left[0] || null;
  const later = left.slice(1);

  return (
    <section className="panel nc" aria-label="Your next client">
      {state.status === "loading" && <p className="appt-empty">Loading today&apos;s clients…</p>}
      {state.status === "error" && <p className="appt-empty">Today&apos;s clients couldn&apos;t load.</p>}
      {state.status === "ready" && !next && (
        <p className="nc-empty">
          <Icon name="checkCircle" /> No more clients today.
        </p>
      )}
      {next && (
        <div className={`nc-main ${arrived(next) ? "is-here" : ""}`}>
          <div className="nc-time">
            <small>{new Date(next.starts_at).getTime() <= now ? "Now" : "Next client"}</small>
            <b>{clock(next.starts_at)}</b>
          </div>
          <div className="nc-who">
            <strong>{next.client_name}</strong>
            <span>{next.service_type || "Session"}</span>
            {arrived(next) ? (
              <span className="nc-badge is-here">
                <Icon name="checkCircle" /> Arrived
                {state.arrivals[next.id].client_arrived_at ? ` at ${clock(state.arrivals[next.id].client_arrived_at)}` : ""}
              </span>
            ) : (
              <span className="nc-badge">Not arrived yet</span>
            )}
          </div>
          <div className="nc-actions">
            <button type="button" className="btn btn-primary" onClick={() => onOpenAppointment(next)}>
              Open session
            </button>
            <button type="button" className="btn" onClick={() => onOpenClient(next.client_id)}>
              Client profile
            </button>
          </div>
        </div>
      )}
      {later.length > 0 && (
        <ul className="nc-later" aria-label="Later today">
          {later.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onOpenAppointment(item)}>
                <b>{clock(item.starts_at)}</b> {item.client_name}
                {arrived(item) ? <Icon name="checkCircle" /> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
