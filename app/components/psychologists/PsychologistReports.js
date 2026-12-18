"use client";

import { useEffect, useState } from "react";
import Icon from "../Icon";
import { createClient } from "../../../utils/supabase/client";
import { describeAppointmentError, listAppointments } from "../../lib/appointmentsApi";
import { addDays, startOfWeek } from "../../lib/calendar";
import { MIN_SESSIONS_PER_DAY, countSessions } from "../../lib/sessionTarget";

/* Psychologist profile: lead numbers and a weekly or monthly report, from the CRM records.
   Leads are the ones assigned to this psychologist (leads.assigned_psychologist_id), counted by the day they were
   added; sessions are this psychologist's appointments in the period. */

const LEAD_TILES = [
  { status: "New Lead", label: "New leads" },
  { status: "Confirmed", label: "Confirmed" },
  { status: "Contacted", label: "Contacted" },
  { status: "Awaiting Confirmation", label: "Awaiting confirmation" },
];

const SESSION_TILES = [
  { key: "booked", label: "Sessions booked", meta: "Not cancelled or moved" },
  { key: "Completed", label: "Completed" },
  { key: "Missed", label: "Missed" },
  { key: "Cancelled", label: "Cancelled" },
  { key: "Rescheduled", label: "Rescheduled" },
];

const VIEWS = [
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "all", label: "All time" },
];

// [start, end) for the chosen view; offset moves back (-1) or forward (+1) by one week or month.
function periodFor(view, offset, today) {
  if (view === "week") {
    const start = addDays(startOfWeek(today), offset * 7);
    return { start, end: addDays(start, 7) };
  }
  if (view === "month") {
    const start = new Date(today.getFullYear(), today.getMonth() + offset, 1);
    return { start, end: new Date(start.getFullYear(), start.getMonth() + 1, 1) };
  }
  return { start: null, end: null };
}

function periodLabel(view, period) {
  if (view === "all") return "All time";
  if (view === "month") return period.start.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const last = addDays(period.end, -1);
  const opts = { day: "numeric", month: "short" };
  return `${period.start.toLocaleDateString("en-GB", opts)} – ${last.toLocaleDateString("en-GB", { ...opts, year: "numeric" })}`;
}

async function loadLeads(psychologistId, period) {
  const supabase = createClient();
  let query = supabase.from("leads").select("id, status, created_at").eq("assigned_psychologist_id", psychologistId);
  if (period.start) query = query.gte("created_at", period.start.toISOString()).lt("created_at", period.end.toISOString());
  const { data, error } = await query.limit(5000);
  if (error) throw error;
  return data || [];
}

export default function PsychologistReports({ psychologistId }) {
  const [view, setView] = useState("month");
  const [offset, setOffset] = useState(0);
  const [today] = useState(() => new Date());
  const period = periodFor(view, offset, today);
  const key = `${psychologistId}|${view}|${offset}`;
  const [state, setState] = useState({ key: "", leads: [], appointments: [], error: "" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    const range = periodFor(view, offset, today);
    Promise.all([
      loadLeads(psychologistId, range),
      listAppointments({ psychologistId, ...(range.start ? { from: range.start, to: range.end } : {}) }),
    ])
      .then(([leads, appointments]) => {
        if (!cancelled) setState({ key, leads, appointments, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load the psychologist report:", error);
        if (!cancelled) setState({ key, leads: [], appointments: [], error: describeAppointmentError(error, "The report could not be loaded.") });
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId, view, offset, today, key, reload]);

  const loading = state.key !== key;
  const leadCount = (status) => state.leads.filter((lead) => lead.status === status).length;
  const sessionCount = (key) =>
    key === "booked" ? countSessions(state.appointments) : state.appointments.filter((item) => item.status === key).length;

  // Working days in the period with fewer than the daily target (days that had at least one session).
  const perDay = new Map();
  state.appointments.forEach((item) => {
    if (!["Scheduled", "Confirmed", "Completed", "Missed"].includes(item.status)) return;
    const day = new Date(item.starts_at).toDateString();
    perDay.set(day, (perDay.get(day) || 0) + 1);
  });
  const lowDays = [...perDay.values()].filter((count) => count < MIN_SESSIONS_PER_DAY).length;
  const value = (n) => (loading ? "…" : n);

  return (
    <section className="section" aria-labelledby="reports-title">
      <div className="section-head">
        <div>
          <h2 id="reports-title">Leads and reports</h2>
          <p>Leads assigned to this psychologist and their sessions, by week or month.</p>
        </div>
        <div className="report-controls">
          <div className="seg" role="group" aria-label="Report period">
            {VIEWS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={view === item.id}
                onClick={() => {
                  setView(item.id);
                  setOffset(0);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          {view !== "all" && (
            <div className="report-nav">
              <button type="button" className="icon-btn" aria-label={`Previous ${view}`} onClick={() => setOffset((value) => value - 1)}>
                <Icon name="chevronLeft" />
              </button>
              <strong>{periodLabel(view, period)}</strong>
              <button type="button" className="icon-btn" aria-label={`Next ${view}`} onClick={() => setOffset((value) => value + 1)}>
                <Icon name="chevronRight" />
              </button>
            </div>
          )}
        </div>
      </div>

      {state.error && !loading ? (
        <div className="panel">
          <div className="state" role="alert">
            <Icon name="alert" />
            <strong>{state.error}</strong>
            <button type="button" className="btn btn-sm" onClick={() => setReload((n) => n + 1)}>
              Try again
            </button>
          </div>
        </div>
      ) : (
        <>
          <h3 className="report-sub">Leads</h3>
          <section className="kpis" aria-label="Lead statistics">
            {LEAD_TILES.map((tile) => (
              <div key={tile.status} className="kpi">
                <span className="kpi-label">{tile.label}</span>
                <span className="kpi-value">{value(leadCount(tile.status))}</span>
                <span className="kpi-meta">{view === "all" ? "Current status" : "Added in this period"}</span>
              </div>
            ))}
          </section>

          <h3 className="report-sub">Sessions</h3>
          <section className="kpis" aria-label="Session statistics">
            {SESSION_TILES.map((tile) => (
              <div key={tile.key} className="kpi">
                <span className="kpi-label">{tile.label}</span>
                <span className="kpi-value">{value(sessionCount(tile.key))}</span>
                {tile.meta ? <span className="kpi-meta">{tile.meta}</span> : null}
              </div>
            ))}
            <div className="kpi">
              <span className="kpi-label">Days under {MIN_SESSIONS_PER_DAY} sessions</span>
              <span className="kpi-value">{value(lowDays)}</span>
              <span className={`kpi-meta ${lowDays && !loading ? "warn" : ""}`}>Days with sessions, below target</span>
            </div>
          </section>
        </>
      )}
    </section>
  );
}
