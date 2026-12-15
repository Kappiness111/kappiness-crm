/* Psychologist-related events for the staff notification box, built from records the CRM already stores (no
   notification table, nothing written). Merged into the bell's list by NotificationCenter, by id:
     booked-<appointment id>        new appointment booked in the last 7 days (not the replacement of a reschedule)
     status-<history id>            appointment status change in the last 7 days (appointment_status_history); the
                                    same ids as app/lib/notifications.js, with clearer titles and the psychologist
     availability-<activity id>     weekly availability changes made by STAFF (activity_log, 202612040002); the ones
                                    made by psychologists are already in the list
     timeoff-<exception id>         time off / blocked dates added in the last 7 days (the reason is never shown)
     newpsychologist-<id>           psychologist profile created in the last 7 days
   Every item carries `display`: { title, description, icon, tone } where description is a list of pieces
   [{ text, strong }] so names can be shown in bold, and `group` for the box filters.
   Names: the psychologist's name from their profile. Who made a change: the psychologist whose login it was, else
   the saved name of the account unless that is an email address, else "A team member". Emails are never shown.
   Only successful, saved changes exist in these tables, so a failed operation never produces an item.
   Staff read all of these through the existing row-level security. */

import { createClient } from "../../utils/supabase/client";
import { describeSourceError } from "./notifications";
import { formatTimeOfDay } from "./calendar";

const DAY = 24 * 3600000;
export const TEAM_MEMBER = "A team member";

// Extra categories for the notification box (labels and tones), next to NOTIFICATION_CATEGORIES.
export const EVENT_CATEGORIES = {
  booking: { label: "Booking", tone: "success" },
  timeoff: { label: "Time off", tone: "info" },
  psychologist: { label: "Psychologist", tone: "info" },
  followuprecorded: { label: "Follow-up", tone: "info" },
};

const when = (value) =>
  new Date(value).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
const day = (value) => new Date(value).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
// Follow-up times use the 12-hour AM/PM form of the follow-up time picker: "04:00 PM".
const time12 = (value) => new Date(value).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true }).toUpperCase();

const looksLikeEmail = (value) => /\S+@\S+\.\S+/.test(String(value || ""));

/* Name helpers from the psychologists list: psychologistName(id) and actorName(userId, savedName).
   psychologists: rows of public.psychologists (name / full_name, auth_user_id). */
export function nameResolvers(psychologists = []) {
  const byId = {};
  const byLogin = {};
  psychologists.forEach((p) => {
    const name = String(p.name || p.full_name || "").trim();
    if (!name || looksLikeEmail(name)) return;
    byId[p.id] = name;
    if (p.auth_user_id) byLogin[p.auth_user_id] = name;
  });
  return {
    psychologistName: (id) => byId[id] || "a psychologist",
    isPsychologistLogin: (userId) => Boolean(userId && byLogin[userId]),
    actorName: (userId, savedName) => {
      if (userId && byLogin[userId]) return byLogin[userId];
      const saved = String(savedName || "").trim();
      if (saved && saved !== "System" && !looksLikeEmail(saved)) return saved;
      return TEAM_MEMBER;
    },
  };
}

// Plain text of description pieces (for the item's message and screen readers).
export const plainText = (pieces) => (Array.isArray(pieces) ? pieces.map((piece) => piece.text).join("") : String(pieces || ""));

// One source; a failure is reported (console with message / details / hint / code / status, and `failures`) and
// only that source is left out, so the rest of the box keeps working.
async function rows(source, query, failures) {
  try {
    const { data, error, status } = await query;
    if (error) {
      const info = describeSourceError(error, status);
      console.error(`Notification source "${source}" failed: ${info.message}`, info);
      failures.push({ source, ...info });
      return [];
    }
    return data || [];
  } catch (error) {
    const info = describeSourceError(error);
    console.error(`Notification source "${source}" failed: ${info.message}`, info);
    failures.push({ source, ...info });
    return [];
  }
}

const STATUS_EVENTS = {
  Confirmed: { title: "Appointment Confirmed", verb: " has been confirmed", icon: "calendarCheck", tone: "success", group: "appointments" },
  Cancelled: { title: "Appointment Cancelled", verb: " has been cancelled", icon: "calendar", tone: "warning", group: "appointments" },
  Rescheduled: { title: "Appointment Rescheduled", verb: " has been rescheduled", icon: "calendar", tone: "info", group: "appointments" },
  Completed: { title: "Session Completed", verb: " was completed", icon: "checkCircle", tone: "success", group: "sessions" },
  Missed: { title: "Session Not Attended", verb: " was marked as did not attend", icon: "alert", tone: "warning", group: "sessions" },
  Scheduled: { title: "Appointment Updated", verb: " is scheduled again", icon: "calendar", tone: "info", group: "appointments" },
};

const DAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const hhmm = (value) => formatTimeOfDay(value) || "--:--";

// me: { id } of the signed-in account; changes it made are left out (no notifications about your own actions).
export async function loadNotificationEvents(now = new Date(), me = {}) {
  const supabase = createClient();
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const failures = [];

  const [psychologists, booked, history, staffAvailability, timeOff, recordedFollowUps] = await Promise.all([
    rows(
      "psychologists",
      supabase.from("psychologists").select("*").limit(500),
      failures
    ),
    rows(
      "new bookings",
      supabase
        .from("appointments")
        .select("id, psychologist_id, starts_at, created_at, created_by, created_by_name, rescheduled_from_id")
        .gte("created_at", since)
        .is("rescheduled_from_id", null)
        .order("created_at", { ascending: false })
        .limit(40),
      failures
    ),
    rows(
      "appointment status changes (7 days)",
      supabase
        .from("appointment_status_history")
        .select("id, appointment_id, previous_status, new_status, changed_at, changed_by, changed_by_name, appointment:appointments(psychologist_id, starts_at, client_id)")
        .gte("changed_at", since)
        .not("previous_status", "is", null)
        .order("changed_at", { ascending: false })
        .limit(40),
      failures
    ),
    rows(
      "availability changes by staff",
      supabase
        .from("activity_log")
        .select("id, action, actor, actor_name, details, psychologist_id, created_at")
        .eq("entity_type", "psychologist_availability")
        .eq("details->>changed_by", "staff")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
      failures
    ),
    rows(
      "time off",
      supabase
        .from("psychologist_availability_exceptions")
        .select("id, psychologist_id, starts_at, ends_at, created_at, created_by, created_by_name")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
      failures
    ),
    rows(
      "recorded follow-ups",
      supabase
        .from("follow_ups_with_status")
        .select("id, follow_up_type, status, client_name, psychologist_id, due_on, due_date, proposed_starts_at, created_by, created_at, updated_at")
        .eq("follow_up_type", "Type A")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
      failures
    ),
  ]);

  const { psychologistName, actorName, isPsychologistLogin } = nameResolvers(psychologists);
  const notMine = (userId) => !(me.id && userId && userId === me.id);
  const items = [];
  const push = (item) => items.push({ ...item, message: plainText(item.display.description) });

  booked.filter((row) => notMine(row.created_by)).forEach((row) => {
    push({
      id: `booked-${row.id}`,
      category: "booking",
      group: "appointments",
      title: "New Appointment Booked",
      at: row.created_at,
      href: "/?view=Confirmed",
      action: "View appointments",
      display: {
        title: "New Appointment Booked",
        description: [
          { text: "A new appointment has been booked with " },
          { text: psychologistName(row.psychologist_id), strong: true },
          { text: ` for ${when(row.starts_at)}, by ` },
          { text: actorName(row.created_by, row.created_by_name), strong: true },
          { text: "." },
        ],
        icon: "calendarCheck",
        tone: "success",
      },
    });
  });

  history.filter((row) => notMine(row.changed_by)).forEach((row) => {
    const appt = row.appointment;
    const event = STATUS_EVENTS[row.new_status];
    if (!appt || !event) return;
    push({
      id: `status-${row.id}`, // same id as the existing status item, so read state carries over
      category: "status",
      group: event.group,
      title: event.title,
      at: row.changed_at,
      href: appt.client_id ? `/clients/${appt.client_id}` : "/?view=Confirmed",
      action: "View client",
      display: {
        title: event.title,
        description: [
          { text: event.group === "sessions" ? "A session with " : "An appointment with " },
          { text: psychologistName(appt.psychologist_id), strong: true },
          { text: ` on ${when(appt.starts_at)}${event.verb}, by ` },
          { text: actorName(row.changed_by, row.changed_by_name), strong: true },
          { text: "." },
        ],
        icon: event.icon,
        tone: event.tone,
      },
    });
  });

  staffAvailability.filter((row) => notMine(row.actor)).forEach((row) => {
    // Display parts for these come from notificationDisplay (same as the psychologist-made ones).
    const details = row.details || {};
    items.push({
      id: `availability-${row.id}`,
      category: "availability",
      group: "availability",
      title: `${row.action || "Availability changed"}: ${psychologistName(row.psychologist_id)}`,
      message: `${DAY_NAMES[details.day_of_week] || "A day"} ${hhmm(details.start_time)}–${hhmm(details.end_time)}.`,
      at: row.created_at,
      href: row.psychologist_id ? `/psychologists/${row.psychologist_id}` : "/follow-ups",
      action: "View psychologist",
    });
  });

  timeOff.filter((row) => notMine(row.created_by)).forEach((row) => {
    const sameDay = new Date(row.starts_at).toDateString() === new Date(row.ends_at).toDateString();
    const span = sameDay ? `${day(row.starts_at)}, ${when(row.starts_at).slice(-5)}–${when(row.ends_at).slice(-5)}` : `${day(row.starts_at)} – ${day(row.ends_at)}`;
    push({
      id: `timeoff-${row.id}`,
      category: "timeoff",
      group: "availability",
      title: "Time Off Added",
      at: row.created_at,
      href: "/follow-ups",
      action: "View Follow-ups",
      display: {
        title: "Time Off Added",
        description: [
          { text: psychologistName(row.psychologist_id), strong: true },
          { text: ` is unavailable ${span}, added by ` },
          { text: actorName(row.created_by, row.created_by_name), strong: true },
          { text: "." },
        ],
        icon: "calendar",
        tone: "info",
      },
    });
  });

  psychologists
    .filter((p) => p.created_at && p.created_at >= since)
    .forEach((p) => {
      push({
        id: `newpsychologist-${p.id}`,
        category: "psychologist",
        group: "psychologist",
        title: "New Psychologist Profile",
        at: p.created_at,
        href: `/psychologists/${p.id}`,
        action: "View psychologist",
        display: {
          title: "New Psychologist Profile",
          description: [{ text: psychologistName(p.id), strong: true }, { text: " has been added to the CRM." }],
          icon: "userCheck",
          tone: "success",
        },
      });
    });

  /* Follow-ups a psychologist recorded for a client (after-session decision), with the date and, when a time was
     chosen, the held time. Only follow-ups created by a psychologist's own login; a saved row only exists after a
     successful save. The id includes the date and time, so a later change of date or time shows once as a new
     unread notification (the old one disappears from the list) and an unchanged follow-up is never repeated. */
  recordedFollowUps
    .filter((row) => row.status !== "No Follow-up Required" && isPsychologistLogin(row.created_by) && notMine(row.created_by))
    .forEach((row) => {
      const date = row.proposed_starts_at || (row.due_on ? `${String(row.due_on).slice(0, 10)}T00:00` : null);
      if (!date) return;
      const changed = row.updated_at && row.created_at && new Date(row.updated_at) - new Date(row.created_at) > 60000;
      const title = changed ? "Follow-up Updated" : "Follow-up Recorded";
      push({
        id: `followuprecorded-${row.id}-${row.proposed_starts_at || row.due_on}`,
        category: "followuprecorded",
        group: "sessions",
        title,
        at: changed ? row.updated_at : row.created_at,
        href: "/follow-ups",
        action: "Open in Follow-ups",
        display: {
          title,
          description: [
            { text: psychologistName(row.psychologist_id), strong: true },
            { text: ` ${changed ? "updated" : "recorded"} a follow-up for ` },
            { text: row.client_name || "a client", strong: true },
            {
              text: row.proposed_starts_at
                ? ` on ${day(row.proposed_starts_at)} at ${time12(row.proposed_starts_at)}.`
                : ` on ${day(date)} (time to be set by the clinic team).`,
            },
          ],
          icon: "calendarCheck",
          tone: "info",
        },
      });
    });

  const sourceByCategory = {
    followuprecorded: "recorded follow-ups",
    booking: "new bookings",
    status: "appointment status changes (7 days)",
    availability: "availability changes by staff",
    timeoff: "time off",
    psychologist: "psychologists",
  };
  const sourcedItems = items.map((item) => ({ ...item, sources: [sourceByCategory[item.category]] }));
  sourcedItems.failedSources = failures; // [{ source, message, details, hint, code, status }]
  const sources = Object.values(sourceByCategory);
  sourcedItems.sourceStatus = Object.fromEntries(sources.map((source) => [source, !failures.some((failure) => failure.source === source)]));
  return sourcedItems;
}
