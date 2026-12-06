"use client";

import { useEffect, useState } from "react";
import TimePicker24 from "../ui/TimePicker24";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { formatDate } from "../../lib/leads";
import { displayStatus, listFollowUps, todayInputValue } from "../../lib/followUpsApi";
import {
  followUpStart,
  getSessionContext,
  getSessionFollowUpDecision,
  recordFollowUpDecision,
} from "../../lib/sessionFollowUpApi";
import { NO_FOLLOW_UP_REASONS } from "../../lib/followUpReasons";
import { OTHER_REASON, reasonWithRemarks } from "../ReasonDialog";
import styles from "./checklist.module.css";

// "Reason: X. Remarks: Y" back into its parts, so a saved reason shows in the form again.
function splitReason(text) {
  const match = /^Reason: (.*?)(?:\. Remarks: ([\s\S]*))?$/.exec(String(text || ""));
  if (!match) return { reason: text ? OTHER_REASON : "", remarks: String(text || "") };
  return { reason: match[1], remarks: match[2] || "" };
}

const pad = (value) => String(value).padStart(2, "0");
const clock24 = (value) => {
  const date = new Date(value);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/* The psychologist's after-session decision. "Follow-up required" records the decision AND creates a real
   next-session follow-up, holding the chosen date and 24-hour time as Tentative (see recordFollowUpDecision).
   "No follow-up required" records the choice only. Each step's result is shown, success or error.
   canEdit=false shows the saved decision read-only. */
export default function SessionFollowUpDecision({ sessionId, notify, onSaved, canEdit = true }) {
  const [state, setState] = useState({ status: "loading", error: "", saved: null, context: null, followUp: null });
  const [required, setRequired] = useState("");
  const [purpose, setPurpose] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [details, setDetails] = useState("");
  const [noReason, setNoReason] = useState(""); // why no further session is needed
  const [noRemarks, setNoRemarks] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [saved, context] = await Promise.all([getSessionFollowUpDecision(sessionId), getSessionContext(sessionId)]);
        const open = context ? await listFollowUps({ clientId: context.client_id, type: "Type A", openOnly: true }).catch(() => []) : [];
        if (cancelled) return;
        const followUp = open[0] || null;
        if (saved) {
          setRequired(saved.follow_up_required ? "yes" : "no");
          setPurpose(saved.follow_up_purpose || "");
          setDate(saved.follow_up_date || "");
          setDetails(saved.follow_up_details || "");
          if (!saved.follow_up_required && saved.no_follow_up_reason) {
            const parts = splitReason(saved.no_follow_up_reason);
            setNoReason(parts.reason);
            setNoRemarks(parts.remarks);
          }
          if (saved.follow_up_required && followUp && followUp.proposed_starts_at) setTime(clock24(followUp.proposed_starts_at));
        }
        setState({ status: "ready", error: "", saved, context, followUp });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            error: describeAppointmentError(error, "Could not load the follow-up decision."),
            saved: null,
            context: null,
            followUp: null,
          });
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const today = todayInputValue();
  const errors = {};
  if (required === "yes") {
    const trimmed = purpose.trim();
    if (trimmed.length < 3 || trimmed.length > 120) errors.purpose = "Add a short purpose (3–120 characters).";
    if (!date) errors.date = "Choose the follow-up date.";
    else if (date < today) errors.date = "Choose today or a later date.";
    if (!time) errors.time = "Choose the follow-up time (24-hour, for example 14:30).";
    else {
      const start = followUpStart(date, time);
      if (!start) errors.time = "Choose a valid 24-hour time.";
      else if (date && start.getTime() <= Date.now()) errors.time = "Choose a time later than now.";
    }
    if (details.length > 1000) errors.details = "Keep the details under 1000 characters.";
  }
  if (required === "no") {
    if (!noReason) errors.noReason = "Choose why no further session is needed.";
    else if (noReason === OTHER_REASON && noRemarks.trim().length < 3) errors.noReason = "Add a short note explaining the reason.";
    else if (reasonWithRemarks(noReason, noRemarks).length > 500) errors.noReason = "Keep the reason and remarks under 500 characters.";
  }
  const show = (field) => (submitted ? errors[field] : undefined);

  async function save(event) {
    event.preventDefault();
    if (!canEdit || busy || (required !== "yes" && required !== "no")) return;
    setSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    if (!state.context) {
      setState((current) => ({ ...current, error: "The session record could not be found." }));
      return;
    }
    setBusy(true);
    setSteps([]);
    setState((current) => ({ ...current, error: "" }));
    try {
      const result = await recordFollowUpDecision(state.context, {
        followUpRequired: required === "yes",
        purpose: purpose.trim(),
        date,
        time,
        details: details.trim(),
        noFollowUpReason: required === "no" ? reasonWithRemarks(noReason, noRemarks) : "",
      });
      setSteps(result.steps);
      setState((current) => ({ ...current, saved: result.decision, followUp: result.followUp || current.followUp }));
      if (onSaved) onSaved(result.decision);
      const failed = result.steps.find((step) => !step.ok);
      if (notify) notify(failed ? "Decision saved, but not every step finished. See the details." : required === "yes" ? "Follow-up created and time held." : "Follow-up decision saved.", failed ? "error" : "success");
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

  const followUp = state.followUp;

  return (
    <form className={styles.sessionFollowUpForm} onSubmit={save} noValidate>
      <fieldset disabled={!canEdit || busy}>
        <legend>Follow-up decision</legend>
        <div className={styles.sessionFollowUpChoices} role="radiogroup" aria-label="Follow-up required">
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="yes" checked={required === "yes"} onChange={() => setRequired("yes")} />
            Follow-up required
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
                setTime("");
                setDetails("");
              }}
            />
            No follow-up required
          </label>
        </div>
        {required === "no" && (
          <div className={styles.sessionFollowUpFields}>
            <div className="field">
              <label htmlFor={`no-follow-up-reason-${sessionId}`}>Why is no further session needed?</label>
              <select
                id={`no-follow-up-reason-${sessionId}`}
                value={noReason}
                aria-invalid={Boolean(show("noReason"))}
                onChange={(event) => setNoReason(event.target.value)}
              >
                <option value="">Choose a reason</option>
                {NO_FOLLOW_UP_REASONS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`no-follow-up-remarks-${sessionId}`}>Remarks{noReason === OTHER_REASON ? "" : " (optional)"}</label>
              <textarea
                id={`no-follow-up-remarks-${sessionId}`}
                rows={2}
                maxLength={400}
                value={noRemarks}
                onChange={(event) => setNoRemarks(event.target.value)}
              />
            </div>
            {show("noReason") && <p className="field-error" role="alert">{errors.noReason}</p>}
          </div>
        )}
        {required === "yes" && (
          <div className={styles.sessionFollowUpFields}>
            <div className="field">
              <label htmlFor={`follow-up-purpose-${sessionId}`}>Purpose</label>
              <input
                id={`follow-up-purpose-${sessionId}`}
                value={purpose}
                onChange={(event) => setPurpose(event.target.value)}
                maxLength={120}
                aria-invalid={Boolean(show("purpose"))}
              />
              {show("purpose") && <p className="field-error" role="alert">{errors.purpose}</p>}
            </div>
            <div className="field">
              <label htmlFor={`follow-up-date-${sessionId}`}>Follow-up date</label>
              <input
                id={`follow-up-date-${sessionId}`}
                type="date"
                min={today}
                value={date}
                aria-invalid={Boolean(show("date"))}
                onChange={(event) => setDate(event.target.value)}
              />
              {show("date") && <p className="field-error" role="alert">{errors.date}</p>}
            </div>
            <div className="field">
              <label htmlFor={`follow-up-time-${sessionId}`}>Follow-up time (24-hour)</label>
              <TimePicker24 id={`follow-up-time-${sessionId}`} value={time} onChange={setTime} invalid={Boolean(show("time"))} label="Follow-up time" />
              {show("time") && <p className="field-error" role="alert">{errors.time}</p>}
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
              {show("details") && <p className="field-error" role="alert">{errors.details}</p>}
            </div>
            <p className="subtle-text" style={{ margin: 0 }}>
              Saving creates a next-session follow-up and holds this time as Tentative. The clinic team confirms it with the client.
            </p>
          </div>
        )}
      </fieldset>
      {state.saved && steps.length === 0 && (
        <p className="subtle-text" role="status">
          Saved: {state.saved.follow_up_required ? "follow-up required" : "no follow-up required"}
          {state.saved.follow_up_required ? ` · ${state.saved.follow_up_purpose} · ${formatDate(state.saved.follow_up_date)}` : ""}.
          {state.saved.follow_up_required && followUp
            ? ` Follow-up record: ${displayStatus(followUp)}${followUp.proposed_starts_at ? ` at ${clock24(followUp.proposed_starts_at)}` : ""}.`
            : ""}
        </p>
      )}
      {steps.length > 0 && (
        <ul className="subtle-text" role="status" style={{ margin: 0, paddingLeft: 18 }}>
          {steps.map((step, index) => (
            <li key={index} className={step.ok ? "" : "field-error"}>
              {step.ok ? "✓ " : "✗ "}
              {step.text}
            </li>
          ))}
        </ul>
      )}
      {state.error && <p className="field-error" role="alert">{state.error}</p>}
      {canEdit && (
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || (required !== "yes" && required !== "no")}>
          {busy ? "Saving…" : required === "yes" ? "Save and create follow-up" : "Save follow-up decision"}
        </button>
      )}
    </form>
  );
}
