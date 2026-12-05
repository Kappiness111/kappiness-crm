"use client";

import { useEffect, useState } from "react";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { dateKey } from "../../lib/calendar";
import { dateRangeError } from "../../lib/sessionCounts";
import { listSessionCountsForRange } from "../../lib/sessionsApi";

/* Sessions handled in a chosen period (from and to days, both included; both default to today): total, new and
   follow-up, per psychologist.
   Handled = Completed session. Follow-up = session_type 'Follow-up'; Initial, Regular and Assessment are new.
   psychologistId set: that psychologist's own counts (psychologist dashboard).
   psychologistId null: every psychologist (staff view); psychologistNames { [id]: name } lists them all,
   including those with no sessions that day. */
export default function DailySessionCounts({ psychologistId = null, psychologistNames = {}, title = "Sessions handled" }) {
  const [from, setFrom] = useState(() => dateKey(new Date()));
  const [to, setTo] = useState(() => dateKey(new Date()));
  const [state, setState] = useState({ key: "", counts: {}, error: "" });
  const rangeError = dateRangeError(from, to);
  const key = rangeError ? "" : `${from}|${to}|${psychologistId || "all"}`;

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    listSessionCountsForRange({ from, to, psychologistId })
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
  }, [key, from, to, psychologistId]);

  const loading = !rangeError && state.key !== key;
  // No numbers while the period is invalid (never the previous period's numbers under a new heading).
  // An error belongs to the period it was loaded for: while another period loads it is not shown, and a failed
  // period shows "—" rather than zeros.
  const failed = !rangeError && !loading && Boolean(state.error);
  const show = (value) => (rangeError ? "—" : loading ? "…" : failed ? "—" : value);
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
          <p>
            Completed sessions between the chosen days (both included). Follow-up sessions are completed sessions of type Follow-up; Initial, Regular
            and Assessment count as new. Scheduled, missed and cancelled sessions are not counted.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <label className="field" style={{ minWidth: 150 }}>
            <span className="field-label">From</span>
            <input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="field" style={{ minWidth: 150 }}>
            <span className="field-label">To</span>
            <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
          </label>
        </div>
      </div>

      {rangeError && <p className="field-error" role="alert">{rangeError}</p>}
      {failed && <p className="field-error" role="alert">{state.error}</p>}

      {psychologistId ? (
        <section className="kpis" aria-label="Session counts" aria-busy={loading}>
          {[
            ["Total sessions", own.total],
            ["New sessions", own.newSessions],
            ["Follow-up sessions", own.followUps],
          ].map(([label, value]) => (
            <div className="kpi" key={label}>
              <span className="kpi-label">{label}</span>
              <span className="kpi-value">{show(value)}</span>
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
                    <td colSpan={4} className="muted">{loading ? "Loading…" : "No completed sessions in this period."}</td>
                  </tr>
                )}
                {ids.map((id) => {
                  const c = state.counts[id] || zero;
                  return (
                    <tr key={id}>
                      <td>{psychologistNames[id] || "Psychologist"}</td>
                      <td className="right num">{show(c.total)}</td>
                      <td className="right num">{show(c.newSessions)}</td>
                      <td className="right num">{show(c.followUps)}</td>
                    </tr>
                  );
                })}
              </tbody>
              {ids.length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row">All psychologists</th>
                    <td className="right num">{show(totals.total)}</td>
                    <td className="right num">{show(totals.newSessions)}</td>
                    <td className="right num">{show(totals.followUps)}</td>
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
