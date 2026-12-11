"use client";

import { useEffect, useMemo, useState } from "react";
import Icon from "../Icon";
import { listReminders, recordReminderDelivery, recordReminderResponse } from "../../lib/remindersApi";
import { isCallReminder, reminderLabel, reminderMessage, telLink } from "../../lib/reminderSteps";
import { REMINDER_ACTIVE_APPOINTMENT_STATUSES } from "../../lib/reminderDue";
import { whatsappMessageLink } from "../../lib/followUpMessages";

/* Appointment reminders for the next 2 days, with how many are done.
   1. WhatsApp, 2 days before: tapping WhatsApp opens the message and records it as Sent, no extra step.
   2. Confirmation call, the day before: tapping Call records the call; then tap Confirmed or No answer. */

const clock = (value) => new Date(value).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
const day = (value) => new Date(value).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });


export default function AppointmentReminders({ appointments, now, psychologistNames = {}, notify }) {
  const [state, setState] = useState({ status: "loading", rows: [], allowed: true });
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState(null);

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
  const sent = rows.filter((row) => row.delivery_status === "Sent" || row.delivery_status === "Delivered").length;
  const percent = rows.length ? Math.round((sent / rows.length) * 100) : 0;

  async function recordAnswer(row, response) {
    if (busyId) return;
    setBusyId(row.id);
    setState((current) => ({
      ...current,
      rows: current.rows.map((item) => (item.id === row.id ? { ...item, client_response: response } : item)),
    }));
    try {
      await recordReminderResponse(row.id, { response });
      notify?.(response === "Confirmed" ? `${row.appointment.client_name} confirmed` : "Saved");
    } catch (error) {
      console.error("Failed to record the answer:", error);
      notify?.("The answer could not be saved. Please try again.", "error");
      setReload((n) => n + 1);
    } finally {
      setBusyId(null);
    }
  }

  async function markSent(row) {
    if (busyId) return;
    setBusyId(row.id);
    // Optimistic: the message is already open in WhatsApp.
    setState((current) => ({
      ...current,
      rows: current.rows.map((item) => (item.id === row.id ? { ...item, delivery_status: "Sent" } : item)),
    }));
    try {
      await recordReminderDelivery(row.id, { status: "Sent" });
    } catch (error) {
      console.error("Failed to record the reminder:", error);
      notify?.("The reminder could not be marked as sent. Please try again.", "error");
      setReload((n) => n + 1);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel ar" id="appointment-reminders" aria-label="Appointment reminders">
      <div className="ar-head">
        <h2>
          <Icon name="bell" /> Appointment reminders
        </h2>
        {state.status === "ready" && state.allowed && rows.length > 0 && (
          <div className="ar-progress" aria-label={`${sent} of ${rows.length} sent`}>
            <span>
              <b>{sent}</b> of {rows.length} done
            </span>
            <span className="ar-bar" aria-hidden="true">
              <i style={{ width: `${percent}%` }} />
            </span>
          </div>
        )}
      </div>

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
      {state.status === "ready" && state.allowed && rows.length === 0 && (
        <p className="appt-empty">No reminders for the next 2 days.</p>
      )}

      {rows.length > 0 && (
        <ul className="ar-list">
          {rows.map((row) => {
            const done = row.delivery_status === "Sent" || row.delivery_status === "Delivered";
            const late = !done && now && new Date(row.due_at) < now;
            const phone = row.appointment.client_phone;
            return (
              <li key={row.id} className={done ? "is-done" : ""}>
                <span className="ar-time">
                  {day(row.appointment.starts_at)}
                  <b>{clock(row.appointment.starts_at)}</b>
                </span>
                <span className="ar-text">
                  <strong>{row.appointment.client_name}</strong>
                  <small>
                    {reminderLabel(row.reminder_number)}
                    {psychologistNames[row.appointment.psychologist_id] ? ` · ${psychologistNames[row.appointment.psychologist_id]}` : ""}
                    {row.client_response ? ` · ${row.client_response}` : ""}
                  </small>
                </span>
                {done && isCallReminder(row.reminder_number) && !row.client_response ? (
                  <span className="ar-answer">
                    <button type="button" className="appt-btn" disabled={busyId === row.id} onClick={() => void recordAnswer(row, "Confirmed")}>
                      Confirmed
                    </button>
                    <button type="button" className="appt-btn" disabled={busyId === row.id} onClick={() => void recordAnswer(row, "No Response")}>
                      No answer
                    </button>
                  </span>
                ) : done ? (
                  <span className="ar-state is-sent">
                    <Icon name="checkCircle" /> {isCallReminder(row.reminder_number) ? "Called" : "Sent"}
                  </span>
                ) : row.delivery_status === "Failed" ? (
                  <span className="ar-state is-late">Failed</span>
                ) : (
                  <span className={`ar-state ${late ? "is-late" : ""}`}>{late ? "Due now" : `By ${clock(row.due_at)}`}</span>
                )}
                {!done && phone && isCallReminder(row.reminder_number) ? (
                  <a
                    className="appt-btn dark ar-send"
                    href={telLink(phone)}
                    onClick={() => void markSent(row)}
                    aria-label={`Call ${row.appointment.client_name} to confirm`}
                  >
                    <Icon name="phone" /> Call
                  </a>
                ) : !done && phone ? (
                  <a
                    className="appt-btn dark ar-send"
                    href={whatsappMessageLink(phone, reminderMessage(row.appointment.client_name, row.appointment.starts_at))}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => void markSent(row)}
                    aria-label={`Send the reminder to ${row.appointment.client_name} on WhatsApp`}
                  >
                    <Icon name="chat" /> WhatsApp
                  </a>
                ) : !done ? (
                  <span className="ar-state">No phone</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
