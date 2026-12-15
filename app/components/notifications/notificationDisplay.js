"use client";

import { useEffect, useState } from "react";
import { createClient } from "../../../utils/supabase/client";
import { describeSourceError } from "../../lib/notifications";
import { nameResolvers } from "../../lib/notificationEvents";
import { formatTimeOfDay } from "../../lib/calendar";

/* How one notification is shown in the notification box and the toast: { title, description, icon, tone }.
   description: a string, or pieces [{ text, strong }] so names can be bold. Names never fall back to an email.
   tone: success | info | warning | danger (a small coloured mark; most items are info).
   - Items from app/lib/notificationEvents.js carry `display` already.
   - Availability / profile items (activity_log) are read again by id (one small query; staff may read activity_log)
     and turned into a title and a description with the real details.
   - Every other item keeps its own title and message, with an icon and tone for its category.
   Times are 24-hour with an en dash range; days come from day_of_week (1 = Monday ... 7 = Sunday). */

const DAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const hhmm = (value) => formatTimeOfDay(value) || "--:--";
const dayName = (value) => DAY_NAMES[Number(value)] || "a day";
const range = (part) => `${hhmm(part.start_time)}–${hhmm(part.end_time)}`;

// Filter group of each category in the notification box (lead call-backs only appear under "All").
const CATEGORY_GROUP = {
  reschedule: "appointments",
  reminder: "appointments",
  appointment: "appointments",
  status: "appointments",
  booking: "appointments",
  followup: "sessions",
  availability: "availability",
  timeoff: "availability",
  profile: "psychologist",
  psychologist: "psychologist",
};

export const groupOf = (item) => item.group || CATEGORY_GROUP[item.category] || null;

const CATEGORY_LOOK = {
  reschedule: { icon: "calendar", tone: "warning" },
  reminder: { icon: "bell", tone: "warning" },
  appointment: { icon: "calendar", tone: "info" },
  followup: { icon: "note", tone: "warning" },
  lead: { icon: "phone", tone: "info" },
  status: { icon: "calendar", tone: "info" },
  availability: { icon: "clock", tone: "info" },
  profile: { icon: "user", tone: "info" },
  booking: { icon: "calendarCheck", tone: "success" },
  timeoff: { icon: "calendar", tone: "info" },
  psychologist: { icon: "userCheck", tone: "success" },
  newlead: { icon: "plus", tone: "info" },
};

const AVAILABILITY = {
  "Availability added": { title: "Availability Added", verb: " added availability on ", tone: "success" },
  "Availability removed": { title: "Availability Removed", verb: " removed availability on ", tone: "warning" },
  "Availability deactivated": { title: "Availability Deactivated", verb: " deactivated availability on ", tone: "warning" },
  "Availability reactivated": { title: "Availability Reactivated", verb: " reactivated availability on ", tone: "success" },
};

const looksLikeEmail = (value) => /\S+@\S+\.\S+/.test(String(value || ""));

/* One activity_log row (availability or profile change) -> { title, description, icon, tone }, else null.
   names: nameResolvers(psychologists) from notificationEvents (psychologist names by id and by login). */
export function notificationParts(row, names = nameResolvers([])) {
  if (!row) return null;
  const details = row.details || {};
  const fromProfile = names.psychologistName(row.psychologist_id);
  const saved = String(details.psychologist_name || "").trim();
  const name = fromProfile !== "a psychologist" ? fromProfile : saved && !looksLikeEmail(saved) ? saved : "A psychologist";
  const who = { text: name, strong: true };
  const byStaff =
    details.changed_by === "staff" ? [{ text: " Changed by " }, { text: names.actorName(row.actor, row.actor_name), strong: true }, { text: "." }] : [];
  if (row.entity_type === "psychologist_profile") {
    const sections = Array.isArray(details.sections) && details.sections.length ? details.sections.join(", ") : "profile details";
    return {
      title: "Psychologist Profile Updated",
      description: [who, { text: `'s profile information has been updated (${sections}).` }],
      icon: "user",
      tone: "info",
    };
  }
  if (row.entity_type !== "psychologist_availability") return null;
  const simple = AVAILABILITY[row.action];
  if (simple) {
    return {
      title: simple.title,
      description: [who, { text: `${simple.verb}${dayName(details.day_of_week)}, ${range(details)}.` }, ...byStaff],
      icon: "clock",
      tone: simple.tone,
    };
  }
  const previous = details.previous || null;
  const change =
    previous && Number(previous.day_of_week) !== Number(details.day_of_week)
      ? ` moved availability: ${dayName(previous.day_of_week)}, ${range(previous)} → ${dayName(details.day_of_week)}, ${range(details)}.`
      : previous
        ? ` updated ${dayName(details.day_of_week)} availability: ${range(previous)} → ${range(details)}.`
        : ` updated availability to ${dayName(details.day_of_week)}, ${range(details)}.`;
  return { title: "Availability Updated", description: [who, { text: change }, ...byStaff], icon: "clock", tone: "info" };
}

// The display for any bell item. parts: { [itemId]: display } from useNotificationParts.
export function displayOf(item, parts = {}) {
  if (item.display) return item.display;
  if (parts[item.id]) return parts[item.id];
  const look = CATEGORY_LOOK[item.category] || { icon: "bell", tone: "info" };
  return { title: item.title, description: item.message || "", icon: look.icon, tone: look.tone };
}

/* "Just now", "5 minutes ago", "1 hour ago", "Yesterday", "12 Dec, 14:05"; future times (upcoming appointments)
   read "In 20 minutes" / "In 2 hours". now: a Date from the caller (never read here, so this is safe during render);
   without it the label is empty. */
export function timeAgo(at, now) {
  if (!now) return "";
  const when = new Date(at);
  const minutes = Math.round((now - when) / 60000);
  if (Number.isNaN(minutes)) return "";
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (minutes < 0) {
    const ahead = -minutes;
    if (ahead < 60) return `In ${plural(ahead, "minute")}`;
    if (ahead < 24 * 60) return `In ${plural(Math.round(ahead / 60), "hour")}`;
  } else {
    if (minutes < 1) return "Just now";
    if (minutes < 60) return `${plural(minutes, "minute")} ago`;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (when >= today) return `${plural(Math.floor(minutes / 60), "hour")} ago`;
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (when >= yesterday) return "Yesterday";
  }
  return when.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
}

// Bell item id -> activity_log id ("availability-<uuid>" / "profile-<uuid>"), else null.
const logIdOf = (id) => {
  const match = /^(?:availability|profile)-(.+)$/.exec(String(id || ""));
  return match ? match[1] : null;
};

/* { [bellItemId]: display } for the availability and profile items in `items`, loaded once per set of ids. If the
   read fails, the error is logged with its details and the items show their own title and message. */
export function useNotificationParts(items) {
  const wanted = items.map((item) => [item.id, logIdOf(item.id)]).filter(([, logId]) => logId);
  const key = wanted.map(([, logId]) => logId).sort().join(",");
  const [state, setState] = useState({ key: "", parts: {} });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    const supabase = createClient();
    Promise.all([
      supabase.from("activity_log").select("id, entity_type, action, actor, actor_name, details, psychologist_id, created_at").in("id", key.split(",")),
      supabase.from("psychologists").select("*").limit(500),
    ]).then(([logs, people]) => {
        if (cancelled) return;
        const { data, error, status } = logs;
        if (error) {
          const info = describeSourceError(error, status);
          console.error(`Notification details could not be read: ${info.message}`, info);
          setState({ key, parts: {} });
          return;
        }
        if (people.error) {
          const info = describeSourceError(people.error, people.status);
          console.error(`Psychologist names for notifications could not be read: ${info.message}`, info);
        }
        const names = nameResolvers(people.data || []);
        const byLogId = Object.fromEntries((data || []).map((row) => [row.id, notificationParts(row, names)]));
        const parts = {};
        wanted.forEach(([itemId, logId]) => {
          if (byLogId[logId]) parts[itemId] = byLogId[logId];
        });
        setState({ key, parts });
      });
    return () => {
      cancelled = true;
    };
    // `wanted` is derived from key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return state.key === key ? state.parts : {};
}
