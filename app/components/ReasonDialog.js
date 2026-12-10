"use client";

import { useState } from "react";
import Dialog from "./Dialog";

/* Asks for a required reason or outcome before an action (cancel an appointment, close a recommendation).
   onSubmit(text, choice) resolves to { ok, message }.
   With `reasons`, a result that is a cancellation (its value is a key of `reasons`) asks for a reason from that list
   plus remarks instead of free text. Both are saved together as one text: "Reason: <reason>. Remarks: <remarks>". */
export const OTHER_REASON = "Other";

export function reasonWithRemarks(reason, remarks) {
  const extra = String(remarks || "").trim();
  return extra ? `Reason: ${reason}. Remarks: ${extra}` : `Reason: ${reason}`;
}

export default function ReasonDialog({
  title,
  subtitle,
  label = "Reason",
  confirmLabel = "Save",
  danger = false,
  choices = null, // optional [{ value, label }] radio choices, passed to onSubmit as the second argument
  reasons = null, // optional { [choiceValue]: ["reason", …] }: that choice asks for a reason + remarks
  onClose,
  onSubmit,
}) {
  const [text, setText] = useState("");
  const [choice, setChoice] = useState(choices ? choices[0].value : null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reasonList = reasons && choice ? reasons[choice] || null : null;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    let value = text.trim();
    if (reasonList) {
      if (!reason) {
        setError("Choose a reason.");
        return;
      }
      if (reason === OTHER_REASON && !value) {
        setError("Add remarks explaining the reason.");
        return;
      }
      value = reasonWithRemarks(reason, value);
    } else if (!value) {
      setError(`Add the ${label.toLowerCase()}.`);
      return;
    }
    setBusy(true);
    setError("");
    const result = await onSubmit(value, choice);
    setBusy(false);
    if (result && result.ok) onClose();
    else setError((result && result.message) || "Could not save. Please try again.");
  }

  return (
    <Dialog
      titleId="reason-dialog-title"
      title={title}
      subtitle={subtitle}
      onClose={onClose}
      busy={busy}
      small
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Back
          </button>
          <button type="submit" form="reason-dialog-form" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={busy}>
            {busy ? "Saving…" : confirmLabel}
          </button>
        </>
      }
    >
      <form id="reason-dialog-form" className="modal-body" onSubmit={submit} noValidate>
        {choices && (
          <div className="field">
            <span className="field-label">Result</span>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              {choices.map((item) => (
                <label key={item.value} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <input
                    type="radio"
                    name="reason-choice"
                    value={item.value}
                    checked={choice === item.value}
                    onChange={() => {
                      setChoice(item.value);
                      setError("");
                    }}
                  />
                  {item.label}
                </label>
              ))}
            </div>
          </div>
        )}
        {reasonList && (
          <div className="field">
            <label htmlFor="reason-dialog-reason">Reason *</label>
            <select
              id="reason-dialog-reason"
              value={reason}
              aria-invalid={Boolean(error) && !reason}
              onChange={(event) => {
                setReason(event.target.value);
                setError("");
              }}
            >
              <option value="" disabled>
                Choose a reason
              </option>
              {reasonList.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="reason-dialog-text">
            {reasonList ? (reason === OTHER_REASON ? "Remarks *" : "Remarks (optional)") : label}
          </label>
          <textarea
            id="reason-dialog-text"
            rows={3}
            maxLength={reasonList ? 400 : 1000}
            value={text}
            placeholder={reasonList ? "Anything the team should know, for example what the client said." : undefined}
            aria-invalid={Boolean(error)}
            onChange={(event) => {
              setText(event.target.value);
              setError("");
            }}
          />
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}
