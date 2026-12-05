"use client";

import { useEffect, useMemo, useState } from "react";
import SessionFollowUpDecision from "../checklist/SessionFollowUpDecision";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { formatClock } from "../../lib/calendar";
import { formatDate } from "../../lib/leads";
import { listSessionFollowUpFlags } from "../../lib/sessionFollowUpApi";
import { isFollowUpSession, listSessions } from "../../lib/sessionsApi";

const DAYS_BACK = 30;

/* Follow-ups section (psychologist workspace): the after-session follow-up decision lives here, and only here.
   Lists the psychologist's completed sessions of the last 30 days; the ones without a decision come first.
   Opening one shows SessionFollowUpDecision, which records the decision and, when a follow-up is required,
   creates the follow-up record and holds the chosen date and time.
   initialSessionId opens that session's decision (deep link from a session panel or the calendar).
   RLS limits sessions to the psychologist's own; record_session_follow_up_decision checks it again. */
export default function SessionDecisionQueue({ psychologistId, notify, initialSessionId = null, onSaved }) {
  const [state, setState] = useState({ status: "loading", rows: [], flags: {}, message: "" });
  const [openId, setOpenId] = useState(initialSessionId);
  const [showDecided, setShowDecided] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const now = new Date();
        const rows = await listSessions({
          psychologistId,
          statuses: ["Completed"],
          from: new Date(now.getTime() - DAYS_BACK * 86400000),
          to: new Date(now.getTime() + 86400000),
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

  const pending = useMemo(() => state.rows.filter((row) => !state.flags[row.id]), [state]);
  const decided = useMemo(() => state.rows.filter((row) => state.flags[row.id]), [state]);
  const focusedOlder = initialSessionId && !state.rows.some((row) => row.id === initialSessionId);
  const visible = showDecided ? [...pending, ...decided] : pending;

  return (
    <section className="section" aria-labelledby="decision-queue-title">
      <div className="section-head">
        <div>
          <h2 id="decision-queue-title">
            After-session follow-up decisions <span className="muted num">{state.status === "ready" ? pending.length : ""}</span>
          </h2>
          <p>
            Completed sessions of the last {DAYS_BACK} days. Record whether a follow-up is required; if it is, choose the date and
            24-hour time and the follow-up is created here.
          </p>
        </div>
        {decided.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => setShowDecided((value) => !value)}>
            {showDecided ? "Hide decided sessions" : `Show decided sessions (${decided.length})`}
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
        {state.status === "ready" && visible.length === 0 && !focusedOlder && (
          <p className="appt-empty">Every completed session of the last {DAYS_BACK} days has a follow-up decision.</p>
        )}
        {state.status === "ready" && visible.length > 0 && (
          <ul className="list">
            {visible.map((row) => {
              const flag = state.flags[row.id];
              const open = openId === row.id;
              return (
                <li key={row.id} className="list-row" style={{ flexWrap: "wrap" }}>
                  <span className="when num">
                    {formatClock(row.starts_at)}
                    <small>{formatDate(row.starts_at)}</small>
                  </span>
                  <span className="grow">
                    <strong>{row.client_name}</strong>
                    <span>
                      {isFollowUpSession(row) ? "Follow-up session" : "New session"} ·{" "}
                      {flag ? (flag.required ? `Follow-up required${flag.date ? ` · ${formatDate(flag.date)}` : ""}` : "No follow-up required") : "Decision not recorded"}
                    </span>
                  </span>
                  <button type="button" className={`btn btn-sm ${flag ? "" : "btn-primary"}`} aria-expanded={open} onClick={() => setOpenId(open ? null : row.id)}>
                    {open ? "Close" : flag ? "View or change" : "Record decision"}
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
