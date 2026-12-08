"use client";

import { useEffect, useMemo, useState } from "react";
import Icon from "./Icon";
import CalendarDayView from "./psychologist-dashboard/CalendarDayView";
import CalendarWeekView from "./psychologist-dashboard/CalendarWeekView";
import dashStyles from "./psychologist-dashboard/dashboard.module.css";
import { periodsFor } from "../lib/appointmentSlots";
import { addDays, followUpHoldItem, formatRangeTitle, getVisibleRange, startOfDay } from "../lib/calendar";
import { describeAppointmentError } from "../lib/appointmentsApi";
import { listFollowUpCalendarEntries } from "../lib/followUpsApi";
import { normalizeAppointment } from "../lib/psychologistAppointments";
import { listSessions } from "../lib/sessionsApi";

/* Staff calendar, Day and Week views: the same time grid as the psychologist calendar (CalendarDayView /
   CalendarWeekView), fed with the staff page's appointments. Booked follow-ups are marked as follow-up sessions
   (session_type 'Follow-up', or a booking made from a recommendation); assigned follow-ups that are not booked yet
   (Tentative, Pending Confirmation, confirmed without an appointment) appear as dashed entries. A follow-up is never
   shown twice: one with an appointment is shown as that appointment only.
   view: "day" | "week". psychologistId: "all" or one psychologist (working-hour shading is shown for one).
   onOpenAppointment(row) opens a booked appointment; onOpenFollowUp(followUpId) opens an assigned follow-up. */
export default function StaffCalendarGrid({
  view,
  anchor,
  now,
  onAnchorChange,
  appointments,
  availability,
  psychologistId = "all",
  psychologistNames = {},
  selected,
  onSelectDate,
  onOpenAppointment,
  onOpenFollowUp,
}) {
  const range = useMemo(() => getVisibleRange(view, anchor), [view, anchor]);
  const key = `${+range.start}|${+range.end}|${psychologistId}`;
  const [extra, setExtra] = useState({ key: "", types: {}, holds: [], error: "" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const scope = psychologistId === "all" ? null : psychologistId;
    Promise.allSettled([
      listSessions({ psychologistId: scope, from: range.start, to: range.end }),
      listFollowUpCalendarEntries({ psychologistId: scope, from: range.start, to: range.end }),
    ]).then(([sessionsResult, holdsResult]) => {
      if (cancelled) return;
      const sessions = sessionsResult.status === "fulfilled" ? sessionsResult.value : [];
      const holds = holdsResult.status === "fulfilled" ? holdsResult.value : [];
      const errors = [];
      if (sessionsResult.status === "rejected") {
        console.error("Could not load staff calendar session types:", sessionsResult.reason);
        errors.push(describeAppointmentError(sessionsResult.reason, "Session types could not be loaded."));
      }
      if (holdsResult.status === "rejected") {
        console.error("Could not load staff calendar follow-ups:", holdsResult.reason);
        errors.push(describeAppointmentError(holdsResult.reason, "Assigned follow-ups could not be loaded."));
      }
      setExtra({
        key,
        types: Object.fromEntries(sessions.map((row) => [row.appointment_id, row.session_type])),
        holds,
        error: errors.join(" "),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [key, psychologistId, range, reload]);

  const items = useMemo(() => {
    const booked = appointments
      .filter((row) => psychologistId === "all" || String(row.psychologist_id) === String(psychologistId))
      .map((row) => {
        const item = normalizeAppointment(row);
        if (item && extra.types[row.id] === "Follow-up") item.type = "follow_up";
        return item;
      })
      .filter(Boolean);
    // Not booked yet: at the held time, or all day ("Follow-up - time to be set"); with the psychologist's name.
    const held = extra.holds.map((entry) => followUpHoldItem(entry, psychologistNames[entry.psychologistId] || ""));
    return extra.key === key ? [...booked, ...held] : booked;
  }, [appointments, psychologistId, psychologistNames, extra, key]);

  const periods = psychologistId === "all" ? [] : periodsFor(availability, psychologistId);
  const common = {
    anchor,
    appointments: items,
    periods,
    selected: selected || startOfDay(anchor),
    now,
    onSelectDate,
    onSelectAppointment: (item) => (item.type === "follow_up_hold" ? onOpenFollowUp(item.followUpId) : onOpenAppointment(item.raw)),
  };
  const step = view === "week" ? 7 : 1;

  return (
    <div className={dashStyles.scope}>
      <div className="cal-head">
        <button type="button" className="cal-nav" aria-label={`Previous ${view}`} onClick={() => onAnchorChange(addDays(anchor, -step))}>
          <Icon name="chevronLeft" />
        </button>
        <strong className="cal-title">{formatRangeTitle(view, anchor)}</strong>
        <button type="button" className="cal-nav next" aria-label={`Next ${view}`} onClick={() => onAnchorChange(addDays(anchor, step))}>
          <Icon name="chevronRight" />
        </button>
      </div>
      {extra.key === key && extra.error && (
        <p className="field-error" role="alert">
          {extra.error}{" "}
          <button type="button" className="btn btn-sm" onClick={() => setReload((value) => value + 1)}>
            Try again
          </button>
        </p>
      )}
      {view === "week" ? <CalendarWeekView {...common} /> : <CalendarDayView {...common} />}
      <p className="cal-legend">
        Follow-up sessions are shaded; dashed entries are follow-ups assigned but not booked yet, at their held time or
        in the all-day row when the time is still to be set.
        {psychologistId === "all" ? " Choose one psychologist to see their working hours." : " Shaded bands are working hours."}
      </p>
    </div>
  );
}
