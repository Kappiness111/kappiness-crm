"use client";

import { useEffect, useRef } from "react";
import AppointmentCard from "./AppointmentCard";
import {
  HOUR_HEIGHT,
  appointmentsOnDay,
  availabilityBands,
  formatHourLabel,
  gridHours,
  isSameDay,
  layoutDay,
} from "../../lib/calendar";
import styles from "./dashboard.module.css";

/* Shared time grid for the week view (7 columns) and the day view (1 column).
   Time labels on the left, one column per day, cards positioned by start and end time.
   Items with allDay (follow-ups with a date but no time yet) sit in an all-day row under the day headings.
   fullDay (optional, default false): a 24-hour axis (00:00 to 24:00), scrolled to the working hours of the shown
   days (else the first event, else 08:00) when the days change. Without it the axis fits the working hours and
   events, as before (the staff calendar does not pass it). */
export default function CalendarTimeGrid({ days, appointments, periods, selected, now, onSelectDate, onSelectAppointment, fullDay = false }) {
  const fitted = gridHours(appointments, periods);
  const { first, hours } = fullDay ? { first: 0, hours: Array.from({ length: 24 }, (_, index) => index) } : fitted;
  const scrollRef = useRef(null);
  const daysKey = days.map((day) => +day).join(",");
  const scrollHour = fullDay ? firstWorkingHour(days, periods, appointments) : null;
  useEffect(() => {
    if (!fullDay || !scrollRef.current) return;
    scrollRef.current.scrollTop = Math.max(0, scrollHour * HOUR_HEIGHT - 8);
    // Scroll once per set of days (not on every data refresh, so a user's own scrolling is kept).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullDay, daysKey]);
  const columns = `46px repeat(${days.length}, minmax(0, 1fr))`;
  const bodyHeight = hours.length * HOUR_HEIGHT;
  const minWidth = days.length > 1 ? 720 : 0;
  const timed = appointments.filter((item) => !item.allDay);
  const allDay = appointments.filter((item) => item.allDay);

  return (
    <div ref={scrollRef} className={styles.gridScroll} style={{ "--hour-h": `${HOUR_HEIGHT}px` }}>
      <div style={{ minWidth }}>
        <div className={styles.gridHead} style={{ gridTemplateColumns: columns }}>
          <div className={styles.gutter} />
          {days.map((day) => {
            const isToday = isSameDay(day, now);
            const isSelected = isSameDay(day, selected);
            return (
              <button
                key={day.toISOString()}
                className={`${styles.dayHead} ${isToday ? styles.dayToday : ""} ${isSelected ? styles.daySelected : ""}`}
                onClick={() => onSelectDate(day)}
                aria-label={day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
                aria-pressed={isSelected}
              >
                <span className={styles.dayName}>{day.toLocaleDateString("en-GB", { weekday: "short" })}</span>
                <span className={styles.dayNum}>{day.getDate()}</span>
              </button>
            );
          })}
        </div>

        {allDay.length > 0 && (
          <div className={styles.allDayRow} style={{ gridTemplateColumns: columns }}>
            <div className={styles.allDayLabel}>All day</div>
            {days.map((day) => (
              <div key={day.toISOString()} className={styles.allDayCell}>
                {appointmentsOnDay(allDay, day).map((item) => (
                  <AppointmentCard key={item.id} appointment={item} onSelect={onSelectAppointment} />
                ))}
              </div>
            ))}
          </div>
        )}

        <div className={styles.gridBody} style={{ gridTemplateColumns: columns, height: bodyHeight }}>
          <div className={styles.timeCol}>
            {hours.map((hour, index) => (
              <span key={hour} className={styles.timeLabel} style={{ top: index === 0 ? 8 : index * HOUR_HEIGHT }}>
                {formatHourLabel(hour)}
              </span>
            ))}
          </div>

          {days.map((day) => {
            const isToday = isSameDay(day, now);
            const placed = layoutDay(appointmentsOnDay(timed, day), first);
            const bands = availabilityBands(periods, day, first);
            const nowMinutes = now.getHours() * 60 + now.getMinutes();
            const nowTop = ((nowMinutes - first * 60) / 60) * HOUR_HEIGHT;

            return (
              <div key={day.toISOString()} className={`${styles.dayCol} ${isToday ? styles.colToday : ""}`}>
                {bands.map((band) => (
                  <div key={band.id} className={styles.band} style={{ top: band.top, height: band.height }} aria-hidden="true" />
                ))}
                {placed.map((entry) => (
                  <AppointmentCard
                    key={entry.appointment.id}
                    appointment={entry.appointment}
                    position={entry}
                    onSelect={onSelectAppointment}
                  />
                ))}
                {isToday && nowTop >= 0 && nowTop <= bodyHeight ? <div className={styles.nowLine} style={{ top: nowTop }} /> : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// Earliest working hour on the shown days (weekly availability), else the earliest timed event, else 08:00.
function firstWorkingHour(days, periods, appointments) {
  const weekdays = new Set(days.map((day) => ((day.getDay() + 6) % 7) + 1));
  const starts = periods
    .filter((period) => period.is_active && weekdays.has(Number(period.day_of_week)))
    .map((period) => Number(String(period.start_time).split(":")[0]))
    .filter((hour) => !Number.isNaN(hour));
  if (starts.length) return Math.min(...starts);
  const shown = appointments.filter((item) => !item.allDay && days.some((day) => isSameDay(item.start, day)));
  if (shown.length) return Math.min(...shown.map((item) => item.start.getHours()));
  return 8;
}
