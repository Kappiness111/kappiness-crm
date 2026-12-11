"use client";

import { useEffect, useMemo, useState } from "react";
import SessionFollowUpDecision from "../checklist/SessionFollowUpDecision";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { formatDate, formatTime } from "../../lib/leads";
import { filterSessionsByDecisionView } from "../../lib/followUpRecordViews";
import { listSessionFollowUpFlags } from "../../lib/sessionFollowUpApi";
import { isFollowUpSession, listSessions } from "../../lib/sessionsApi";
import { SessionKindTag } from "../ui/StatusBadges";

const DECISION_VIEWS = [
  { id: "today", label: "Today" },
  { id: "missed", label: "Missed" },
];

/* Follow-ups section (psychologist workspace): the after-session follow-up decision lives here, and only here.
   Lists the psychologist's completed sessions by local session date; the ones without a decision come first.
   Opening one shows SessionFollowUpDecision, which records the decision and, when a follow-up is required,
   creates the follow-up record and holds the chosen date and time.
   initialSessionId opens that session's decision (deep link from a session panel or the calendar).
   RLS limits sessions to the psychologist's own; record_session_follow_up_decision checks it again. */
export default function SessionDecisionQueue({
  psychologistId,
  notify,
  initialSessionId = null,
  onSaved,
  view = "today",
  onViewChange,
  localToday,
  selectedDate = "",
}) {
  const [state, setState] = useState({ status: "loading", rows: [], flags: {}, message: "" });
  const [openId, setOpenId] = useState(initialSessionId);
  const [showDecided, setShowDecided] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const rows = await listSessions({
          psychologistId,
          statuses: ["Completed"],
        });
        const flags = await listSessionFollowUpFlags(rows.map((row) => row.id));
        if (!cancelled) setState({ status: "ready", rows, flags, message: "" });
      } catch (error) {
        console.error("Failed to load sessions awaiting a follow-up decision:", error);
        if (!cancelled) setState({ status: "error", rows: [], flags: {}, message: describeAppointmentError(error, "Could not load your sessions.") });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId, reload]);

  const pending = useMemo(
    () => filterSessionsByDecisionView(state.rows.filter((row) => !state.flags[row.id]), view, localToday, selectedDate),
    [state, view, localToday, selectedDate]
  );
  const decided = useMemo(
    () => filterSessionsByDecisionView(state.rows.filter((row) => state.flags[row.id]), view, localToday, selectedDate),
    [state, view, localToday, selectedDate]
  );
  const focusedOlder = initialSessionId && !state.rows.some((row) => row.id === initialSessionId);
  const visible = useMemo(() => {
    const rows = showDecided ? [...pending, ...decided] : pending;
    const focused = initialSessionId && state.rows.find((row) => row.id === initialSessionId);
    return focused && !rows.some((row) => row.id === focused.id) ? [focused, ...rows] : rows;
  }, [showDecided, pending, decided, initialSessionId, state.rows]);

  return (
    <section className="section" aria-labelledby="decision-queue-title">
      <div className="section-head">
        <div>
          <h2 id="decision-queue-title">
            Follow-up decisions <span className="muted num">{state.status === "ready" ? pending.length : ""}</span>
          </h2>
          <p>
            For each completed session, record whether a follow-up is required (with a date, and a time if you wish) or that no
            follow-up is required, with a short reason.
          </p>
          <div className="seg" role="group" aria-label="Filter follow-up decisions">
            {DECISION_VIEWS.map((item) => (
              <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => onViewChange(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
        </div>
        {decided.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => setShowDecided((value) => !value)}>
            {showDecided ? "Hide sessions with a decision" : `Show sessions with a decision (${decided.length})`}
          </button>
        )}
      </div>

      <div className="panel">
        {state.status === "loading" && <p className="appt-empty">Loading your sessions…</p>}
        {state.status === "error" && (
          <div className="state" role="alert">
            <strong>Could not load your sessions</strong>
            <span>{state.message}</span>
            <button type="button" className="btn btn-sm" onClick={() => setReload((value) => value + 1)}>
              Try again
            </button>
          </div>
        )}
        {state.status === "ready" && focusedOlder && (
          <div className="panel-pad">
            <SessionFollowUpDecision sessionId={initialSessionId} notify={notify} onSaved={onSaved} />
          </div>
        )}
        {state.status === "ready" && pending.length === 0 && visible.length === 0 && view === "today" && (
          <p className="appt-empty inline">No follow-up decisions to record today.</p>
        )}
        {state.status === "ready" && visible.length === 0 && view !== "today" && !focusedOlder && (
          <p className="appt-empty">
            {view === "missed" ? "No missed follow-up decisions to record." : "No follow-up decisions to record for this date."}
          </p>
        )}
        {state.status === "ready" && visible.length > 0 && (
          <ul className="list">
            {visible.map((row) => {
              const flag = state.flags[row.id];
              const open = openId === row.id;
              return (
                <li key={row.id} className="list-row" style={{ flexWrap: "wrap" }}>
                  <span className="when num">
                    {formatTime(row.starts_at)}
                    <small>{formatDate(row.starts_at)}</small>
                  </span>
                  <span className="grow">
                    <strong>{row.client_name}</strong>
                    <span>
                      <SessionKindTag followUp={isFollowUpSession(row)} />{" "}
                      {flag
                        ? flag.required
                          ? `Follow-up recommended${flag.date ? ` · ${formatDate(flag.date)}` : ""}`
                          : `No follow-up needed${flag.reason ? ` · ${flag.reason}` : ""}`
                        : "Follow-up decision not recorded yet"}
                    </span>
                  </span>
                  <button type="button" className={`btn btn-sm ${flag ? "" : "btn-primary"}`} aria-expanded={open} onClick={() => setOpenId(open ? null : row.id)}>
                    {open ? "Close" : flag ? "View or change" : "Record follow-up decision"}
                  </button>
                  {open && (
                    <div style={{ flexBasis: "100%", paddingTop: 8 }}>
                      <SessionFollowUpDecision
                        sessionId={row.id}
                        notify={notify}
                        onSaved={(decision) => {
                          setShowDecided(true); // keep the saved row (and its step results) in view
                          setReload((value) => value + 1);
                          if (onSaved) onSaved(decision);
                        }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
