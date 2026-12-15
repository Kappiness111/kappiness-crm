/* Staff notifications, built from real records each time the panel loads. There is no notifications table
   (backend dependency): nothing here is "delivered" anywhere. Read/unread is remembered in this browser only.

   Sources (all through RLS, staff access):
     appointments                  starting in the next 24 hours
     appointment_status_history    changes in the last 2 days (confirmed, cancelled, rescheduled, completed, missed)
     appointment_reminders         client asked to reschedule; reminders due to be sent
     follow_up_recommendations     recommended date passed and not booked yet
     leads                         call-back follow-ups due today or overdue
     activity_log                  in the last 7 days, changes made by a psychologist to their weekly availability
                                   (trigger in 202612040002) or to their profile details (trigger in 202612040005;
                                   section names only, never values). Empty until those migrations are applied. */

import { describeAvailabilityChange } from "./availabilityChangeText";
import { createClient } from "../../utils/supabase/client";
import { isReminderDue } from "./reminderDue";

export const NOTIFICATION_CATEGORIES = {
  reschedule: { label: "Reschedule request", tone: "warning" },
  reminder: { label: "Reminder due", tone: "warning" },
  appointment: { label: "Upcoming appointment", tone: "info" },
  followup: { label: "Follow-up", tone: "info" },
  lead: { label: "Lead call-back", tone: "info" },
  status: { label: "Status change", tone: "neutral" },
  availability: { label: "Availability change", tone: "info" },
  profile: { label: "Profile change", tone: "info" },
  newlead: { label: "New lead", tone: "info" },
};

const HOUR = 3600000;
const READ_KEY = "kappiness-notifications-read";

function fmt(value) {
  const d = new Date(value);
  return d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
}

// The useful parts of a Supabase / fetch error. Logging the error object itself shows "{}" in the browser console,
// because its properties are not enumerable.
export function describeSourceError(error, status) {
  return {
    message: (error && error.message) || String(error || "Unknown error"),
    details: (error && error.details) || null,
    hint: (error && error.hint) || null,
    code: (error && error.code) || null,
    status: status ?? (error && error.status) ?? null,
  };
}

// Each source is optional: one failing (for example no access) never hides the others. Every failure is reported:
// in the console with the source name and the error's message, details, hint, code and HTTP status, and in
// `failures` (returned as items.failedSources so the notification box can say which part did not load).
async function safe(source, promise, failures) {
  try {
    const { data, error, status } = await promise;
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

// me: { id, name } of the signed-in account. Changes made by this account are left out: you never get a
// notification about something you did yourself.
export async function loadNotifications(now = new Date(), me = {}) {
  const supabase = createClient();
  const failures = []; // sources that could not be read (reported, never silently dropped)
  const soon = new Date(now.getTime() + 24 * HOUR).toISOString();
  const recent = new Date(now.getTime() - 48 * HOUR).toISOString();
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const [upcoming, changes, rescheduleAsks, dueReminders, lateFollowUps, leadCalls, availabilityChanges, newLeads] = await Promise.all([
    safe(
      "upcoming appointments",
      supabase
        .from("appointments")
        .select("id, client_id, starts_at, status, service_type, client:clients(full_name)")
        .in("status", ["Scheduled", "Confirmed"])
        .gte("starts_at", now.toISOString())
        .lt("starts_at", soon)
        .order("starts_at", { ascending: true })
        .limit(50),
      failures
    ),
    safe(
      "appointment status changes",
      supabase
        .from("appointment_status_history")
        .select("id, appointment_id, previous_status, new_status, changed_at, changed_by, changed_by_name, reason, appointment:appointments(client_id, starts_at, client:clients(full_name))")
        .gte("changed_at", recent)
        .not("previous_status", "is", null)
        .order("changed_at", { ascending: false })
        .limit(40),
      failures
    ),
    safe(
      "reschedule requests",
      supabase
        .from("appointment_reminders")
        .select("id, reminder_number, responded_at, response_note, appointment:appointments(id, status, starts_at, recommendation_id, client:clients(full_name))")
        .eq("client_response", "Wants to Reschedule")
        .gte("responded_at", new Date(now.getTime() - 14 * 24 * HOUR).toISOString())
        .order("responded_at", { ascending: false })
        .limit(40),
      failures
    ),
    safe(
      "due reminders",
      supabase
        .from("appointment_reminders")
        .select("id, reminder_number, due_at, appointment:appointments(id, status, starts_at, recommendation_id, client:clients(full_name))")
        .eq("delivery_status", "Pending")
        .lte("due_at", now.toISOString())
        .order("due_at", { ascending: true })
        .limit(40),
      failures
    ),
    safe(
      "follow-ups not booked",
      supabase
        .from("follow_up_recommendations")
        .select("id, client_id, recommended_date, client:clients(full_name)")
        .eq("status", "Open")
        .lt("recommended_date", todayKey)
        .order("recommended_date", { ascending: true })
        .limit(40),
      failures
    ),
    safe(
      "lead call-backs",
      supabase
        .from("leads")
        .select("id, full_name, next_follow_up_at, status")
        .not("next_follow_up_at", "is", null)
        .lt("next_follow_up_at", endOfToday)
        .not("status", "in", "(Confirmed,Lost)")
        .order("next_follow_up_at", { ascending: true })
        .limit(40),
      failures
    ),
    safe(
      "availability and profile changes",
      supabase
        .from("activity_log")
        .select("id, entity_type, entity_id, action, actor, actor_name, details, psychologist_id, created_at")
        .in("entity_type", ["psychologist_availability", "psychologist_profile"])
        .gte("created_at", new Date(now.getTime() - 7 * 24 * HOUR).toISOString())
        .order("created_at", { ascending: false })
        .limit(40),
      failures
    ),
    safe(
      "new leads",
      supabase
        .from("lead_activities")
        .select("id, lead_id, staff_member, occurred_at, lead:leads(full_name, lead_code, source)")
        .eq("activity_type", "Lead created")
        .gte("occurred_at", new Date(now.getTime() - 48 * HOUR).toISOString())
        .order("occurred_at", { ascending: false })
        .limit(40),
      failures
    ),
  ]);
  const mine = (userId) => Boolean(me.id && userId && userId === me.id);
  const myName = String(me.name || "").trim().toLowerCase();

  const items = [];
  const name = (row) => (row && row.client && row.client.full_name) || "A client";
  // Saved actor / profile names can be an account's email address; never show those.
  const shown = (value, fallback) => {
    const text = String(value || "").trim();
    return text && text !== "System" && !/\S+@\S+\.\S+/.test(text) ? text : fallback;
  };

  rescheduleAsks.forEach((row) => {
    const appt = row.appointment;
    if (!appt || !["Scheduled", "Confirmed"].includes(appt.status)) return; // already moved or closed
    items.push({
      id: `reschedule-${row.id}-${row.responded_at}`,
      category: "reschedule",
      title: `${name(appt)} wants to reschedule`,
      message: `Answered reminder ${row.reminder_number} about the follow-up on ${fmt(appt.starts_at)}.${row.response_note ? ` “${row.response_note}”` : ""}`,
      at: row.responded_at,
      href: "/follow-ups",
      action: "Choose a new time",
    });
  });
  dueReminders.forEach((row) => {
    const appt = row.appointment;
    // Only reminders that can still be sent: appointment active and not started yet.
    if (!appt || !isReminderDue(row, now, appt)) return;
    items.push({
      id: `reminder-${row.id}`,
      category: "reminder",
      title: `Reminder ${row.reminder_number} is due for ${name(appt)}`,
      message: `Follow-up on ${fmt(appt.starts_at)}. Send it, then record the delivery.`,
      at: row.due_at,
      href: "/follow-ups",
      action: "Open follow-up",
    });
  });
  upcoming.forEach((row) => {
    items.push({
      id: `upcoming-${row.id}-${row.starts_at}`,
      category: "appointment",
      title: `${name(row)} at ${new Date(row.starts_at).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true })}`,
      message: `${row.service_type || "Appointment"} on ${fmt(row.starts_at)} · ${row.status === "Confirmed" ? "Confirmed by client" : "Awaiting client confirmation"}`,
      at: row.starts_at,
      href: "/?view=Confirmed",
      action: "View appointments",
      upcoming: true,
    });
  });
  lateFollowUps.forEach((row) => {
    items.push({
      id: `followup-${row.id}`,
      category: "followup",
      title: `Follow-up for ${name(row)} is not booked`,
      message: `It was recommended for ${new Date(`${row.recommended_date}T00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}.`,
      at: `${row.recommended_date}T00:00:00`,
      href: "/follow-ups",
      action: "Book follow-up",
    });
  });
  leadCalls.forEach((row) => {
    const overdue = new Date(row.next_follow_up_at).getTime() < now.getTime();
    items.push({
      id: `lead-${row.id}-${row.next_follow_up_at}`,
      category: "lead",
      title: `${overdue ? "Overdue: call" : "Call"} ${row.full_name || "a lead"}`,
      message: `Follow-up call ${overdue ? "was due" : "is due"} ${fmt(row.next_follow_up_at)}.`,
      at: row.next_follow_up_at,
      href: "/?view=Follow Ups",
      action: "Open follow-up calls",
    });
  });
  newLeads.forEach((row) => {
    const by = String(row.staff_member || "").trim();
    if (myName && by.toLowerCase() === myName) return; // added by you
    const lead = row.lead || {};
    items.push({
      id: `newlead-${row.lead_id}`,
      category: "newlead",
      title: `New lead: ${lead.full_name || "a new enquiry"}`,
      message: `${lead.lead_code ? `${lead.lead_code}. ` : ""}${lead.source ? `From ${lead.source}. ` : ""}Added by ${shown(by, "a team member")}.`,
      at: row.occurred_at,
      href: "/?view=Leads",
      action: "Open leads",
    });
  });
  availabilityChanges.forEach((row) => {
    if (mine(row.actor)) return;
    const details = row.details || {};
    if (details.changed_by === "staff") return; // staff made it themselves: nothing to tell staff
    const who = shown(details.psychologist_name, shown(row.actor_name, "A psychologist"));
    if (row.entity_type === "psychologist_profile") {
      const sections = Array.isArray(details.sections) && details.sections.length ? details.sections.join(", ") : "profile details";
      items.push({
        id: `profile-${row.id}`,
        category: "profile",
        title: `${who} updated their profile`,
        message: `Changed: ${sections}. Please check that their details are still correct for bookings.`,
        at: row.created_at,
        href: row.psychologist_id ? `/psychologists/${row.psychologist_id}` : "/psychologists",
        action: "View psychologist",
      });
      return;
    }
    items.push({
      id: `availability-${row.id}`,
      category: "availability",
      title: describeAvailabilityChange(row.action, details, who),
      message: "Please check any bookings planned for these hours.",
      at: row.created_at,
      href: row.psychologist_id ? `/psychologists/${row.psychologist_id}` : "/follow-ups",
      action: "View psychologist",
    });
  });
  changes.forEach((row) => {
    if (mine(row.changed_by)) return;
    const appt = row.appointment;
    items.push({
      id: `status-${row.id}`,
      category: "status",
      title: `${name(appt)}: appointment ${String(row.new_status).toLowerCase()}`,
      message: `${appt ? `Appointment on ${fmt(appt.starts_at)}. ` : ""}${row.changed_by_name ? `By ${shown(row.changed_by_name, "a team member")}.` : ""}${row.reason ? ` ${row.reason}` : ""}`,
      at: row.changed_at,
      href: appt && appt.client_id ? `/clients/${appt.client_id}` : "/?view=Confirmed",
      action: "View client",
    });
  });

  // Needs-action first (reschedule, reminders, overdue), then upcoming in time order, then recent changes.
  const order = { reschedule: 0, reminder: 1, followup: 2, lead: 3, newlead: 3, appointment: 4, availability: 5, profile: 5, status: 6 };
  const sourceByCategory = {
    reschedule: "reschedule requests",
    reminder: "due reminders",
    appointment: "upcoming appointments",
    followup: "follow-ups not booked",
    lead: "lead call-backs",
    availability: "availability and profile changes",
    profile: "availability and profile changes",
    status: "appointment status changes",
    newlead: "new leads",
  };
  const sorted = items
    .map((item) => ({ ...item, sources: [sourceByCategory[item.category]] }))
    .sort((a, b) => order[a.category] - order[b.category] || (a.upcoming ? new Date(a.at) - new Date(b.at) : new Date(b.at) - new Date(a.at)));
  sorted.failedSources = failures; // [{ source, message, details, hint, code, status }]
  const sourceNames = Object.values(sourceByCategory).filter((source, index, sources) => sources.indexOf(source) === index);
  sorted.sourceStatus = Object.fromEntries(sourceNames.map((source) => [source, !failures.some((failure) => failure.source === source)]));
  return sorted;
}

export function readIds() {
  try {
    return new Set(JSON.parse(window.localStorage.getItem(READ_KEY) || "[]"));
  } catch {
    return new Set();
  }
}

export function saveReadIds(ids) {
  try {
    // Keep the list short: only the most recent 500 ids matter.
    window.localStorage.setItem(READ_KEY, JSON.stringify([...ids].slice(-500)));
  } catch {
    // Storage can be unavailable (private mode); read state then lasts for this visit only.
  }
}
