"use client";

import { useEffect, useState } from "react";
import { STATUS_META, addDays, appointmentsOnDay, formatClock24, startOfDay } from "../../lib/calendar";
import { isFollowUpSession, listSessions } from "../../lib/sessionsApi";
import styles from "./dashboard.module.css";

/* Day view list: that day's sessions in time order with client, time, session type and status.
   Session type comes from the session row (sessions.session_type); "Follow-up" vs "New" uses the strict
   definition (session_type = 'Follow-up'). Cancelled and rescheduled appointments stay listed with their status.
   Assigned follow-ups that are not booked yet (type "follow_up_hold") are listed after the booked sessions. */
export default function CalendarDayList({ psychologistId, day, appointments, onSelectAppointment }) {
  const all = appointmentsOnDay(appointments, day);
  const items = all.filter((item) => item.type !== "follow_up_hold");
  const followUps = all.filter((item) => item.type === "follow_up_hold");
  const dayStart = startOfDay(day);
  const key = psychologistId ? `${psychologistId}|${+dayStart}` : "";
  const [sessions, setSessions] = useState({ key: "", byAppointment: {}, error: "" });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    listSessions({ psychologistId, from: dayStart, to: addDays(dayStart, 1) })
      .then((rows) => {
        if (cancelled) return;
        setSessions({ key, byAppointment: Object.fromEntries(rows.map((row) => [row.appointment_id, row])), error: "" });
      })
      .catch((error) => {
        console.error("Failed to load the day's sessions:", error);
        if (!cancelled) setSessions({ key, byAppointment: {}, error: "Session types could not be loaded." });
      });
    return () => {
      cancelled = true;
    };
    // dayStart is derived from key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, psychologistId]);

  const loaded = sessions.key === key;

  return (
    <div style={{ padding: "12px 16px" }}>
      <p className={styles.sectionLabel}>Sessions in time order</p>
      {sessions.error ? <p className="field-error" role="alert">{sessions.error}</p> : null}
      {items.length === 0 && followUps.length === 0 ? (
        <p className={styles.emptyNote}>No sessions on this day.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Client</th>
                <th scope="col">Session type</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const session = sessions.byAppointment[item.id];
                const followUp = session ? isFollowUpSession(session) : item.type === "follow_up";
                return (
                  <tr key={item.id}>
                    <td className="num">
                      {formatClock24(item.start)}–{formatClock24(item.end)}
                    </td>
                    <td>
                      <button type="button" className="link-btn" onClick={() => onSelectAppointment(item)}>
                        {item.clientName}
                      </button>
                    </td>
                    <td>
                      {session ? session.session_type : loaded ? item.serviceType || "—" : "…"}{" "}
                      <span className={`badge ${followUp ? "tone-warning" : "tone-info"}`}>{followUp ? "Follow-up" : "New"}</span>
                    </td>
                    <td>{STATUS_META[item.status].label}</td>
                  </tr>
                );
              })}
              {followUps.map((entry) => (
                <tr key={`fu-${entry.id}`}>
                  <td className="num">
                    {formatClock24(entry.start)}–{formatClock24(entry.end)}
                  </td>
                  <td>
                    <button type="button" className="link-btn" onClick={() => onSelectAppointment(entry)}>
                      {entry.clientName}
                    </button>
                  </td>
                  <td>
                    Follow-up, not booked yet <span className="badge tone-warning">Follow-up</span>
                  </td>
                  <td>{entry.holdLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
