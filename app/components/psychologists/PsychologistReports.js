"use client";

import { useEffect, useState } from "react";
import Icon from "../Icon";
import { createClient } from "../../../utils/supabase/client";
import { slotServiceFor } from "../../lib/appointmentSlots";
import { describeAppointmentError, listAppointments } from "../../lib/appointmentsApi";
import { listAvailability } from "../../lib/psychologistsApi";
import { clinicDayLabel, reportDays, reportPeriod } from "../../lib/psychologistReport";
import { listBlocks, listServices } from "../../lib/schedulingApi";
import { MIN_SESSIONS_PER_DAY, countSessions, sessionCountText } from "../../lib/sessionTarget";

/* Psychologist profile: lead numbers and a weekly or monthly report, from the CRM records.
   Leads are the ones assigned to this psychologist (leads.assigned_psychologist_id), counted by the day they were
   added; sessions are this psychologist's appointments in the period. Weeks, months and days are clinic days
   (Asia/Kolkata); the per-day counts and the below-target rule are in app/lib/psychologistReport.js. */

const LEAD_TILES = [
  { status: "New Lead", label: "New leads" },
  { status: "Confirmed", label: "Confirmed" },
  { status: "Will Inform", label: "Will inform" },
  { status: "Yet to Confirm", label: "Yet to confirm" },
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

// Weekly hours, blocked periods (leave) and the slot length, for "was this a working day". The report still loads
// without them; then no day is flagged.
async function loadSchedule(psychologistId, period) {
  try {
    const [availability, blocks, services] = await Promise.all([
      listAvailability(psychologistId),
      listBlocks({ psychologistId, from: period.start }),
      listServices({ activeOnly: true }),
    ]);
    const service = slotServiceFor(services);
    return {
      availability,
      blocks,
      slotMinutes: service ? service.duration_minutes : 60,
      bufferMinutes: service ? service.buffer_minutes : 0,
    };
  } catch (error) {
    console.error("Failed to load working hours for the psychologist report:", error);
    return null;
  }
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
  const period = reportPeriod(view, offset, today);
  const key = `${psychologistId}|${view}|${offset}`;
  const [state, setState] = useState({ key: "", leads: [], appointments: [], schedule: null, error: "" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    const range = reportPeriod(view, offset, today);
    Promise.all([
      loadLeads(psychologistId, range),
      listAppointments({ psychologistId, ...(range.start ? { from: range.start, to: range.end } : {}) }),
      loadSchedule(psychologistId, range),
    ])
      .then(([leads, appointments, schedule]) => {
        if (!cancelled) setState({ key, leads, appointments, schedule, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load the psychologist report:", error);
        if (!cancelled)
          setState({ key, leads: [], appointments: [], schedule: null, error: describeAppointmentError(error, "The report could not be loaded.") });
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId, view, offset, today, key, reload]);

  const loading = state.key !== key;
  const leadCount = (status) => state.leads.filter((lead) => lead.status === status).length;
  const sessionCount = (key) =>
    key === "booked" ? countSessions(state.appointments) : state.appointments.filter((item) => item.status === key).length;

  // Sessions per clinic day; working days up to today with fewer than the daily target, zero included.
  const days = loading
    ? []
    : reportDays({
        psychologistId,
        appointments: state.appointments,
        schedule: state.schedule,
        firstDay: period.firstDay,
        lastDay: period.lastDay,
        now: today,
      });
  const lowDays = days.filter((day) => day.below).length;
  const value = (n) => (loading ? "…" : n);
  const dayNote = (day) => {
    if (day.future) return "Upcoming";
    if (day.working === null) return "";
    if (!day.working) return "Not working";
    if (day.onLeave) return "On leave";
    return day.below ? `Below ${MIN_SESSIONS_PER_DAY}` : "On target";
  };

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
              <strong>{period.label}</strong>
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
              <span className="kpi-value">{value(state.schedule || loading ? lowDays : "—")}</span>
              <span className={`kpi-meta ${lowDays && !loading ? "warn" : ""}`}>
                {state.schedule || loading ? "Working days to today, below target" : "Working hours could not be loaded"}
              </span>
            </div>
          </section>

          {view !== "all" && !loading && (
            <>
              <h3 className="report-sub">Sessions per day</h3>
              <div className="panel table-wrap">
                <table className="table" aria-label="Sessions per day">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col" className="right">Sessions</th>
                      <th scope="col">Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {days.map((day) => (
                      <tr key={day.day}>
                        <td>{clinicDayLabel(day.day)}</td>
                        <td className="right">{day.count}</td>
                        <td className={day.below ? "kpi-meta warn" : "subtle-text"}>
                          {day.below ? <strong>{`${dayNote(day)} (${sessionCountText(day.count)})`}</strong> : dayNote(day)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
