"use client";

import Icon from "../Icon";
import { formatClock24 } from "../../lib/calendar";
import { SLOT_STATUS } from "../../lib/scheduleCapacity";
import { Ring } from "../ui/MiniCharts";

/* One practitioner's day: header with hours, leave and capacity, then the numbered slots S1–S10.
   Every slot action calls a real operation through the handlers passed in by the board. */
export function SlotStatus({ appointment }) {
  const meta = SLOT_STATUS[appointment.status] || { label: appointment.status, tone: "" };
  return (
    <span className="slot-tags">
      <span className={`slot-status tone-${meta.tone}`} title={meta.hint}>
        {meta.label}
      </span>
      {appointment.rescheduled_from_id && appointment.status !== "Rescheduled" ? (
        <span className="slot-status tone-rescheduled" title="Moved here from another date or time">
          Rescheduled
        </span>
      ) : null}
      {appointment.recommendation_id ? <span className="slot-status tone-plain">Follow-up</span> : null}
    </span>
  );
}

const clockOf = (date) => formatClock24(date); // 24-hour, as in every calendar

export default function PractitionerCard({ day, matches, canManage, now, onBook, onOpen, onConfirm, onReschedule, onMarkSlotUnavailable, onFreeSlot, onToggleLeave, onOpenFollowUp }) {
  const { psychologist, slots, booked, capacity, available, onLeave, working, hours, toSchedule = [] } = day;
  const remainingText = !working ? "Not working this day" : onLeave ? "On leave" : `${available} slot${available === 1 ? "" : "s"} available`;

  return (
    <article className={`prac-card ${onLeave ? "is-leave" : ""}`} aria-label={`${psychologist.name}, ${booked} of ${capacity} slots booked`}>
      <header className="prac-head">
        <span className="prac-avatar" aria-hidden="true">
          {String(psychologist.name || "?").split(/s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join("")}
        </span>
        <div className="prac-id">
          <h3>
            {psychologist.name}
          </h3>
          <span className="prac-role">{hours || "No hours set"}</span>
        </div>
        <div className="prac-count">
          {onLeave ? (
            <span className="slot-status tone-leave">On leave</span>
          ) : (
            <Ring size={52} stroke={6} total={Math.max(capacity, 1)} segments={[{ value: booked, tone: booked >= capacity && capacity ? "wait" : "brand" }]} label={`${booked} of ${capacity} slots booked`}>
              <b>{booked}</b>
              <small>/{capacity}</small>
            </Ring>
          )}
        </div>
      </header>
      <div className="prac-strip" role="img" aria-label={`${booked} of ${capacity} slots booked`}>
        {slots
          .filter((slot) => slot.kind !== "off")
          .map((slot) => (
            <span
              key={slot.label}
              className={`strip-${slot.kind === "booked" ? (slot.appointment.status === "Confirmed" ? "ok" : slot.appointment.status === "Scheduled" ? "wait" : "done") : slot.kind}`}
              title={slot.kind === "hold" ? `Follow-up: ${slot.followUp.clientName}` : undefined}
            />
          ))}
      </div>
      <div className="prac-sub">
        <span>{remainingText}</span>
        {canManage && working && (
          <button type="button" className="text-button" onClick={() => onToggleLeave(day)}>
            {onLeave ? "Remove leave" : "Mark on leave"}
          </button>
        )}
      </div>

      {toSchedule.length > 0 && (
        <ul className="slot-todo" aria-label="Follow-ups without a time">
          {toSchedule.map((item) => (
            <li key={item.id}>
              <button type="button" className="slot-todo-btn" onClick={() => onOpenFollowUp && onOpenFollowUp(item.followUp)} disabled={!onOpenFollowUp}>
                <span className="slot-status tone-hold">Follow-up</span>
                <span className="slot-name">{item.clientName}</span>
                <small>time to be set</small>
              </button>
            </li>
          ))}
        </ul>
      )}

      <ol className="slot-list">
        {slots.map((slot) => {
          const dim = matches && !matches(slot);
          if (slot.kind === "hold") {
            const item = slot.followUp;
            return (
              <li key={slot.label} className={`sched-slot slot-hold ${dim ? "is-dim" : ""}`}>
                <span className="slot-when">
                  <b>{clockOf(slot.start)}</b>
                  <small>{slot.label}</small>
                </span>
                <button
                  type="button"
                  className="slot-main"
                  onClick={() => onOpenFollowUp && onOpenFollowUp(item.followUp)}
                  disabled={!onOpenFollowUp}
                  title={`${item.clientName}: follow-up, confirm with the client and book`}
                >
                  <span className="slot-name">{item.clientName}</span>
                  <span className="slot-tags">
                    <span className="slot-status tone-hold">Follow-up</span>
                    <span className="slot-status tone-plain">{item.statusLabel}</span>
                  </span>
                </button>
                {onOpenFollowUp && (
                  <span className="slot-actions">
                    <button type="button" className="slot-icon" onClick={() => onOpenFollowUp(item.followUp)} aria-label={`Book the follow-up for ${item.clientName}`} title="Confirm and book">
                      <Icon name="calendarCheck" />
                    </button>
                  </span>
                )}
              </li>
            );
          }
          if (slot.kind === "booked") {
            const appt = slot.appointment;
            const active = appt.status === "Scheduled" || appt.status === "Confirmed";
            const started = new Date(appt.starts_at) <= now;
            return (
              <li key={slot.label} className={`sched-slot slot-booked tone-${(SLOT_STATUS[appt.status] || {}).tone || ""} ${dim ? "is-dim" : ""}`}>
                <span className="slot-when">
                  <b>{clockOf(slot.start)}</b>
                  <small>{slot.label}</small>
                </span>
                <button type="button" className="slot-main" onClick={() => onOpen(appt)} title={`${appt.client_name}: open appointment details`}>
                  <span className="slot-name">{appt.client_name}</span>
                  {appt.notes ? <span className="slot-time">{appt.notes}</span> : null}
                  <SlotStatus appointment={appt} />
                </button>
                <span className="slot-actions">
                  {canManage && appt.status === "Scheduled" && (
                    <button type="button" className="slot-icon" onClick={() => onConfirm(appt)} aria-label={`Record client confirmation for ${appt.client_name}`} title="Record client confirmation">
                      <Icon name="check" />
                    </button>
                  )}
                  {appt.client_phone ? (
                    <a className="slot-icon" href={`tel:${appt.client_phone.replace(/\s+/g, "")}`} aria-label={`Call ${appt.client_name}`} title={`Call ${appt.client_phone}`}>
                      <Icon name="phone" />
                    </a>
                  ) : null}
                  {canManage && active && !started && (
                    <button type="button" className="slot-icon" onClick={() => onReschedule(appt)} aria-label={`Reschedule ${appt.client_name}`} title="Reschedule">
                      <Icon name="calendar" />
                    </button>
                  )}
                  <button type="button" className="slot-icon" onClick={() => onOpen(appt)} aria-label={`Edit appointment for ${appt.client_name}`} title="Edit or update appointment">
                    <Icon name="edit" />
                  </button>
                </span>
              </li>
            );
          }
          if (slot.kind === "free") {
            return (
              <li key={slot.label} className={`sched-slot slot-free ${dim ? "is-dim" : ""}`}>
                <span className="slot-when">
                  <b>{clockOf(slot.start)}</b>
                  <small>{slot.label}</small>
                </span>
                <button type="button" className="slot-main" onClick={() => onBook(day, slot)} disabled={!canManage}>
                  <span className="slot-name is-free">Free · book this time</span>
                </button>
                {canManage && (
                  <span className="slot-actions">
                    <button type="button" className="slot-icon" onClick={() => onMarkSlotUnavailable(day, slot)} aria-label={`Mark ${slot.label} unavailable`} title="Mark this slot unavailable">
                      <Icon name="close" />
                    </button>
                  </span>
                )}
              </li>
            );
          }
          if (slot.kind === "leave") {
            return (
              <li key={slot.label} className={`sched-slot slot-leave ${dim ? "is-dim" : ""}`}>
                <span className="slot-when">
                  <b>{clockOf(slot.start)}</b>
                  <small>{slot.label}</small>
                </span>
                <span className="slot-main is-static">
                  <span className="slot-name">Unavailable</span>
                  <span className="slot-time">{(slot.block && slot.block.reason) || "Leave"}</span>
                </span>
                {canManage && slot.block && (
                  <span className="slot-actions">
                    <button type="button" className="slot-icon" onClick={() => onFreeSlot(day, slot)} aria-label={`Make ${slot.label} available again`} title="Make available again">
                      <Icon name="plus" />
                    </button>
                  </span>
                )}
              </li>
            );
          }
          if (slot.kind === "passed") {
            return (
              <li key={slot.label} className={`sched-slot slot-off ${dim ? "is-dim" : ""}`}>
                <span className="slot-when">
                  <b>{clockOf(slot.start)}</b>
                  <small>{slot.label}</small>
                </span>
                <span className="slot-main is-static">
                  <span className="slot-name">Time has passed</span>
                </span>
              </li>
            );
          }
          return null; // positions outside working hours are not listed
        })}
      </ol>
      {!slots.some((slot) => slot.kind !== "off") ? <p className="prac-empty">{working ? "No slots left in working hours." : "Not working this day."}</p> : null}
    </article>
  );
}
