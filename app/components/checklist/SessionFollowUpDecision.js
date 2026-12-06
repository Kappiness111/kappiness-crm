"use client";

import { useEffect, useState } from "react";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { formatDate } from "../../lib/leads";
import { todayInputValue } from "../../lib/followUpsApi";
import { getSessionFollowUpDecision, saveSessionFollowUpDecision } from "../../lib/sessionFollowUpApi";
import { NO_FOLLOW_UP_REASONS } from "../../lib/followUpReasons";
import { OTHER_REASON, reasonWithRemarks } from "../ReasonDialog";
import styles from "./checklist.module.css";

// "Reason: X. Remarks: Y" back into its parts, so a saved reason shows in the form again.
function splitReason(text) {
  const match = /^Reason: (.*?)(?:\. Remarks: ([\s\S]*))?$/.exec(String(text || ""));
  if (!match) return { reason: "", remarks: String(text || "") };
  return { reason: match[1], remarks: match[2] || "" };
}

// YYYY-MM-DD for today + days, in local time.
function inDays(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
const QUICK_DATES = [
  ["In 1 week", 7],
  ["In 2 weeks", 14],
  ["In 1 month", 30],
];

export default function SessionFollowUpDecision({ sessionId, notify, onSaved, canEdit = true }) {
  const [state, setState] = useState({ status: "loading", error: "", saved: null });
  const [required, setRequired] = useState("");
  const [purpose, setPurpose] = useState("");
  const [date, setDate] = useState("");
  const [details, setDetails] = useState("");
  const [noReason, setNoReason] = useState(""); // why no follow-up is needed
  const [noRemarks, setNoRemarks] = useState("");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const saved = await getSessionFollowUpDecision(sessionId);
        if (cancelled) return;
        if (saved) {
          setRequired(saved.follow_up_required ? "yes" : "no");
          setPurpose(saved.follow_up_purpose || "");
          setDate(saved.follow_up_date || "");
          if (saved.follow_up_required) setDetails(saved.follow_up_details || "");
          else {
            const parts = splitReason(saved.follow_up_details);
            setNoReason(parts.reason);
            setNoRemarks(parts.remarks);
          }
        }
        setState({ status: "ready", error: "", saved });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            error: describeAppointmentError(error, "Could not load the follow-up decision."),
            saved: null,
          });
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  async function save(event) {
    event.preventDefault();
    if (!canEdit || busy || (required !== "yes" && required !== "no")) return;
    if (required === "no" && !noReason) {
      setFormError("Choose why no follow-up is needed.");
      return;
    }
    if (required === "no" && noReason === OTHER_REASON && !noRemarks.trim()) {
      setFormError("Add a short note explaining the reason.");
      return;
    }
    setFormError("");
    setBusy(true);
    setState((current) => ({ ...current, error: "" }));
    try {
      const saved = await saveSessionFollowUpDecision(sessionId, {
        followUpRequired: required === "yes",
        purpose,
        date,
        details: required === "yes" ? details : reasonWithRemarks(noReason, noRemarks),
      });
      setState({ status: "ready", error: "", saved });
      if (onSaved) onSaved(saved);
      if (notify) notify("Follow-up decision saved.");
    } catch (error) {
      setState((current) => ({
        ...current,
        error: describeAppointmentError(error, "Could not save the follow-up decision."),
      }));
    } finally {
      setBusy(false);
    }
  }

  if (state.status === "loading") return <p className="subtle-text">Loading follow-up decision…</p>;
  if (state.status === "error") return <p className="field-error" role="alert">{state.error}</p>;

  return (
    <form className={styles.sessionFollowUpForm} onSubmit={save}>
      <fieldset disabled={!canEdit || busy}>
        <legend>Follow-up decision</legend>
        <div className={styles.sessionFollowUpChoices} role="radiogroup" aria-label="Follow-up required">
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="yes" checked={required === "yes"} onChange={() => setRequired("yes")} />
            Yes
          </label>
          <label>
            <input
              type="radio"
              name={`follow-up-${sessionId}`}
              value="no"
              checked={required === "no"}
              onChange={() => {
                setRequired("no");
                setPurpose("");
                setDate("");
                setDetails("");
              }}
            />
            No
          </label>
        </div>
        {required === "yes" && (
          <div className={styles.sessionFollowUpFields}>
            <div className="field">
              <label htmlFor={`follow-up-purpose-${sessionId}`}>Purpose</label>
              <input
                id={`follow-up-purpose-${sessionId}`}
                value={purpose}
                onChange={(event) => setPurpose(event.target.value)}
                maxLength={120}
                required
              />
            </div>
            <div className="field">
              <label htmlFor={`follow-up-date-${sessionId}`}>Follow-up date</label>
              <input
                id={`follow-up-date-${sessionId}`}
                type="date"
                min={todayInputValue()}
                value={date}
                onChange={(event) => setDate(event.target.value)}
                required
              />
              <div className="quick-chips">
                {QUICK_DATES.map(([text, days]) => (
                  <button type="button" key={text} className="chip small" onClick={() => setDate(inDays(days))}>
                    {text}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label htmlFor={`follow-up-details-${sessionId}`}>Relevant details (optional)</label>
              <textarea
                id={`follow-up-details-${sessionId}`}
                rows={2}
                value={details}
                onChange={(event) => setDetails(event.target.value)}
                maxLength={1000}
              />
            </div>
          </div>
        )}
        {required === "no" && (
          <div className={styles.sessionFollowUpFields}>
            <div className="field">
              <label htmlFor={`no-follow-up-reason-${sessionId}`}>Reason no follow-up is needed *</label>
              <select
                id={`no-follow-up-reason-${sessionId}`}
                value={noReason}
                onChange={(event) => {
                  setNoReason(event.target.value);
                  setFormError("");
                }}
              >
                <option value="" disabled>
                  Choose a reason
                </option>
                {NO_FOLLOW_UP_REASONS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`no-follow-up-remarks-${sessionId}`}>
                {noReason === OTHER_REASON ? "Remarks *" : "Remarks (optional)"}
              </label>
              <textarea
                id={`no-follow-up-remarks-${sessionId}`}
                rows={2}
                value={noRemarks}
                onChange={(event) => {
                  setNoRemarks(event.target.value);
                  setFormError("");
                }}
                maxLength={900}
              />
            </div>
          </div>
        )}
      </fieldset>
      {formError && <p className="field-error" role="alert">{formError}</p>}
      {state.saved && (
        <p className="subtle-text" role="status">
          Saved: follow-up {state.saved.follow_up_required ? "required" : "not required"}
          {state.saved.follow_up_required ? ` · ${state.saved.follow_up_purpose} · ${formatDate(state.saved.follow_up_date)}` : ""}
          {!state.saved.follow_up_required && state.saved.follow_up_details ? ` · ${state.saved.follow_up_details}` : ""}.
        </p>
      )}
      {state.saved && !state.saved.follow_up_required && !state.saved.follow_up_details && noReason && (
        <p className="subtle-text" role="note">
          The reason was not stored: the database update that keeps it
          (20261204120000_session_records_and_case_sheets.sql) has not been applied yet.
        </p>
      )}
      {state.error && <p className="field-error" role="alert">{state.error}</p>}
      {canEdit && (
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || (required !== "yes" && required !== "no")}>
          {busy ? "Saving…" : "Save follow-up decision"}
        </button>
      )}
    </form>
  );
}
