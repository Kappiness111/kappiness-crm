"use client";

import { useEffect, useMemo, useState } from "react";
import Dialog from "../Dialog";
import Icon from "../Icon";
import { StatusPill } from "../AppointmentTable";
import { SessionKindTag } from "../ui/StatusBadges";
import { matchesKind, sessionRangeWindow } from "./SessionsToolbar";
import { sessionStatusLabel } from "../../lib/statusLabels";
import useAppointmentWorkflow from "../scheduling/useAppointmentWorkflow";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { formatDate, formatTime } from "../../lib/leads";
import {
  SESSION_STATUSES,
  SESSION_TYPES,
  isFollowUpSession,
  listSessionNotes,
  listSessions,
  updateSession,
} from "../../lib/sessionsApi";

/* Session management. A session is what actually happened for an appointment: its status follows attendance
   (recorded after the start time), and the psychologist adds the type, an outcome summary and clinical notes.
   viewer: { isStaff, isAdmin, ownPsychologist }. psychologistId limits the list (psychologist workspace).
   day / range / kind / status come from SessionsToolbar above the list. */
// Follow-ups are created and managed only in the Follow-ups section; onOpenFollowUps({ sessionId }) opens it.
export default function SessionsPanel({
  viewer,
  psychologistId = null,
  psychologistNames = {},
  notify,
  onOpenClient,
  onOpenFollowUps = null,
  day,
  range = "daily",
  kind = "all",
  statusFilter = "All",
  onStatusCountsChange,
}) {
  const [rows, setRows] = useState([]);
  const [notes, setNotes] = useState({});
  const [state, setState] = useState({ status: "loading", message: "" });
  const [psychologistFilter, setPsychologistFilter] = useState("all");
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(null); // session

  const ownId = viewer.ownPsychologist ? viewer.ownPsychologist.id : null;
  const workflow = useAppointmentWorkflow({ viewer, onChanged: () => setReload((value) => value + 1), notify });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const { from, to } = sessionRangeWindow(range, day);
      try {
        const list = await listSessions({ psychologistId, from, to });
        const noteMap = await listSessionNotes(list.map((item) => item.id)).catch(() => ({}));
        if (cancelled) return;
        // Daily and Upcoming read earliest first; past ranges newest first.
        setRows(range === "daily" || range === "upcoming" ? [...list].reverse() : list);
        setNotes(noteMap);
        setState({ status: "ready", message: "" });
      } catch (error) {
        console.error("Failed to load sessions:", error);
        if (!cancelled) setState({ status: "error", message: describeAppointmentError(error, "Could not load sessions. Please try again.") });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId, range, day, reload]);

  const visible = useMemo(
    () =>
      rows.filter(
        (item) =>
          (statusFilter === "All" || item.status === statusFilter) &&
          (psychologistFilter === "all" || String(item.psychologist_id) === psychologistFilter) &&
          matchesKind(kind, isFollowUpSession(item))
      ),
    [rows, statusFilter, psychologistFilter, kind]
  );
  const psychologistIds = [...new Set(rows.map((item) => String(item.psychologist_id)))];
  const counts = useMemo(() => {
    const map = {};
    map.All = rows.length;
    SESSION_STATUSES.forEach((status) => {
      map[status] = rows.filter((item) => item.status === status).length;
    });
    return map;
  }, [rows]);
  useEffect(() => {
    if (onStatusCountsChange) onStatusCountsChange(counts);
  }, [counts, onStatusCountsChange]);

  const now = new Date();
  const isOwn = (session) => ownId && String(session.psychologist_id) === String(ownId);
  const canEdit = (session) => viewer.isStaff || isOwn(session);
  const awaitingAttendance = (session) => session.status === "Scheduled" && new Date(session.starts_at) <= now && canEdit(session);
  // The appointment fields the attendance actions need (the database re-checks the real appointment).
  const asAppointment = (session) => ({
    id: session.appointment_id,
    status: "Scheduled",
    psychologist_id: session.psychologist_id,
    starts_at: session.starts_at,
    client_name: session.client_name,
  });

  return (
    <>
      {!psychologistId && psychologistIds.length > 1 && <div className="toolbar">
        <select value={psychologistFilter} onChange={(event) => setPsychologistFilter(event.target.value)} aria-label="Filter by psychologist">
          <option value="all">All psychologists</option>
          {psychologistIds.map((id) => (
            <option key={id} value={id}>
              {psychologistNames[id] || "Psychologist"}
            </option>
          ))}
        </select>
      </div>}

      <div className="panel">
        {state.status === "loading" && <p className="appt-empty">Loading sessions…</p>}
        {state.status === "error" && (
          <div className="state" role="alert">
            <Icon name="alert" />
            <strong>Could not load sessions</strong>
            <span>{state.message}</span>
            <button type="button" className="btn btn-sm" onClick={() => setReload((value) => value + 1)}>
              Try again
            </button>
          </div>
        )}
        {state.status === "ready" && visible.length === 0 && (
          <div className="state">
            <Icon name="clipboard" />
            <strong>No sessions here</strong>
            <span>{range === "daily" ? "There are no sessions on this day. Use the arrows or the calendar to choose another day." : "Each booked appointment has a session. Try another time range or status."}</span>
          </div>
        )}
        {state.status === "ready" && visible.length > 0 && (
          <div className="table-wrap">
            <table className="table" style={{ minWidth: psychologistId ? 900 : 1040 }}>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Client</th>
                  {!psychologistId && <th scope="col">Psychologist</th>}
                  <th scope="col">Session type</th>
                  <th scope="col">Status</th>
                  <th scope="col">Session summary</th>
                  <th scope="col" className="right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((session) => {
                  return (
                  <tr key={session.id}>
                    <td>
                      {formatTime(session.starts_at)}–{formatTime(session.ends_at)}
                    </td>
                    <td>
                      {onOpenClient ? (
                        <button type="button" className="link-btn" onClick={() => onOpenClient(session.client_id)}>
                          {session.client_name}
                        </button>
                      ) : (
                        session.client_name
                      )}
                    </td>
                    {!psychologistId && <td>{psychologistNames[session.psychologist_id] || "—"}</td>}
                    <td>
                      <SessionKindTag followUp={isFollowUpSession(session)} />{" "}
                      <small className="muted">{session.session_type}</small>
                    </td>
                    <td>
                      <StatusPill status={session.status} label={sessionStatusLabel(session.status)} />
                      {awaitingAttendance(session) && <small className="muted block">Started: please update</small>}
                    </td>
                    <td className="wrap">
                      {session.outcome || <span className="muted">—</span>}
                      {notes[session.id] ? <small className="muted session-has-notes"> · Notes recorded</small> : null}
                    </td>
                    <td className="right">
                      <span className="appt-actions">
                        {awaitingAttendance(session) && (
                          <>
                            <button type="button" className="appt-btn dark" disabled={workflow.busyId === session.appointment_id} onClick={() => workflow.runAction(asAppointment(session), "attended")}>
                              Mark as completed
                            </button>
                          </>
                        )}
                        {isOwn(session) && session.status === "Completed" && onOpenFollowUps && (
                          <button type="button" className="appt-btn" onClick={() => onOpenFollowUps({ sessionId: session.id })}>
                            Record follow-up decision
                          </button>
                        )}
                        {canEdit(session) && (
                          <button type="button" className="appt-btn" onClick={() => setEditing(session)}>
                            View session
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editing && (
        <SessionEditor
          session={editing}
          note={notes[editing.id]}
          canWriteNotes={isOwn(editing) || viewer.isAdmin}
          onClose={() => setEditing(null)}
          onSaved={() => {
            notify("Session details saved.");
            setEditing(null);
            setReload((value) => value + 1);
          }}
        />
      )}

      {workflow.dialogs}
    </>
  );
}

function SessionEditor({ session, note, canWriteNotes, onClose, onSaved }) {
  const [type, setType] = useState(session.session_type);
  const [outcome, setOutcome] = useState(session.outcome || "");
  const [text, setText] = useState(note ? note.notes : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    if (outcome.length > 500) return setError("Keep the outcome under 500 characters.");
    if (text.length > 5000) return setError("Keep notes under 5000 characters.");
    if (canWriteNotes && note && !text.trim()) return setError("Notes cannot be left empty once saved. Add an update instead.");
    setBusy(true);
    setError("");
    try {
      const notesChanged = canWriteNotes && text.trim() !== (note ? note.notes : "");
      await updateSession(session.id, {
        sessionType: type,
        outcome,
        notes: notesChanged && text.trim() ? text.trim() : null,
      });
      onSaved();
    } catch (err) {
      setError(describeAppointmentError(err, "Could not save the session."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      titleId="session-edit-title"
      title="Session details"
      subtitle={`${session.client_name}, ${formatDate(session.starts_at)} ${formatTime(session.starts_at)} · ${sessionStatusLabel(session.status)}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button type="submit" form="session-edit-form" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <form id="session-edit-form" className="modal-body" onSubmit={save} noValidate>
        <div className="field">
          <label htmlFor="session-type">Session type</label>
          <select id="session-type" value={type} onChange={(event) => setType(event.target.value)}>
            {SESSION_TYPES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="session-outcome">Session summary</label>
          <textarea id="session-outcome" rows={2} maxLength={500} value={outcome} onChange={(event) => setOutcome(event.target.value)} />
          <p className="subtle-text">A short, non-clinical summary. The clinic team can see this.</p>
        </div>
        {canWriteNotes ? (
          <div className="field">
            <label htmlFor="session-notes">Clinical notes</label>
            <textarea id="session-notes" rows={6} maxLength={5000} value={text} onChange={(event) => setText(event.target.value)} />
            <p className="subtle-text">Private: only you and clinic administrators can read these.</p>
          </div>
        ) : (
          <p className="subtle-text">Clinical notes can only be written by the psychologist who held the session.</p>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
