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
  isDecisionPending,
  recordDecisionPending,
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
  const [state, setState] = useState({ status: "loading", error: "", saved: null, context: null, followUp: null, pending: null });
  const [pendingNote, setPendingNote] = useState("");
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
  const [editing, setEditing] = useState(false); // false: show the saved decision; true: show the form

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [saved, context] = await Promise.all([getSessionFollowUpDecision(sessionId), getSessionContext(sessionId)]);
        const [open, contacts] = context
          ? await Promise.all([
              listFollowUps({ clientId: context.client_id, type: "Type A", openOnly: true }),
              listFollowUps({ clientId: context.client_id, type: "Type B", openOnly: true }),
            ])
          : [[], []];
        if (cancelled) return;
        const pending = contacts.find(isDecisionPending) || null;
        if (!saved && pending) setRequired("pending");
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
        setEditing(!saved && !pending);
        setState({ status: "ready", error: "", saved, context, followUp: open[0] || null, pending });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            error: describeAppointmentError(error, "The follow-up decision could not be loaded."),
            saved: null,
            context: null,
            followUp: null,
            pending: null,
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

  async function savePending() {
    setBusy(true);
    setSteps([]);
    setState((current) => ({ ...current, error: "" }));
    try {
      const result = await recordDecisionPending(context, pendingNote);
      setState((current) => ({ ...current, pending: result.followUp }));
      setSteps([
        {
          ok: true,
          text: result.existing
            ? "The clinic team already has this client on their list to contact."
            : "Saved. The clinic team will call the client and book the next session when they decide.",
        },
      ]);
      setEditing(false);
      if (notify) notify("Decision pending: the clinic team will follow up with the client.", "success");
    } catch (error) {
      setState((current) => ({ ...current, error: describeAppointmentError(error, "Could not save. Please try again.") }));
    } finally {
      setBusy(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (!canEdit || busy || !["yes", "no", "pending"].includes(required)) return;
    if (required === "pending") {
      if (!context) {
        setState((current) => ({ ...current, error: "The session record could not be found." }));
        return;
      }
      await savePending();
      return;
    }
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
      if (!failed) setEditing(false);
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

  if (!editing && (saved || state.pending)) {
    const heldAt = followUp && followUp.proposed_starts_at ? new Date(followUp.proposed_starts_at) : null;
    const summary = saved
      ? saved.follow_up_required
        ? {
            tone: "is-yes",
            title: "Follow-up recommended",
            lines: [
              heldAt
                ? `${heldAt.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}, ${formatTime(heldAt)}`
                : saved.follow_up_date
                  ? `${formatDate(saved.follow_up_date)}, time to be set by the clinic team`
                  : "",
              followUp ? `Status: ${displayStatus(followUp)}` : "",
              saved.follow_up_details ? `Note: ${saved.follow_up_details}` : "",
            ],
          }
        : { tone: "is-no", title: "No follow-up needed", lines: [saved.no_follow_up_reason || ""] }
      : {
          tone: "is-pending",
          title: "Decision pending",
          lines: ["The clinic team will call the client and book when they decide."],
        };
    return (
      <div className={`fu-summary ${summary.tone}`} role="status">
        <div className="fu-summary-text">
          <strong>{summary.title}</strong>
          {summary.lines.filter(Boolean).map((line) => (
            <span key={line}>{line}</span>
          ))}
          {steps.filter((step) => !step.ok).map((step, index) => (
            <span key={index} className="field-error">
              {step.text}
            </span>
          ))}
        </div>
        {canEdit && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setSteps([]);
              setSubmitted(false);
              setEditing(true);
            }}
          >
            Change
          </button>
        )}
      </div>
    );
  }

  return (
    <form className={styles.sessionFollowUpForm} onSubmit={save} noValidate>
      <fieldset disabled={!canEdit || busy}>
        <legend>Follow-up decision</legend>
        <div className={styles.sessionFollowUpChoices} role="radiogroup" aria-label="Follow-up decision">
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="yes" checked={required === "yes"} onChange={() => setRequired("yes")} />
            Follow-up recommended
          </label>
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="no" checked={required === "no"} onChange={() => setRequired("no")} />
            No follow-up needed
          </label>
          <label>
            <input type="radio" name={`follow-up-${sessionId}`} value="pending" checked={required === "pending"} onChange={() => setRequired("pending")} />
            Decision pending
          </label>
        </div>
        {required === "pending" && (
          <div className={styles.sessionFollowUpFields}>
            <div className="field">
              <label htmlFor={`pending-note-${sessionId}`}>Note for the clinic team (optional)</label>
              <textarea
                id={`pending-note-${sessionId}`}
                rows={2}
                maxLength={300}
                value={pendingNote}
                placeholder="For example: will decide after talking to family"
                onChange={(event) => setPendingNote(event.target.value)}
              />
            </div>
          </div>
        )}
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
      {!saved && state.pending && steps.length === 0 && (
        <p className="subtle-text" role="status">
          Decision pending. The clinic team will contact the client.
        </p>
      )}
      {saved && steps.length === 0 && (
        <p className="subtle-text" role="status">
          {saved.follow_up_required
            ? `Saved: follow-up recommended on ${formatDate(saved.follow_up_date)}.${
                followUp
                  ? ` Follow-up: ${displayStatus(followUp)}${followUp.proposed_starts_at ? ` at ${formatTime(followUp.proposed_starts_at)}` : ", time to be booked by the clinic team"}.`
                  : ""
              }`
            : `Saved: no follow-up needed.${saved.no_follow_up_reason ? ` Reason: ${saved.no_follow_up_reason}` : ""}`}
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
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !["yes", "no", "pending"].includes(required)}>
          {busy ? "Saving…" : "Save follow-up decision"}
        </button>
      )}
    </form>
  );
}
