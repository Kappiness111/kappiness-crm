/* Notifications for a psychologist, built from records they can already read (row-level security limits every
   query to their own appointments). Nothing about changes they made themselves.
     arrived-<checklist id>     a client of theirs arrived today (staff tapped "Arrived")
     mybooking-<appointment id> a new appointment was booked with them in the last 7 days
     mystatus-<history id>      one of their appointments was confirmed by the client, cancelled or rescheduled
   Same shape as app/lib/notifications.js: items with sourceStatus and failedSources. */

import { createClient } from "../../utils/supabase/client";
import { describeSourceError } from "./notifications";

const DAY = 24 * 3600000;

export const PSYCHOLOGIST_CATEGORIES = {
  arrived: { label: "Client arrived", tone: "success" },
  mybooking: { label: "New booking", tone: "success" },
  mystatus: { label: "Appointment change", tone: "info" },
};

const when = (value) =>
  new Date(value).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
const clock = (value) => new Date(value).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });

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

const STATUS_TEXT = {
  Confirmed: { title: "Client confirmed", verb: "confirmed by the client", tone: "success", icon: "calendarCheck" },
  Cancelled: { title: "Appointment cancelled", verb: "cancelled", tone: "warning", icon: "calendar" },
  Rescheduled: { title: "Appointment rescheduled", verb: "moved to a new time", tone: "info", icon: "calendar" },
};

// me: { id } of the signed-in psychologist account.
export async function loadPsychologistNotifications(now = new Date(), me = {}) {
  const supabase = createClient();
  const failures = [];
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const notMine = (userId) => !(me.id && userId && userId === me.id);

  const [arrivals, bookings, changes] = await Promise.all([
    rows(
      "client arrivals",
      supabase
        .from("session_checklists")
        .select("id, appointment_id, client_arrived, client_arrived_at, updated_by, appointment:appointments(starts_at, client:clients(full_name))")
        .eq("client_arrived", true)
        .gte("client_arrived_at", today)
        .order("client_arrived_at", { ascending: false })
        .limit(30),
      failures
    ),
    rows(
      "new bookings",
      supabase
        .from("appointments")
        .select("id, starts_at, status, created_at, created_by, rescheduled_from_id, client:clients(full_name)")
        .gte("created_at", since)
        .is("rescheduled_from_id", null)
        .order("created_at", { ascending: false })
        .limit(30),
      failures
    ),
    rows(
      "appointment changes",
      supabase
        .from("appointment_status_history")
        .select("id, new_status, changed_at, changed_by, appointment:appointments(starts_at, client:clients(full_name))")
        .in("new_status", Object.keys(STATUS_TEXT))
        .not("previous_status", "is", null)
        .gte("changed_at", since)
        .order("changed_at", { ascending: false })
        .limit(30),
      failures
    ),
  ]);

  const items = [];
  const nameOf = (row) => (row && row.client && row.client.full_name) || "A client";

  arrivals.forEach((row) => {
    const appt = row.appointment;
    items.push({
      id: `arrived-${row.id}`,
      category: "arrived",
      title: `${nameOf(appt)} has arrived`,
      message: appt ? `For the ${clock(appt.starts_at)} session.` : "",
      at: row.client_arrived_at,
      href: "/psychologist",
      action: "Open dashboard",
      sources: ["client arrivals"],
      display: {
        title: "Client arrived",
        description: [{ text: nameOf(appt), strong: true }, { text: appt ? ` is here for the ${clock(appt.starts_at)} session.` : " is here." }],
        icon: "userCheck",
        tone: "success",
      },
    });
  });

  bookings
    .filter((row) => notMine(row.created_by))
    .forEach((row) => {
      items.push({
        id: `mybooking-${row.id}`,
        category: "mybooking",
        title: "New appointment booked",
        message: `${nameOf(row)} on ${when(row.starts_at)}.`,
        at: row.created_at,
        href: "/psychologist?section=calendar",
        action: "Open calendar",
        sources: ["new bookings"],
        display: {
          title: "New appointment booked",
          description: [{ text: nameOf(row), strong: true }, { text: ` on ${when(row.starts_at)}.` }],
          icon: "calendarCheck",
          tone: "success",
        },
      });
    });

  changes
    .filter((row) => notMine(row.changed_by))
    .forEach((row) => {
      const text = STATUS_TEXT[row.new_status];
      const appt = row.appointment;
      if (!text || !appt) return;
      items.push({
        id: `mystatus-${row.id}`,
        category: "mystatus",
        title: text.title,
        message: `${nameOf(appt)}, ${when(appt.starts_at)}: ${text.verb}.`,
        at: row.changed_at,
        href: "/psychologist?section=calendar",
        action: "Open calendar",
        sources: ["appointment changes"],
        display: {
          title: text.title,
          description: [{ text: nameOf(appt), strong: true }, { text: `, ${when(appt.starts_at)}: ${text.verb}.` }],
          icon: text.icon,
          tone: text.tone,
        },
      });
    });

  items.sort((a, b) => new Date(b.at) - new Date(a.at));
  items.failedSources = failures;
  items.sourceStatus = Object.fromEntries(
    ["client arrivals", "new bookings", "appointment changes"].map((source) => [source, !failures.some((failure) => failure.source === source)])
  );
  return items;
}
