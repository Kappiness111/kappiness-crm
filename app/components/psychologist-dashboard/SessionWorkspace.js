"use client";

import { useEffect, useState } from "react";
import Icon from "../Icon";
import ModalShell from "../ModalShell";
import CaseSheets from "../clients/CaseSheets";
import SessionFollowUpDecision from "../checklist/SessionFollowUpDecision";
import { clientIdLabel, getClient } from "../../lib/clientsApi";
import { OPEN_STATUSES, STATUS_META, formatClock, formatLongDate } from "../../lib/calendar";
import { formatDate } from "../../lib/leads";
import { getSessionByAppointment, listSessionNotes, listSessions, updateSession } from "../../lib/sessionsApi";
import { describeAppointmentError, getAppointment, recordAttendance } from "../../lib/appointmentsApi";

const STATUS_TONE = { confirmed: "tone-info", scheduled: "tone-info", completed: "tone-success", missed: "tone-danger" };

/* One screen for one session, for the psychologist: the client's file on the left, the session on the right.
     1. Session     mark the client attended (staff can too; only staff mark Missed)
     2. Notes       the psychologist's own session notes
     3. Follow-up   needed (date and time) or not needed (with the reason)
   Booking, cancelling and rescheduling stay with staff. The database checks every step again. */
export default function SessionWorkspace({ appointment, now = new Date(), viewer, notify, onClose, onOpenClient, onChanged }) {
  const [client, setClient] = useState(null);
  const [session, setSession] = useState(null);
  const [past, setPast] = useState({ status: "loading", rows: [], notes: {} });
  const [notes, setNotes] = useState({ text: "", saved: "", saving: false, error: "" });
  const [status, setStatus] = useState(appointment.status);
  const [attend, setAttend] = useState({ busy: false, error: "" });

  const isOpen = OPEN_STATUSES.includes(status);
  const started = appointment.start.getTime() <= now.getTime();
  const completed = status === "completed";

  // The live status: staff may mark the session attended (or missed, cancelled) on another page while this is open.
  async function refreshStatus() {
    try {
      const fresh = await getAppointment(appointment.id);
      if (fresh && fresh.status) setStatus(String(fresh.status).toLowerCase());
      return fresh ? String(fresh.status).toLowerCase() : null;
    } catch (error) {
      console.error("Could not refresh the session status:", error);
      return null;
    }
  }
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      getAppointment(appointment.id)
        .then((fresh) => {
          if (!cancelled && fresh && fresh.status) setStatus(String(fresh.status).toLowerCase());
        })
        .catch((error) => console.error("Could not refresh the session status:", error));
    };
    check();
    const timer = window.setInterval(check, 15000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [appointment.id]);

  async function markAttended() {
    if (attend.busy) return;
    setAttend({ busy: true, error: "" });
    try {
      await recordAttendance(appointment.id, true);
      setStatus("completed");
      setAttend({ busy: false, error: "" });
      if (notify) notify("Marked as attended.");
      if (onChanged) onChanged();
    } catch (error) {
      // Someone else may have recorded it already: show what the database says instead of an error.
      const latest = await refreshStatus();
      if (latest && !OPEN_STATUSES.includes(latest)) {
        setAttend({ busy: false, error: "" });
        if (onChanged) onChanged();
        return;
      }
      setAttend({ busy: false, error: describeAppointmentError(error, "Could not mark as attended.") });
    }
  }
  const minutes = Math.round((appointment.end - appointment.start) / 60000);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [c, s] = await Promise.all([
          appointment.clientId ? getClient(appointment.clientId) : Promise.resolve(null),
          getSessionByAppointment(appointment.id),
        ]);
        if (cancelled) return;
        setClient(c);
        setSession(s);
        const sessions = appointment.clientId ? await listSessions({ clientId: appointment.clientId }) : [];
        const ids = sessions.map((row) => row.id);
        const noteMap = await listSessionNotes(ids).catch(() => ({}));
        if (cancelled) return;
        setPast({ status: "ready", rows: sessions.filter((row) => !s || row.id !== s.id).slice(0, 6), notes: noteMap });
        const own = s && noteMap[s.id] ? noteMap[s.id].notes || "" : "";
        setNotes({ text: own, saved: own, saving: false, error: "" });
      } catch (error) {
        console.error("Failed to load the session:", error);
        if (!cancelled) setPast({ status: "error", rows: [], notes: {} });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [appointment.id, appointment.clientId, appointment.status]);

  async function saveNotes() {
    if (!session || notes.saving) return;
    setNotes((current) => ({ ...current, saving: true, error: "" }));
    try {
      await updateSession(session.id, { notes: notes.text.trim() });
      setNotes((current) => ({ ...current, saved: current.text.trim(), saving: false }));
      if (notify) notify("Session notes saved.");
    } catch (error) {
      setNotes((current) => ({ ...current, saving: false, error: (error && error.message) || "Could not save the notes." }));
    }
  }

  const step = (number, title, done, children, locked = "") => (
    <section className={`sw-step ${locked ? "is-locked" : ""}`} aria-label={`Step ${number}: ${title}`}>
      <header className="sw-step-head">
        <span className={`sw-num ${done ? "is-done" : ""}`} aria-hidden="true">
          {done ? <Icon name="check" /> : number}
        </span>
        <h3>{title}</h3>
      </header>
      {locked ? <p className="subtle-text sw-locked">{locked}</p> : children}
    </section>
  );

  const notesDirty = notes.text.trim() !== notes.saved;

  return (
    <ModalShell variant="drawer" size="lg" className="session-workspace" labelledBy="sw-title" onRequestClose={onClose}>
      <header className="modal-head sw-head">
        <div className="sw-who">
          <span className="drawer-avatar" aria-hidden="true">
            {(appointment.clientName || "C").slice(0, 1).toUpperCase()}
          </span>
          <div>
            <h2 id="sw-title">{appointment.clientName}</h2>
            <p className="sw-when">
              {formatLongDate(appointment.start)} · {formatClock(appointment.start)} – {formatClock(appointment.end)} ({minutes} min)
              {appointment.serviceType ? ` · ${appointment.serviceType}` : ""}
            </p>
          </div>
          <span className={`badge ${STATUS_TONE[status] || ""}`}>
            <span className="badge-dot" aria-hidden="true" />
            {STATUS_META[status].label}
          </span>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close session">
          <Icon name="close" />
        </button>
      </header>

      <div className="modal-body sw-body">
        {/* Left: the client's file */}
        <aside className="sw-file" aria-label="Client file">
          <section className="sw-card">
            <h3>Client</h3>
            <dl className="sw-kv">
              <dt>Client ID</dt>
              <dd>{client ? clientIdLabel(client.id) : "…"}</dd>
              <dt>Phone</dt>
              <dd>{client && client.phone ? <a href={`tel:${client.phone.replace(/\s/g, "")}`}>{client.phone}</a> : "—"}</dd>
              <dt>Sessions</dt>
              <dd>{past.status === "ready" ? past.rows.length + 1 : "…"}</dd>
              {appointment.notes ? (
                <>
                  <dt>Booking note</dt>
                  <dd>{appointment.notes}</dd>
                </>
              ) : null}
            </dl>
            {onOpenClient && appointment.clientId ? (
              <button type="button" className="btn btn-sm" onClick={() => onOpenClient(appointment.clientId)}>
                Open full profile
              </button>
            ) : null}
          </section>

          <section className="sw-card">
            <h3>Previous sessions</h3>
            {past.status === "loading" && <p className="subtle-text">Loading…</p>}
            {past.status === "error" && <p className="field-error">Could not load previous sessions.</p>}
            {past.status === "ready" && past.rows.length === 0 && <p className="subtle-text">This is the first session.</p>}
            <ul className="sw-history">
              {past.rows.map((row) => (
                <li key={row.id}>
                  <div>
                    <strong>{formatDate(row.starts_at)}</strong>
                    <span className="muted"> · {row.status}</span>
                  </div>
                  {past.notes[row.id] && past.notes[row.id].notes ? <p>{past.notes[row.id].notes}</p> : null}
                </li>
              ))}
            </ul>
          </section>

          {appointment.clientId ? (
            <div className="sw-cases">
              <CaseSheets clientId={appointment.clientId} viewer={viewer} notify={notify} />
            </div>
          ) : null}
        </aside>

        {/* Right: this session, step by step */}
        <div className="sw-steps">
          {step(
            1,
            "Attendance",
            completed,
            <>
              {completed && (
                <p className="sw-state is-ok">
                  <Icon name="checkCircle" /> Attended
                </p>
              )}
              {status === "missed" && <p className="sw-state is-bad">Did not attend</p>}
              {status === "cancelled" && <p className="sw-state">Cancelled</p>}
              {isOpen && !started && <p className="sw-state">Starts at {formatClock(appointment.start)}</p>}
              {isOpen && started && (
                <button type="button" className="btn btn-primary sw-attend" disabled={attend.busy} onClick={() => void markAttended()}>
                  <Icon name="check" /> {attend.busy ? "Saving…" : "Mark attended"}
                </button>
              )}
              {attend.error ? <p className="field-error" role="alert">{attend.error}</p> : null}
            </>
          )}

          {step(
            2,
            "Session notes",
            Boolean(notes.saved),
            <>
              <textarea
                className="sw-notes"
                rows={5}
                maxLength={5000}
                placeholder="Session notes"
                value={notes.text}
                onChange={(event) => setNotes((current) => ({ ...current, text: event.target.value }))}
              />
              {notes.error ? <p className="field-error" role="alert">{notes.error}</p> : null}
              <div className="sw-row">
                {notesDirty || notes.saving ? (
                  <button type="button" className="btn btn-sm btn-primary" disabled={notes.saving} onClick={() => void saveNotes()}>
                    {notes.saving ? "Saving…" : "Save notes"}
                  </button>
                ) : notes.saved ? (
                  <span className="sw-saved">
                    <Icon name="check" /> Saved
                  </span>
                ) : null}
              </div>
            </>,
            !session || !started ? "Opens when the session starts." : ""
          )}

          {step(
            3,
            "Follow-up",
            false,
            session ? <SessionFollowUpDecision sessionId={session.id} notify={notify} onSaved={onChanged} /> : null,
            completed ? "" : status === "missed" || status === "cancelled" ? "No follow-up for this session." : "Opens after the client is marked attended."
          )}
        </div>
      </div>
    </ModalShell>
  );
}
