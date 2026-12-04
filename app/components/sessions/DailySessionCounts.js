"use client";

import { useEffect, useState } from "react";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { dateKey } from "../../lib/calendar";
import { listDailySessionCounts } from "../../lib/sessionsApi";

/* Sessions handled on a chosen day: total, new and follow-up, per psychologist.
   Handled = Completed session. Follow-up = session_type 'Follow-up'; Initial, Regular and Assessment are new.
   psychologistId set: that psychologist's own counts (psychologist dashboard).
   psychologistId null: every psychologist (staff view); psychologistNames { [id]: name } lists them all,
   including those with no sessions that day. */
export default function DailySessionCounts({ psychologistId = null, psychologistNames = {}, title = "Sessions handled" }) {
  const [day, setDay] = useState(() => dateKey(new Date()));
  const [state, setState] = useState({ key: "", counts: {}, error: "" });
  const key = `${day}|${psychologistId || "all"}`;

  useEffect(() => {
    if (!day) return undefined;
    let cancelled = false;
    listDailySessionCounts({ day, psychologistId })
      .then((result) => {
        if (!cancelled) setState({ key, counts: result.counts, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load daily session counts:", error);
        if (!cancelled) setState({ key, counts: {}, error: describeAppointmentError(error, "Could not load the session counts.") });
      });
    return () => {
      cancelled = true;
    };
  }, [key, day, psychologistId]);

  const loading = state.key !== key;
  const zero = { total: 0, newSessions: 0, followUps: 0 };
  const ids = psychologistId
    ? [psychologistId]
    : [...new Set([...Object.keys(psychologistNames), ...Object.keys(state.counts)])].sort((a, b) =>
        String(psychologistNames[a] || "").localeCompare(String(psychologistNames[b] || ""))
      );
  const totals = ids.reduce(
    (sum, id) => {
      const c = state.counts[id] || zero;
      return { total: sum.total + c.total, newSessions: sum.newSessions + c.newSessions, followUps: sum.followUps + c.followUps };
    },
    { ...zero }
  );
  const own = state.counts[psychologistId] || zero;

  return (
    <section className="section" aria-labelledby="daily-counts-title">
      <div className="section-head">
        <div>
          <h2 id="daily-counts-title">{title}</h2>
          <p>Completed sessions on the chosen day. Follow-up sessions are sessions of type Follow-up; Initial, Regular and Assessment count as new.</p>
        </div>
        <label className="field" style={{ minWidth: 160 }}>
          <span className="field-label">Day</span>
          <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
        </label>
      </div>

      {state.error && <p className="field-error" role="alert">{state.error}</p>}

      {psychologistId ? (
        <section className="kpis" aria-label="Session counts" aria-busy={loading}>
          {[
            ["Total sessions", own.total],
            ["New sessions", own.newSessions],
            ["Follow-up sessions", own.followUps],
          ].map(([label, value]) => (
            <div className="kpi" key={label}>
              <span className="kpi-label">{label}</span>
              <span className="kpi-value">{loading ? "…" : value}</span>
            </div>
          ))}
        </section>
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Psychologist</th>
                  <th scope="col" className="right">Total</th>
                  <th scope="col" className="right">New</th>
                  <th scope="col" className="right">Follow-up</th>
                </tr>
              </thead>
              <tbody>
                {ids.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">{loading ? "Loading…" : "No sessions on this day."}</td>
                  </tr>
                )}
                {ids.map((id) => {
                  const c = state.counts[id] || zero;
                  return (
                    <tr key={id}>
                      <td>{psychologistNames[id] || "Psychologist"}</td>
                      <td className="right num">{loading ? "…" : c.total}</td>
                      <td className="right num">{loading ? "…" : c.newSessions}</td>
                      <td className="right num">{loading ? "…" : c.followUps}</td>
                    </tr>
                  );
                })}
              </tbody>
              {ids.length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row">All psychologists</th>
                    <td className="right num">{loading ? "…" : totals.total}</td>
                    <td className="right num">{loading ? "…" : totals.newSessions}</td>
                    <td className="right num">{loading ? "…" : totals.followUps}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
