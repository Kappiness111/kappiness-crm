"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import Icon from "../Icon";
import ReminderTestMessage from "./ReminderTestMessage";
import { listReminders, recordReminderDelivery, recordReminderNoAnswer, recordReminderResponse } from "../../lib/remindersApi";
import { REMINDER_ACTIVE_APPOINTMENT_STATUSES } from "../../lib/reminderDue";
import { whatsappMessageLink } from "../../lib/followUpMessages";
import { isWhatsAppOpened, isWhatsAppSaving, nextBulkStep, whatsappSendFlow } from "../../lib/reminderSendFlow";
import { isCallReminder, isReminderDone, noAnswerTries, reminderLabel, reminderMessage, telLink } from "../../lib/reminderSteps";

/* Appointment reminders for the next 2 days, with how many are done. For a session on the 15th:
   1. WhatsApp on the 13th: tapping WhatsApp only opens the chat with the message (nothing is recorded: the CRM cannot
      see whether it was sent). After sending it, staff tap "Mark as sent", or "Not sent" to go back without recording
      anything (reminderSendFlow.js). "Send all" goes through every unsent WhatsApp one after another the same way.
   2. Call on the 14th and 3. call 1 hour before: tapping Call only opens the dialler. Then tap "No answer" (stays on
      the list to call again, tries are counted) or "Confirmed" / "Reschedule".
   Reschedule: the client can't make it. Their answer is recorded and the reschedule form opens straight away for that
   appointment (onReschedule). The new time is the one agreed on the call, so it is saved as Confirmed; the old
   appointment is kept as Rescheduled and leaves this list. If the form is closed first, "Pick new time" reopens it. */

const clock = (value) => new Date(value).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
const day = (value) => new Date(value).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

export default function AppointmentReminders({ appointments, now, psychologistNames = {}, notify, onReschedule = null }) {
  const [state, setState] = useState({ status: "loading", rows: [], allowed: true });
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState(null);
  const [bulk, setBulk] = useState(null); // { ids: [...], index } while sending every WhatsApp in turn
  const [sendFlow, dispatchSend] = useReducer(whatsappSendFlow, {}); // WhatsApp opened / saving, per reminder
  const recording = useRef(new Set()); // reminders being marked sent now: a second tap does nothing

  // Active appointments from now until the end of the day after tomorrow (the WhatsApp goes 2 days before).
  const upcoming = useMemo(() => {
    if (!now) return [];
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
    return appointments.filter(
      (item) =>
        REMINDER_ACTIVE_APPOINTMENT_STATUSES.includes(item.status) &&
        new Date(item.starts_at) >= now &&
        new Date(item.starts_at) < end
    );
  }, [appointments, now]);
  const idsKey = upcoming.map((item) => item.id).sort().join(",");

  useEffect(() => {
    let cancelled = false;
    const ids = idsKey ? idsKey.split(",") : [];
    listReminders(ids)
      .then((result) => !cancelled && setState({ status: "ready", rows: result.rows, allowed: result.allowed }))
      .catch((error) => {
        console.error("Failed to load reminders:", error);
        if (!cancelled) setState({ status: "error", rows: [], allowed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [idsKey, reload]);

  const byId = Object.fromEntries(upcoming.map((item) => [item.id, item]));
  const rows = state.rows
    .filter((row) => byId[row.appointment_id] && row.delivery_status !== "Cancelled")
    .map((row) => ({ ...row, appointment: byId[row.appointment_id] }))
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at));
  const done = rows.filter(isReminderDone).length;
  const percent = rows.length ? Math.round((done / rows.length) * 100) : 0;
  const messageLink = (row) => whatsappMessageLink(row.appointment.client_phone, reminderMessage(row.appointment.client_name, row.appointment.starts_at));
  // WhatsApp reminders due by the end of today and not sent yet, with a number WhatsApp can open: what "Send all"
  // goes through.
  const endOfToday = now ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) : null;
  const unsentWhatsApp = rows.filter(
    (row) =>
      !isCallReminder(row.reminder_number) &&
      !isReminderDone(row) &&
      messageLink(row) &&
      endOfToday &&
      new Date(row.due_at) < endOfToday
  );

  function patchRow(id, changes) {
    setState((current) => ({ ...current, rows: current.rows.map((item) => (item.id === id ? { ...item, ...changes } : item)) }));
  }

  async function run(row, changes, action, success) {
    if (busyId) return;
    setBusyId(row.id);
    patchRow(row.id, changes); // optimistic
    try {
      const saved = await action();
      if (saved) patchRow(row.id, saved);
      if (success) notify?.(success);
    } catch (error) {
      console.error("Failed to update the reminder:", error);
      notify?.(error?.message || "Could not save. Please try again.", "error");
      setReload((n) => n + 1);
    } finally {
      setBusyId(null);
    }
  }

  // "Mark as sent": only after WhatsApp was opened for this reminder, once. Not optimistic: the row shows Sent only
  // when the database has recorded it. Returns true when recorded.
  async function markSent(row) {
    if (!isWhatsAppOpened(sendFlow, row.id) || recording.current.has(row.id)) return false;
    recording.current.add(row.id);
    dispatchSend({ type: "confirm", id: row.id });
    try {
      const saved = await recordReminderDelivery(row.id, { status: "Sent" });
      patchRow(row.id, saved || { delivery_status: "Sent" });
      dispatchSend({ type: "saved", id: row.id });
      notify?.(`WhatsApp reminder to ${row.appointment.client_name} recorded as sent.`);
      return true;
    } catch (error) {
      console.error("Failed to record the reminder as sent:", error);
      dispatchSend({ type: "failed", id: row.id });
      notify?.(error?.message || "Could not save. Please try again.", "error");
      setReload((n) => n + 1);
      return false;
    } finally {
      recording.current.delete(row.id);
    }
  }

  const noAnswer = (row) =>
    run(
      row,
      { delivery_status: "Failed", failure_reason: `No answer (${noAnswerTries(row) + 1})` },
      () => recordReminderNoAnswer(row.id),
      `No answer from ${row.appointment.client_name}. Call again later.`
    );

  // The call reached the client: record the call, then their answer.
  const answered = (row, response) =>
    run(
      row,
      { delivery_status: "Sent", client_response: response },
      async () => {
        if (row.delivery_status !== "Sent" && row.delivery_status !== "Delivered") await recordReminderDelivery(row.id, { status: "Sent" });
        return recordReminderResponse(row.id, { response });
      },
      response === "Confirmed" ? `${row.appointment.client_name} confirmed` : null
    );

  // The client can't come at this time: record it and open the reschedule form for this appointment.
  async function wantsReschedule(row) {
    if (row.client_response !== "Wants to Reschedule") await answered(row, "Wants to Reschedule");
    onReschedule?.(row.appointment);
  }

  const bulkRow = bulk ? rows.find((row) => row.id === bulk.ids[bulk.index]) || null : null;
  function bulkNext() {
    setBulk((current) => nextBulkStep(current));
  }
  // Skip or Stop: the current reminder goes back to not sent; nothing is recorded.
  function bulkLeave(next) {
    if (bulkRow) dispatchSend({ type: "cancel", id: bulkRow.id });
    if (next) bulkNext();
    else setBulk(null);
  }
  async function bulkMarkSent() {
    if (bulkRow && (await markSent(bulkRow))) bulkNext();
  }

  return (
    <section className="panel ar" id="appointment-reminders" aria-label="Appointment reminders">
      <div className="ar-head">
        <h2>
          <Icon name="bell" /> Appointment reminders
        </h2>
        {state.status === "ready" && state.allowed && rows.length > 0 && (
          <div className="ar-progress" aria-label={`${done} of ${rows.length} done`}>
            <span>
              <b>{done}</b> of {rows.length} done
            </span>
            <span className="ar-bar" aria-hidden="true">
              <i style={{ width: `${percent}%` }} />
            </span>
          </div>
        )}
        {/* Also offered again when the current "Send all" reminder has left the list (e.g. cancelled meanwhile). */}
        {unsentWhatsApp.length > 1 && (!bulk || !bulkRow) && (
          <button type="button" className="appt-btn dark ar-bulk-btn" onClick={() => setBulk({ ids: unsentWhatsApp.map((row) => row.id), index: 0 })}>
            <Icon name="chat" /> Send all WhatsApp ({unsentWhatsApp.length})
          </button>
        )}
      </div>

      {bulk && bulkRow && (
        <div className="ar-bulk" role="region" aria-label="Send all WhatsApp reminders">
          <div className="ar-bulk-top">
            <span>
              Sending <b>{bulk.index + 1}</b> of {bulk.ids.length}
            </span>
            <span className="ar-bar" aria-hidden="true">
              <i style={{ width: `${Math.round((bulk.index / bulk.ids.length) * 100)}%` }} />
            </span>
            <button type="button" className="link-btn" disabled={isWhatsAppSaving(sendFlow, bulkRow.id)} onClick={() => bulkLeave(false)}>
              Stop
            </button>
          </div>
          <div className="ar-bulk-who">
            <strong>{bulkRow.appointment.client_name}</strong>
            <small>
              Session {day(bulkRow.appointment.starts_at)}, {clock(bulkRow.appointment.starts_at)}
            </small>
          </div>
          <p className="ar-bulk-msg">{reminderMessage(bulkRow.appointment.client_name, bulkRow.appointment.starts_at)}</p>
          <p className="ar-bulk-hint">
            {isReminderDone(bulkRow)
              ? "Already recorded as sent."
              : sendFlow[bulkRow.id]
                ? "Sent it in WhatsApp? Mark it as sent. If not, skip it: nothing is recorded."
                : "Open WhatsApp, send the message, then come back and mark it as sent."}
          </p>
          <div className="ar-bulk-actions">
            <button type="button" className="appt-btn" disabled={isWhatsAppSaving(sendFlow, bulkRow.id)} onClick={() => bulkLeave(true)}>
              {isReminderDone(bulkRow) ? "Next" : "Skip (not sent)"}
            </button>
            {!isReminderDone(bulkRow) && messageLink(bulkRow) ? (
              <a
                className="appt-btn"
                href={messageLink(bulkRow)}
                target="_blank"
                rel="noreferrer"
                onClick={() => dispatchSend({ type: "open", id: bulkRow.id })}
              >
                <Icon name="chat" /> Open WhatsApp
              </a>
            ) : null}
            {!isReminderDone(bulkRow) ? (
              <button
                type="button"
                className="appt-btn dark"
                disabled={!sendFlow[bulkRow.id] || isWhatsAppSaving(sendFlow, bulkRow.id)}
                onClick={() => void bulkMarkSent()}
              >
                <Icon name="check" /> {isWhatsAppSaving(sendFlow, bulkRow.id) ? "Saving…" : "Mark as sent & next"}
              </button>
            ) : null}
          </div>
        </div>
      )}

      {state.status === "loading" && <p className="appt-empty">Loading…</p>}
      {state.status === "error" && (
        <p className="appt-empty">
          Reminders couldn&apos;t load.{" "}
          <button type="button" className="link-btn" onClick={() => setReload((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      {state.status === "ready" && !state.allowed && <p className="appt-empty">Reminders are sent by staff.</p>}
      {state.status === "ready" && state.allowed && rows.length === 0 && <p className="appt-empty">No reminders for the next 2 days.</p>}

      {rows.length > 0 && (
        <ul className="ar-list">
          {rows.map((row) => {
            const call = isCallReminder(row.reminder_number);
            const finished = isReminderDone(row);
            const late = !finished && now && new Date(row.due_at) < now;
            const phone = row.appointment.client_phone;
            const tries = call ? noAnswerTries(row) : 0;
            const busy = busyId === row.id;
            const link = !call && phone ? messageLink(row) : null;
            const sending = sendFlow[row.id]; // "opened" | "saving" | undefined
            return (
              <li key={row.id} className={`${finished ? "is-done" : ""} ${call ? "is-call" : ""}`}>
                <span className="ar-time">
                  {day(row.appointment.starts_at)}
                  <b>{clock(row.appointment.starts_at)}</b>
                </span>
                <span className="ar-text">
                  <strong>{row.appointment.client_name}</strong>
                  <small>
                    {reminderLabel(row.reminder_number)}
                    {psychologistNames[row.appointment.psychologist_id] ? ` · ${psychologistNames[row.appointment.psychologist_id]}` : ""}
                  </small>
                </span>

                {finished && call && row.client_response === "Wants to Reschedule" ? (
                  <span className="ar-call">
                    <span className="ar-state is-late">
                      <Icon name="alert" /> Wants to reschedule
                    </span>
                    {onReschedule ? (
                      <button type="button" className="appt-btn dark" onClick={() => onReschedule(row.appointment)}>
                        <Icon name="calendar" /> Pick new time
                      </button>
                    ) : null}
                  </span>
                ) : finished ? (
                  <span className="ar-state is-sent">
                    <Icon name="checkCircle" /> {call ? "Confirmed" : "Sent"}
                  </span>
                ) : tries > 0 ? (
                  <span className="ar-state is-late">No answer{tries > 1 ? ` ×${tries}` : ""} · call again</span>
                ) : (
                  <span className={`ar-state ${late ? "is-late" : ""}`}>{late ? "Due now" : `${day(row.due_at)}, ${clock(row.due_at)}`}</span>
                )}

                {!finished && !phone ? <span className="ar-state">No phone</span> : null}

                {!finished && phone && !call && !link ? <span className="ar-state is-late">Check the phone number</span> : null}

                {!finished && link ? (
                  <span className="ar-call">
                    <a
                      className={`appt-btn ar-send ${sending ? "" : "dark"}`}
                      href={link}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => dispatchSend({ type: "open", id: row.id })}
                      aria-label={`Open WhatsApp with the reminder for ${row.appointment.client_name}`}
                    >
                      <Icon name="chat" /> WhatsApp
                    </a>
                    {sending ? (
                      <>
                        <button
                          type="button"
                          className="appt-btn ar-ok"
                          disabled={sending === "saving"}
                          onClick={() => void markSent(row)}
                          aria-label={`Mark the WhatsApp reminder to ${row.appointment.client_name} as sent`}
                        >
                          <Icon name="check" /> {sending === "saving" ? "Saving…" : "Mark as sent"}
                        </button>
                        <button
                          type="button"
                          className="appt-btn"
                          disabled={sending === "saving"}
                          onClick={() => dispatchSend({ type: "cancel", id: row.id })}
                        >
                          Not sent
                        </button>
                      </>
                    ) : null}
                  </span>
                ) : null}

                {!finished && phone && call ? (
                  <span className="ar-call">
                    <a className="appt-btn dark" href={telLink(phone)} aria-label={`Call ${row.appointment.client_name}`}>
                      <Icon name="phone" /> Call
                    </a>
                    <button type="button" className="appt-btn" disabled={busy} onClick={() => void noAnswer(row)}>
                      No answer
                    </button>
                    <button type="button" className="appt-btn ar-ok" disabled={busy} onClick={() => void answered(row, "Confirmed")}>
                      <Icon name="check" /> Confirmed
                    </button>
                    <button type="button" className="appt-btn" disabled={busy} onClick={() => void wantsReschedule(row)}>
                      <Icon name="calendar" /> Reschedule
                    </button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {state.status === "ready" && state.allowed ? <ReminderTestMessage notify={notify} /> : null}
    </section>
  );
}
