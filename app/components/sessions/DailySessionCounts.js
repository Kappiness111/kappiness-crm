"use client";

import { useEffect, useState } from "react";
import { SessionKindTag } from "../ui/StatusBadges";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { dateKey, dayHeadingLabel } from "../../lib/calendar";
import { formatTime } from "../../lib/leads";
import { dateRangeError } from "../../lib/sessionCounts";
import { listSessionFollowUpFlags } from "../../lib/sessionFollowUpApi";
import { isFollowUpSession, listSessionCountsForRange, listSessions } from "../../lib/sessionsApi";

const ZERO = { total: 0, newSessions: 0, followUps: 0 };

/* Daily counts can be pinned to a day by their parent. Unpinned staff views retain a completed-session date range. */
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
  const [from, setFrom] = useState(() => dateKey(new Date()));
  const [to, setTo] = useState(() => dateKey(new Date()));
  const startDay = controlledDay || (psychologistId ? ownDay : from);
  const endDay = controlledDay || (psychologistId ? ownDay : to);
  const rangeError = dateRangeError(startDay, endDay);
  const key = rangeError ? "" : `${startDay}|${endDay}|${psychologistId || "all"}`;
  const [state, setState] = useState({ key: "", counts: {}, sessions: [], flags: {}, error: "" });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    const start = new Date(`${startDay}T00:00`);
    const endStart = new Date(`${endDay}T00:00`);
    const end = new Date(endStart.getFullYear(), endStart.getMonth(), endStart.getDate() + 1);
    Promise.all([
      psychologistId ? Promise.resolve({ counts: {} }) : listSessionCountsForRange({ from: startDay, to: endDay }),
      listSessions({ psychologistId, from: start, to: end, ...(!psychologistId ? { statuses: ["Completed"] } : {}) }),
    ])
      .then(async ([result, sessions]) => {
        const completed = sessions.filter((row) => row.status === "Completed");
        const flags = await listSessionFollowUpFlags(completed.map((row) => row.id)).catch(() => ({}));
        if (!cancelled) setState({ key, counts: result.counts || {}, sessions, flags, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load daily session counts:", error);
        if (!cancelled) setState({
          key,
          counts: {},
          sessions: [],
          flags: {},
          error: describeAppointmentError(error, "The session numbers could not be loaded."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [key, startDay, endDay, psychologistId]);

  const loading = !rangeError && state.key !== key;
  const failed = !rangeError && !loading && Boolean(state.error);
  const show = (value) => (rangeError ? "—" : loading ? "…" : failed ? "—" : value);
  const activeState = state.key === key;
  const sessions = activeState ? state.sessions : [];
  const counts = activeState ? state.counts : {};
  const flags = activeState ? state.flags : {};
  const completed = sessions.filter((row) => row.status === "Completed");
  const pending = completed
    .filter((row) => !flags[row.id])
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  const pendingBy = pending.reduce((map, row) => ({
    ...map,
    [row.psychologist_id]: (map[row.psychologist_id] || 0) + 1,
  }), {});
  const dayLabel = startDay === endDay
    ? dayHeadingLabel(startDay)
    : `${dayHeadingLabel(startDay)} – ${dayHeadingLabel(endDay)}`;
  const isToday = startDay === endDay && startDay === dateKey(new Date());
  const dayScope = isToday ? "today" : startDay === endDay ? `on ${dayLabel}` : `from ${dayLabel}`;

  if (psychologistId) {
    const scheduled = sessions.filter((row) => row.status !== "Cancelled");
    const card = (rows) => ({ count: rows.length, done: rows.filter((row) => row.status === "Completed").length });
    const cards = [
      { kind: "all", label: `Sessions ${dayScope}`, ...card(scheduled) },
      { kind: "new", label: `New sessions ${dayScope}`, ...card(scheduled.filter((row) => !isFollowUpSession(row))) },
      { kind: "follow-up", label: `Follow-up sessions ${dayScope}`, ...card(scheduled.filter(isFollowUpSession)) },
    ];

    if (compact) {
      const total = scheduled.length;
      const done = scheduled.filter((row) => row.status === "Completed").length;
      const progress = total ? Math.round((done / total) * 100) : 0;
      return (
        <section className="dash-session-summary" aria-labelledby="daily-counts-title" aria-busy={loading}>
          <header className="dash-session-summary-head">
            <h2 id="daily-counts-title">{title}</h2>
            <span>{dayLabel}</span>
          </header>
          {state.error && !loading ? (
            <p className="field-error" role="alert">{state.error}</p>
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
                    onClick={() => onOpenSessions && onOpenSessions(item.kind, startDay)}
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
        {rangeError && <p className="field-error" role="alert">{rangeError}</p>}
        {!rangeError && failed && <p className="field-error" role="alert">{state.error}</p>}
        <section className="kpis" aria-label={`Sessions ${dayScope}`} aria-busy={loading}>
          {cards.map((item) => (
            <button
              key={item.kind}
              type="button"
              className="kpi"
              onClick={() => onOpenSessions && onOpenSessions(item.kind, startDay)}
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
                  {dayLabel}: {completed.length} session{completed.length === 1 ? "" : "s"}, {completed.length - pending.length} decision
                  {completed.length - pending.length === 1 ? "" : "s"} recorded, {pending.length} pending
                </strong>
              </p>
              {completed.length > 0 && pending.length === 0 && (
                <p className="subtle-text" style={{ margin: "6px 0 0" }}>All follow-up decisions recorded for this date.</p>
              )}
              {pending.length > 0 && (
                <ul className="list" style={{ marginTop: 8 }}>
                  {pending.map((row) => (
                    <li key={row.id} className="list-row">
                      <span className="when num">{formatTime(row.starts_at)}</span>
                      <span className="grow">
                        <strong>{row.client_name}</strong>
                        <span><SessionKindTag followUp={isFollowUpSession(row)} /> Follow-up decision not recorded yet</span>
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

  const ids = [...new Set([...Object.keys(psychologistNames), ...Object.keys(counts)])].sort((a, b) =>
    String(psychologistNames[a] || "").localeCompare(String(psychologistNames[b] || ""))
  );
  const totals = ids.reduce((acc, id) => {
    const count = counts[id] || ZERO;
    return {
      total: acc.total + count.total,
      newSessions: acc.newSessions + count.newSessions,
      followUps: acc.followUps + count.followUps,
    };
  }, { ...ZERO });

  return (
    <section className="section" aria-labelledby="daily-counts-title">
      <div className="section-head">
        <div>
          <h2 id="daily-counts-title">{title}</h2>
          <p>Completed sessions between the selected days (both included). Scheduled, missed and cancelled sessions are not counted.</p>
        </div>
        {!controlledDay && (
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
        )}
      </div>
      {rangeError && <p className="field-error" role="alert">{rangeError}</p>}
      {!rangeError && failed && <p className="field-error" role="alert">{state.error}</p>}
      <div className="panel">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Completed sessions {dayScope}, per psychologist</caption>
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
                  <td colSpan={5} className="muted">{loading ? "Loading…" : "No completed sessions in this period."}</td>
                </tr>
              )}
              {ids.map((id) => {
                const count = counts[id] || ZERO;
                return (
                  <tr key={id}>
                    <td>{psychologistNames[id] || "Psychologist"}</td>
                    <td className="right num">{show(count.total)}</td>
                    <td className="right num">{show(count.newSessions)}</td>
                    <td className="right num">{show(count.followUps)}</td>
                    <td className="right num">{loading ? "…" : pendingBy[id] || 0}</td>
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
