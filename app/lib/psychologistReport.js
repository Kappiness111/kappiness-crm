/* Psychologist report (Leads and reports on a psychologist's profile): the week and month periods and the session
   count for each day, all in clinic time (Asia/Kolkata, UTC+05:30 all year). Pure functions, so they can be tested.

   Daily session count  appointments with a status in COUNTED_STATUSES (Scheduled, Confirmed, Completed, Missed), on
                        the clinic day of starts_at; Cancelled and Rescheduled ones are never counted.
   Below target         a past day or today on which the psychologist was working (weekly hours that weekday, not a
                        full day of leave or blocked time: the schedule's own rule, practitionerDay) and had fewer than
                        MIN_SESSIONS_PER_DAY sessions, zero included. Future days and days off are never flagged. */

import { clinicMonthKey, clinicMonthRange, shiftMonth } from "./incentives.js";
import { clinicDayKey } from "./leadDateFilter.js";
import { practitionerDay } from "./scheduleCapacity.js";
import { COUNTED_STATUSES, MIN_SESSIONS_PER_DAY } from "./sessionTarget.js";

// 00:00 in the clinic on a clinic day ("YYYY-MM-DD").
export const clinicMidnight = (day) => new Date(`${day}T00:00:00+05:30`);

// The clinic day `count` days after `day`.
export function addClinicDays(day, count) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

// Every clinic day from `first` to `last`, both included.
export function clinicDaysBetween(first, last) {
  const days = [];
  for (let day = first; day <= last; day = addClinicDays(day, 1)) days.push(day);
  return days;
}

const asUtc = (day) => new Date(`${day}T00:00:00Z`);
const formatDay = (day, options) => asUtc(day).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });

// "Mon 14 Dec"
export const clinicDayLabel = (day) => formatDay(day, { weekday: "short", day: "numeric", month: "short" });

/* The report period for a view ("week", "month" or "all"), `offset` weeks or months from the one containing `now`:
   { start, end (exclusive instants, null for all time), firstDay, lastDay (clinic days), label }.
   Weeks start on Monday. */
export function reportPeriod(view, offset = 0, now = new Date()) {
  if (view === "week") {
    const today = clinicDayKey(now);
    const mondayOffset = (asUtc(today).getUTCDay() + 6) % 7;
    const firstDay = addClinicDays(today, offset * 7 - mondayOffset);
    const lastDay = addClinicDays(firstDay, 6);
    const short = { day: "numeric", month: "short" };
    return {
      start: clinicMidnight(firstDay),
      end: clinicMidnight(addClinicDays(firstDay, 7)),
      firstDay,
      lastDay,
      label: `${formatDay(firstDay, short)} – ${formatDay(lastDay, { ...short, year: "numeric" })}`,
    };
  }
  if (view === "month") {
    const month = shiftMonth(clinicMonthKey(now), offset);
    const range = clinicMonthRange(clinicMidnight(month));
    return { start: range.start, end: range.end, firstDay: month, lastDay: addClinicDays(clinicDayKey(range.end), -1), label: range.label };
  }
  return { start: null, end: null, firstDay: null, lastDay: null, label: "All time" };
}

// { "YYYY-MM-DD": number of counted sessions } by the clinic day each appointment starts on.
export function sessionsPerClinicDay(appointments = []) {
  const counts = {};
  appointments.forEach((item) => {
    if (!COUNTED_STATUSES.includes(item.status)) return;
    const day = clinicDayKey(new Date(item.starts_at));
    counts[day] = (counts[day] || 0) + 1;
  });
  return counts;
}

/* One row per clinic day from firstDay to lastDay: { day, count, future, working, onLeave, below }.
   schedule: { availability, blocks, slotMinutes, bufferMinutes } for this psychologist, or null when it could not be
   loaded (then working and onLeave are null and no day is flagged). For all time, firstDay defaults to the first day
   with a counted session and lastDay to today. */
export function reportDays({ psychologistId, appointments = [], schedule = null, firstDay = null, lastDay = null, now = new Date(), min = MIN_SESSIONS_PER_DAY }) {
  const counts = sessionsPerClinicDay(appointments);
  const today = clinicDayKey(now);
  const first = firstDay || Object.keys(counts).sort()[0] || today;
  const last = lastDay || today;
  return clinicDaysBetween(first, last).map((day) => {
    const count = counts[day] || 0;
    const future = day > today;
    let working = null;
    let onLeave = null;
    if (schedule) {
      // The schedule works in the browser's days; this is that calendar day (the same as the clinic day in IST).
      const [year, month, date] = day.split("-").map(Number);
      const result = practitionerDay({ id: psychologistId }, new Date(year, month - 1, date), {
        availability: schedule.availability || [],
        blocks: schedule.blocks || [],
        appointments: [],
        slotMinutes: schedule.slotMinutes,
        bufferMinutes: schedule.bufferMinutes,
        now,
      });
      working = result.working;
      onLeave = result.onLeave;
    }
    return { day, count, future, working, onLeave, below: !future && working === true && onLeave === false && count < min };
  });
}
