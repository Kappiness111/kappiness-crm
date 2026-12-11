"use client";

import { useState } from "react";
import Dialog from "../Dialog";
import { INCENTIVE_RULES, formatRupees, monthLabel, validateOvertimeHours } from "../../lib/incentives";

/* Admin: overtime hours of one psychologist for one month. 0 removes the entry.
   onSave({ hours, note }) resolves to { ok, message }; the database checks permission and the month again. */
export default function OvertimeDialog({ psychologistName, month, entry, onSave, onClose }) {
  const [hours, setHours] = useState(entry ? String(entry.hours) : "");
  const [note, setNote] = useState(entry && entry.note ? entry.note : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const check = validateOvertimeHours(hours);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setBusy(true);
    setError("");
    const result = await onSave({ hours: check.hours, note: note.trim() || null });
    setBusy(false);
    if (result && result.ok) onClose();
    else setError((result && result.message) || "Could not save the overtime. Please try again.");
  }

  return (
    <Dialog
      titleId="overtime-dialog-title"
      title="Overtime hours"
      subtitle={`${psychologistName} · ${monthLabel(month)}`}
      onClose={onClose}
      busy={busy}
      small
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Back
          </button>
          <button type="submit" form="overtime-dialog-form" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save overtime"}
          </button>
        </>
      }
    >
      <form id="overtime-dialog-form" className="modal-body" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="overtime-hours">Hours in the month</label>
          <input
            id="overtime-hours"
            inputMode="decimal"
            value={hours}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "overtime-hours-hint overtime-error" : "overtime-hours-hint"}
            onChange={(event) => {
              setHours(event.target.value);
              setError("");
            }}
          />
          <p id="overtime-hours-hint" className="field-hint">
            {formatRupees(INCENTIVE_RULES.overtimeHourlyAmount)} per hour
            {check.ok ? ` = ${formatRupees(check.hours * INCENTIVE_RULES.overtimeHourlyAmount)}` : ""}. Enter 0 to remove the overtime.
          </p>
          {error ? (
            <p id="overtime-error" className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="overtime-note">Note (optional)</label>
          <textarea id="overtime-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
        </div>
      </form>
    </Dialog>
  );
}
