"use client";

import { useEffect, useState } from "react";
import FollowUpTimeField from "./FollowUpTimeField";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { formatDate, formatTime } from "../../lib/leads";
import { dateKey } from "../../lib/calendar";
import { displayStatus, listFollowUps, todayInputValue } from "../../lib/followUpsApi";
import {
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

/* The psychologist's after-session decision. "Follow-up required" records the decision AND creates a real
   next-session follow-up, holding the chosen date and 24-hour time as Tentative (see recordFollowUpDecision).
   "No follow-up required" records the choice only. Each step's result is shown, success or error.
   canEdit=false shows the saved decision read-only. */
export default function SessionFollowUpDecision({ sessionId, notify, onSaved, canEdit = true }) {
  const [state, setState] = useState({ status: "loading", error: "", saved: null, context: null, followUp: null });
  const [required, setRequired] = useState("");
  const [date, setDate] = useState("");
  const [slotStart, setSlotStart] = useState("");
  const [details, setDetails] = useState("");
  const [noReason, setNoReason] = useState(""); // why no further session is needed
  const [noRemarks, setNoRemarks] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);
  const [slotTick, setSlotTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [saved, context] = await Promise.all([getSessionFollowUpDecision(sessionId), getSessionContext(sessionId)]);
        const open = context ? await listFollowUps({ clientId: context.client_id, type: "Type A", openOnly: true }) : [];
        if (cancelled) return;
        if (saved) {
          setRequired(saved.follow_up_required ? "yes" : "no");
          setDate(saved.follow_up_date || "");
          setDetails(saved.follow_up_details || "");
          if (!saved.follow_up_required && saved.no_follow_up_reason) {
            const parts = splitReason(saved.no_follow_up_reason);
            setNoReason(parts.reason);
            setNoRemarks(parts.remarks);
          }
          const heldTime = open[0] && open[0].proposed_starts_at;
          if (heldTime && dateKey(new Date(heldTime)) === saved.follow_up_date) setSlotStart(heldTime);
        }
        setState({ status: "ready", error: "", saved, context, followUp: open[0] || null });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            error: describeAppointmentError(error, "The follow-up decision could not be loaded."),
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
  const context = state.context;
  const errors = {};
  if (required === "yes") {
    if (!date) errors.date = "Choose the follow-up date.";
    else if (date < today) errors.date = "Choose today or a later date.";
    if (!slotStart) errors.time = "Choose the follow-up time.";
    if (details.length > 1000) errors.details = "Please keep the notes under 1000 characters.";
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
    if (!context) {
      setState((current) => ({ ...current, error: "The session record could not be found." }));
      return;
    }
    setBusy(true);
    setSteps([]);
    setState((current) => ({ ...current, error: "" }));
    try {
      const result = await recordFollowUpDecision(context, {
        followUpRequired: required === "yes",
        date,
        slotStart: required === "yes" && slotStart ? slotStart : null,
        details: details.trim(),
        noFollowUpReason: required === "no" ? reasonWithRemarks(noReason, noRemarks) : "",
      });
      setSteps(result.steps);
      setState((current) => ({ ...current, saved: result.decision, followUp: result.followUp || current.followUp }));
      if (result.slotTaken) {
        setSlotStart("");
        setSlotTick((value) => value + 1);
      } else {
        const heldTime = result.followUp && result.followUp.proposed_starts_at;
        setSlotStart(heldTime && dateKey(new Date(heldTime)) === date ? heldTime : "");
        if (heldTime) setSlotTick((value) => value + 1);
      }
      if (onSaved) onSaved(result.decision);
      const failed = result.steps.find((step) => !step.ok);
      if (notify) {
        notify(failed ? "Saved, but one step needs your attention. Please see the details." : "Follow-up decision saved.", failed ? "error" : "success");
      }
    } catch (error) {
      setState((current) => ({ ...current, error: describeAppointmentError(error, "The follow-up decision could not be saved. Please try again.") }));
    } finally {
      setBusy(false);
    }
  }

  if (state.status === "loading") return <p className="subtle-text">Loading the follow-up decision…</p>;
  if (state.status === "error") return <p className="field-error" role="alert">{state.error}</p>;

  const followUp = state.followUp;
  const saved = state.saved;

  return (
    <form className={styles.sessionFollowUpForm} onSubmit={save} noValidate>
      <fieldset disabled={!canEdit || busy}>
        <legend>Follow-up decision</legend>
        <div className={styles.sessionFollowUpChoices} role="radiogroup" aria-label="Follow-up decision">
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="yes" checked={required === "yes"} onChange={() => setRequired("yes")} />
            Follow-up required
          </label>
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="no" checked={required === "no"} onChange={() => setRequired("no")} />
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
            <div className={styles.sessionFollowUpDateTime}>
              <div className="field">
                <label htmlFor={`follow-up-date-${sessionId}`}>Follow-up date</label>
                <input
                  id={`follow-up-date-${sessionId}`}
                  type="date"
                  min={today}
                  value={date}
                  aria-invalid={Boolean(show("date"))}
                  onChange={(event) => {
                    setDate(event.target.value);
                    setSlotStart("");
                  }}
                />
                {show("date") && <p className="field-error" role="alert">{errors.date}</p>}
              </div>
              <div>
                <FollowUpTimeField
                  id={`follow-up-time-${sessionId}`}
                  context={context}
                  date={date && date >= today ? date : ""}
                  value={slotStart}
                  onChange={setSlotStart}
                  refreshKey={slotTick}
                  disabled={!canEdit || busy || !date || date < today || !context}
                />
                {show("time") && <p className="field-error" role="alert">{errors.time}</p>}
              </div>
            </div>
            <div className="field">
              <label htmlFor={`follow-up-details-${sessionId}`}>Notes for the clinic team (optional)</label>
              <textarea id={`follow-up-details-${sessionId}`} rows={2} value={details} onChange={(event) => setDetails(event.target.value)} maxLength={1000} />
              {show("details") && <p className="field-error" role="alert">{errors.details}</p>}
            </div>
          </div>
        )}
      </fieldset>
      {saved && steps.length === 0 && (
        <p className="subtle-text" role="status">
          {saved.follow_up_required
            ? `Saved: follow-up required on ${formatDate(saved.follow_up_date)}.${
                followUp
                  ? ` Follow-up: ${displayStatus(followUp)}${followUp.proposed_starts_at ? ` at ${formatTime(followUp.proposed_starts_at)}` : ", time to be booked by the clinic team"}.`
                  : ""
              }`
            : `Saved: no follow-up required.${saved.no_follow_up_reason ? ` Reason: ${saved.no_follow_up_reason}` : ""}`}
        </p>
      )}
      {steps.length > 0 && (
        <ul className="subtle-text" role="status" style={{ margin: 0, paddingLeft: 18 }}>
          {steps.map((step, index) => (
            <li key={index} className={step.ok ? "" : "field-error"}>
              {step.ok ? "✓ " : "! "}
              {step.text}
            </li>
          ))}
        </ul>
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
