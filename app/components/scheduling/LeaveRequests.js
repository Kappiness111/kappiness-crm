"use client";

import TimeInput from "../ui/TimeInput";
import { useCallback, useEffect, useState } from "react";
import {
  decideLeaveRequest,
  describeLeave,
  describeLeaveError,
  earliestLeaveDate,
  leaveRange,
  listLeaveRequests,
  requestLeave,
  withdrawLeaveRequest,
} from "../../lib/leaveRequestsApi";

const TONE = { Pending: "warning", Approved: "success", Declined: "danger", Withdrawn: "" };

function StatusTag({ status }) {
  return <span className={`badge ${TONE[status] ? `tone-${TONE[status]}` : ""}`}>{status === "Pending" ? "Waiting for staff" : status}</span>;
}

function useLeaveRequests(filters) {
  const key = JSON.stringify(filters);
  const [state, setState] = useState({ key: "", rows: [], error: "" });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    listLeaveRequests(JSON.parse(key))
      .then((rows) => {
        if (!cancelled) setState({ key: `${key}|${tick}`, rows, error: "" });
      })
      .catch((error) => {
        if (!cancelled) setState({ key: `${key}|${tick}`, rows: [], error: describeLeaveError(error, "Could not load leave requests.") });
      });
    return () => {
      cancelled = true;
    };
  }, [key, tick]);
  return { ...state, loading: state.key !== `${key}|${tick}`, reload };
}

/* Psychologist: ask for time off and see their requests. Only the requested days/times are blocked once staff
   approve; the weekly hours stay as they are. */
export function MyLeaveRequests({ psychologistId, notify, initialDay = "" }) {
  const { rows, error, loading, reload } = useLeaveRequests({ psychologistId });
  const [open, setOpen] = useState(Boolean(initialDay));
  const [values, setValues] = useState({ from: initialDay, to: initialDay, partDay: false, startTime: "", endTime: "", reason: "" });
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState("");
  const [formError, setFormError] = useState("");
  const [earliest] = useState(() => earliestLeaveDate());
  const set = (field) => (event) =>
    setValues((current) => ({ ...current, [field]: event.target.type === "checkbox" ? event.target.checked : event.target.value }));
  const { startsAt, endsAt, errors } = leaveRange(values);
  const show = (field) => (submitted ? errors[field] : undefined);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    if (Object.keys(errors).length) return;
    setBusy("new");
    setFormError("");
    try {
      await requestLeave(startsAt, endsAt, values.reason.trim());
      notify("Leave request sent to staff");
      setOpen(false);
      setSubmitted(false);
      setValues({ from: "", to: "", partDay: false, startTime: "", endTime: "", reason: "" });
      reload();
    } catch (err) {
      setFormError(describeLeaveError(err, "Could not send the request."));
    } finally {
      setBusy("");
    }
  }

  async function withdraw(row) {
    if (busy) return;
    setBusy(row.id);
    try {
      await withdrawLeaveRequest(row.id);
      notify("Leave request withdrawn");
      reload();
    } catch (err) {
      notify(describeLeaveError(err, "Could not withdraw the request."), "error");
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="section" aria-labelledby="leave-title">
      <div className="section-head">
        <div>
          <h2 id="leave-title">Days off</h2>
          <p>Your request goes to staff. Once approved, only those days or hours are turned off. Ask at least 2 days ahead (a Friday off by Wednesday).</p>
        </div>
        {!open && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setOpen(true)}>
            Request a day off
          </button>
        )}
      </div>

      {open && (
        <form className="panel lv-form" onSubmit={submit} noValidate>
          <div className="lv-mode" role="radiogroup" aria-label="Leave length">
            <button type="button" role="radio" aria-checked={!values.partDay} className={!values.partDay ? "is-on" : ""} onClick={() => setValues((v) => ({ ...v, partDay: false }))}>
              Whole days
            </button>
            <button type="button" role="radio" aria-checked={values.partDay} className={values.partDay ? "is-on" : ""} onClick={() => setValues((v) => ({ ...v, partDay: true }))}>
              Part of a day
            </button>
          </div>
          <div className="lv-fields">
            <div className="field">
              <label htmlFor="leave-from">{values.partDay ? "Day" : "First day off"}</label>
              <input id="leave-from" type="date" min={earliest} value={values.from} onChange={set("from")} aria-invalid={Boolean(show("from"))} />
            </div>
            {values.partDay ? (
              <>
                <div className="field">
                  <label htmlFor="leave-start">From</label>
                  <TimeInput id="leave-start" value={values.startTime} onChange={set("startTime")} />
                </div>
                <div className="field">
                  <label htmlFor="leave-end">To</label>
                  <TimeInput id="leave-end" value={values.endTime} onChange={set("endTime")} />
                </div>
              </>
            ) : (
              <div className="field">
                <label htmlFor="leave-to">Last day off</label>
                <input id="leave-to" type="date" min={values.from || earliest} value={values.to} onChange={set("to")} aria-invalid={Boolean(show("to"))} />
              </div>
            )}
            <div className="field lv-reason">
              <label htmlFor="leave-reason">Reason (optional)</label>
              <input id="leave-reason" maxLength={300} value={values.reason} onChange={set("reason")} placeholder="For example: family function" />
            </div>
          </div>
          {["from", "to", "time", "reason"].map((field) =>
            show(field) ? (
              <p key={field} className="field-error" role="alert">
                {errors[field]}
              </p>
            ) : null
          )}
          {formError && (
            <p className="field-error" role="alert">
              {formError}
            </p>
          )}
          <div className="lv-actions">
            <button type="button" className="btn btn-sm" onClick={() => setOpen(false)} disabled={busy === "new"}>
              Cancel
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={busy === "new"}>
              {busy === "new" ? "Sending…" : "Send request"}
            </button>
          </div>
        </form>
      )}

      <div className="panel">
        {loading ? (
          <p className="appt-empty">Loading…</p>
        ) : error ? (
          <p className="field-error panel-pad" role="alert">
            {error}
          </p>
        ) : rows.length === 0 ? (
          <p className="appt-empty">No leave requests yet.</p>
        ) : (
          <ul className="lv-list">
            {[...rows].reverse().map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{describeLeave(row)}</strong>
                  {row.reason ? <span className="muted"> · {row.reason}</span> : null}
                  {row.decision_note ? <small className="block muted">Staff note: {row.decision_note}</small> : null}
                </div>
                <StatusTag status={row.status} />
                {row.status === "Pending" && (
                  <button type="button" className="link-btn danger" disabled={busy === row.id} onClick={() => withdraw(row)}>
                    {busy === row.id ? "Withdrawing…" : "Withdraw"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/* Staff: leave requests waiting for an answer (one psychologist, or everyone). Approving blocks exactly that time. */
export function LeaveRequestsInbox({ psychologistId = null, psychologistNames = {}, notify, onChanged }) {
  const { rows, error, loading, reload } = useLeaveRequests({ psychologistId, status: "Pending" });
  const [busy, setBusy] = useState("");
  const [rowError, setRowError] = useState({});

  async function decide(row, approve) {
    if (busy) return;
    setBusy(row.id);
    setRowError((current) => ({ ...current, [row.id]: "" }));
    try {
      await decideLeaveRequest(row.id, approve);
      notify(approve ? "Leave approved. That time is now blocked." : "Leave declined");
      reload();
      if (onChanged) onChanged();
    } catch (err) {
      setRowError((current) => ({ ...current, [row.id]: describeLeaveError(err, "Could not save.") }));
    } finally {
      setBusy("");
    }
  }

  if (loading || (!error && rows.length === 0)) return null;
  return (
    <section className="section lv-inbox" aria-labelledby="leave-inbox-title">
      <div className="section-head">
        <div>
          <h2 id="leave-inbox-title">
            Leave requests <span className="muted num">{rows.length}</span>
          </h2>
          <p>Approving blocks only the requested time. Booked sessions in that time must be rescheduled first.</p>
        </div>
      </div>
      <div className="panel">
        {error ? (
          <p className="field-error panel-pad" role="alert">
            {error}
          </p>
        ) : (
          <ul className="lv-list">
            {rows.map((row) => (
              <li key={row.id}>
                <div>
                  {!psychologistId && <strong>{psychologistNames[row.psychologist_id] || "Psychologist"} · </strong>}
                  <strong>{describeLeave(row)}</strong>
                  {row.reason ? <span className="muted"> · {row.reason}</span> : null}
                  {rowError[row.id] ? (
                    <small className="block field-error" role="alert">
                      {rowError[row.id]}
                    </small>
                  ) : null}
                </div>
                <button type="button" className="btn btn-sm" disabled={busy === row.id} onClick={() => decide(row, false)}>
                  Decline
                </button>
                <button type="button" className="btn btn-sm btn-primary" disabled={busy === row.id} onClick={() => decide(row, true)}>
                  {busy === row.id ? "Saving…" : "Approve"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
