"use client";

import { useEffect, useState } from "react";
import { SessionKindTag } from "../ui/StatusBadges";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { dateKey, dayHeadingLabel } from "../../lib/calendar";
import { formatTime } from "../../lib/leads";
import { listSessionFollowUpFlags } from "../../lib/sessionFollowUpApi";
import { isFollowUpSession, listDailySessionCounts, listSessions } from "../../lib/sessionsApi";

const ZERO = { total: 0, newSessions: 0, followUps: 0 };

/* Daily session numbers. Follow-up = session_type 'Follow-up'; Initial, Regular and Assessment are new sessions,
   so new + follow-up always adds up to the total.
   psychologistId set (psychologist dashboard, today):
     cards "Sessions today", "New sessions today", "Follow-up sessions today": sessions scheduled today that are not
     cancelled, with "N done" for completed ones. Selecting a card calls onOpenSessions("all" | "new" | "follow-up").
     Below: the day's follow-up decisions (every completed session needs one) and the clients still waiting for it,
     each with a button (onPlanNextSession(sessionId) opens the existing form in Follow-ups).
   psychologistId null (staff Sessions page): completed sessions per psychologist on `day` with a totals row and
     the number of follow-up decisions still pending. psychologistNames { [id]: name } lists every psychologist. */
export default function DailySessionCounts({
  psychologistId = null,
  psychologistNames = {},
  title = "Sessions",
  onPlanNextSession = null,
  onOpenSessions = null,
  day: controlledDay = null,
  compact = false,
}) {
  const [ownDay, setOwnDay] = useState(() => dateKey(new Date()));
  const day = controlledDay || (psychologistId ? dateKey(new Date()) : ownDay);
  const [state, setState] = useState({ key: "", counts: {}, sessions: [], flags: {}, error: "" });
  const key = `${day}|${psychologistId || "all"}`;

  useEffect(() => {
    let cancelled = false;
    const from = new Date(`${day}T00:00`);
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
    Promise.all([psychologistId ? Promise.resolve({ counts: {} }) : listDailySessionCounts({ day }), listSessions({ psychologistId, from, to })])
      .then(async ([result, sessions]) => {
        const completed = sessions.filter((row) => row.status === "Completed");
        const flags = await listSessionFollowUpFlags(completed.map((row) => row.id)).catch(() => ({}));
        if (!cancelled) setState({ key, counts: result.counts, sessions, flags, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load daily session counts:", error);
        if (!cancelled) setState({ key, counts: {}, sessions: [], flags: {}, error: describeAppointmentError(error, "The session numbers could not be loaded.") });
      });
    return () => {
      cancelled = true;
    };
  }, [key, day, psychologistId]);

  const loading = state.key !== key;
  const error = loading ? "" : state.error;
  const completed = state.sessions.filter((row) => row.status === "Completed");
  const pending = completed.filter((row) => !state.flags[row.id]).sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  const pendingBy = pending.reduce((map, row) => ({ ...map, [row.psychologist_id]: (map[row.psychologist_id] || 0) + 1 }), {});
  const dayLabel = dayHeadingLabel(day);
  const isToday = day === dateKey(new Date());
  const dayScope = isToday ? "today" : `on ${dayLabel}`;

  if (psychologistId) {
    const today = state.sessions.filter((row) => row.status !== "Cancelled");
    const card = (rows) => ({ count: rows.length, done: rows.filter((row) => row.status === "Completed").length });
    const cards = [
      { kind: "all", label: `Sessions ${dayScope}`, ...card(today) },
      { kind: "new", label: `New sessions ${dayScope}`, ...card(today.filter((row) => !isFollowUpSession(row))) },
      { kind: "follow-up", label: `Follow-up sessions ${dayScope}`, ...card(today.filter(isFollowUpSession)) },
    ];
    if (compact) {
      const total = today.length;
      const done = today.filter((row) => row.status === "Completed").length;
      const progress = total ? Math.round((done / total) * 100) : 0;
      return (
        <section className="dash-session-summary" aria-labelledby="daily-counts-title" aria-busy={loading}>
          <header className="dash-session-summary-head">
            <h2 id="daily-counts-title">{title}</h2>
            <span>{dayLabel}</span>
          </header>
          {error ? (
            <p className="field-error" role="alert">{error}</p>
          ) : loading ? (
            <p className="subtle-text">Loading sessions…</p>
          ) : total === 0 ? (
            <p className="dash-session-empty">No sessions scheduled for this date.</p>
          ) : (
            <>
              <div className="dash-session-cards">
                {cards.map((item) => (
                  <button
                    key={item.kind}
                    type="button"
                    className="dash-session-card"
                    onClick={() => onOpenSessions && onOpenSessions(item.kind, day)}
                    aria-label={`${item.label}: ${item.count}, ${item.done} completed. Open these sessions.`}
                  >
                    <span className="dash-session-card-label">{item.label}</span>
                    <strong>{item.count}</strong>
                    <span>{item.done} completed</span>
                  </button>
                ))}
              </div>
              <div className="dash-session-progress">
                <span className="dash-session-progress-label">{done} of {total} sessions completed</span>
                <div
                  className="dash-session-progress-track"
                  role="progressbar"
                  aria-label="Daily session completion"
                  aria-valuemin={0}
                  aria-valuemax={total}
                  aria-valuenow={done}
                >
                  <span style={{ width: `${progress}%` }} />
                </div>
              </div>
            </>
          )}
        </section>
      );
    }
    return (
      <section className="section" aria-labelledby="daily-counts-title">
        <div className="section-head">
          <div>
            <h2 id="daily-counts-title">{title}</h2>
            <p>{dayLabel}. Sessions booked for {isToday ? "today" : "this date"}, not counting cancelled ones. Select a card to see those sessions.</p>
          </div>
        </div>
        {state.error && <p className="field-error" role="alert">{state.error}</p>}
        <section className="kpis" aria-label={`Sessions ${dayScope}`} aria-busy={loading}>
          {cards.map((item) => (
            <button
              key={item.kind}
              type="button"
              className="kpi"
              onClick={() => onOpenSessions && onOpenSessions(item.kind)}
              aria-label={`${item.label}: ${item.count}, ${item.done} done. Open these sessions.`}
            >
              <span className="kpi-label">{item.label}</span>
              <span className="kpi-value">{loading ? "…" : item.count}</span>
              <span className="kpi-meta">{loading ? "" : `${item.done} done`}</span>
            </button>
          ))}
        </section>

        <div className="panel panel-pad" style={{ marginTop: 12 }} aria-live="polite">
          {loading ? (
            <p className="subtle-text" style={{ margin: 0 }}>Loading…</p>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                <strong>
                  Today: {completed.length} session{completed.length === 1 ? "" : "s"}, {completed.length - pending.length} decision
                  {completed.length - pending.length === 1 ? "" : "s"} recorded, {pending.length} pending
                </strong>
              </p>
              {completed.length > 0 && pending.length === 0 && (
                <p className="subtle-text" style={{ margin: "6px 0 0" }}>All follow-up decisions recorded for today.</p>
              )}
              {pending.length > 0 && (
                <ul className="list" style={{ marginTop: 8 }}>
                  {pending.map((row) => (
                    <li key={row.id} className="list-row">
                      <span className="when num">{formatTime(row.starts_at)}</span>
                      <span className="grow">
                        <strong>{row.client_name}</strong>
                        <span>
                          <SessionKindTag followUp={isFollowUpSession(row)} /> Follow-up decision not recorded yet
                        </span>
                      </span>
                      {onPlanNextSession && (
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => onPlanNextSession(row.id)}>
                          Record follow-up decision
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </section>
    );
  }

  const ids = [...new Set([...Object.keys(psychologistNames), ...Object.keys(state.counts)])].sort((a, b) =>
    String(psychologistNames[a] || "").localeCompare(String(psychologistNames[b] || ""))
  );
  const totals = ids.reduce((acc, id) => {
    const c = state.counts[id] || ZERO;
    return { total: acc.total + c.total, newSessions: acc.newSessions + c.newSessions, followUps: acc.followUps + c.followUps };
  }, { ...ZERO });

  return (
    <section className="section" aria-labelledby="daily-counts-title">
      <div className="section-head">
        <div>
          <h2 id="daily-counts-title">{title}</h2>
          <p>Completed sessions on {dayLabel}. Follow-up sessions are sessions of type Follow-up; Initial, Regular and Assessment sessions count as new.</p>
        </div>
        {!controlledDay && (
          <label className="field" style={{ minWidth: 160 }}>
            <span className="field-label">Day</span>
            <input type="date" value={day} onChange={(event) => setOwnDay(event.target.value || dateKey(new Date()))} />
          </label>
        )}
      </div>

      {state.error && <p className="field-error" role="alert">{state.error}</p>}

      <div className="panel">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Completed sessions on {dayLabel}, per psychologist</caption>
            <thead>
              <tr>
                <th scope="col">Psychologist</th>
                <th scope="col" className="right">Total</th>
                <th scope="col" className="right">New</th>
                <th scope="col" className="right">Follow-up</th>
                <th scope="col" className="right">Follow-up decision pending</th>
              </tr>
            </thead>
            <tbody>
              {ids.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">{loading ? "Loading…" : "No sessions on this day."}</td>
                </tr>
              )}
              {ids.map((id) => {
                const c = state.counts[id] || ZERO;
                return (
                  <tr key={id}>
                    <td>{psychologistNames[id] || "Psychologist"}</td>
                    <td className="right num">{loading ? "…" : c.total}</td>
                    <td className="right num">{loading ? "…" : c.newSessions}</td>
                    <td className="right num">{loading ? "…" : c.followUps}</td>
                    <td className="right num">{loading ? "…" : pendingBy[id] || 0}</td>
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
                  <td className="right num">{loading ? "…" : pending.length}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </section>
  );
}
