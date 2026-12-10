"use client";

import { STATUS_META, TYPE_META, formatClock24 } from "../../lib/calendar";
import styles from "./dashboard.module.css";

const STATUS_CLASS = {
  confirmed: styles.statusConfirmed,
  completed: styles.statusCompleted,
  cancelled: styles.statusCancelled,
  rescheduled: styles.statusCancelled,
  missed: styles.statusMissed,
};

/* One appointment. `position` places it inside the time grid; without it the card sits in a list.
   Type and status are always written out as well as coloured, so colour is never the only signal. */
export default function AppointmentCard({ appointment, position, onSelect }) {
  const isHold = appointment.type === "follow_up_hold";
  const allDay = Boolean(appointment.allDay); // a follow-up with a date but no time yet
  const isFollowUp = appointment.type === "follow_up" || isHold;
  const showStatus = appointment.status !== "scheduled";
  const statusText = isHold ? appointment.holdLabel : STATUS_META[appointment.status].label;
  const classes = [
    styles.card,
    isHold ? styles.typeHold : isFollowUp ? styles.typeFollow : "",
    STATUS_CLASS[appointment.status] || "",
    position ? "" : styles.cardStatic,
  ].join(" ");

  let style;
  if (position) {
    const width = 100 / position.columns;
    style = {
      top: position.top,
      height: position.height,
      left: `calc(${position.column * width}% + 2px)`,
      width: `calc(${width}% - 4px)`,
    };
  }

  const when = allDay ? "time to be set" : `${formatClock24(appointment.start)} to ${formatClock24(appointment.end)}`;
  const label = `${appointment.clientName}${appointment.psychologistName ? ` with ${appointment.psychologistName}` : ""}, ${when}, ${
    TYPE_META[appointment.type].label
  }${allDay ? "" : `, ${statusText}`}`;

  return (
    <button type="button" className={classes} style={style} onClick={() => onSelect(appointment)} aria-label={label}>
      <span className={styles.cardTime}>{allDay ? appointment.holdLabel : `${formatClock24(appointment.start)} – ${formatClock24(appointment.end)}`}</span>
      <span className={styles.cardName}>{appointment.clientName}</span>
      {appointment.psychologistName ? <span className={styles.cardTime}>{appointment.psychologistName}</span> : null}
      {!allDay && (isFollowUp || showStatus) && (!position || position.height >= 62) ? (
        <span className={styles.cardTags}>
          {isFollowUp ? <span className={styles.tag}>{isHold ? "Follow-up · not booked" : "Follow-up"}</span> : null}
          {showStatus ? <span className={styles.tag}>{statusText}</span> : null}
        </span>
      ) : null}
    </button>
  );
}