import { formatTimeOfDay } from "./calendar";
/* Plain sentences for a psychologist's weekly availability change, from the activity_log row written by
   psychologist_availability_log_change() (202612040002). details: { day_of_week, start_time, end_time, is_active,
   previous: { day_of_week, start_time, end_time, is_active } (edits only), psychologist_name, changed_by }.
   Days: day_of_week 1 = Monday ... 7 = Sunday. Times: 24-hour "HH:MM", ranges with a hyphen.
   Examples:
     Dr Annie changed Monday availability: 09:00-17:00 → 10:00-16:00
     Dr Annie added Tuesday 09:00-17:00
     Dr Annie removed Friday 09:00-17:00
     Dr Annie deactivated Monday 09:00-17:00 */

const DAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const hhmm = (value) => formatTimeOfDay(value) || "--:--";
const dayName = (value) => DAY_NAMES[Number(value)] || "A day";
const hours = (part) => `${hhmm(part.start_time)}-${hhmm(part.end_time)}`;

export function describeAvailabilityChange(action, details = {}, who = "A psychologist") {
  const now = details || {};
  const before = now.previous || null;
  switch (action) {
    case "Availability added":
      return `${who} added ${dayName(now.day_of_week)} ${hours(now)}`;
    case "Availability removed":
      return `${who} removed ${dayName(now.day_of_week)} ${hours(now)}`;
    case "Availability deactivated":
      return `${who} deactivated ${dayName(now.day_of_week)} ${hours(now)}`;
    case "Availability reactivated":
      return `${who} reactivated ${dayName(now.day_of_week)} ${hours(now)}`;
    case "Availability edited":
      if (before && Number(before.day_of_week) !== Number(now.day_of_week)) {
        return `${who} changed availability: ${dayName(before.day_of_week)} ${hours(before)} → ${dayName(now.day_of_week)} ${hours(now)}`;
      }
      return before
        ? `${who} changed ${dayName(now.day_of_week)} availability: ${hours(before)} → ${hours(now)}`
        : `${who} changed ${dayName(now.day_of_week)} availability: ${hours(now)}`;
    default:
      return `${who} changed their availability (${dayName(now.day_of_week)} ${hours(now)})`;
  }
}
