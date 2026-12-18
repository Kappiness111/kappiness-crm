/* The manual WhatsApp reminder step (reminder 1). Nothing is sent from the CRM, and the CRM cannot see whether a
   WhatsApp message was sent or delivered: wa.me only opens a chat with the text filled in. So opening WhatsApp
   records nothing. Staff send the message in WhatsApp, come back, and tap "Mark as sent" (record_reminder_delivery
   'Sent'), or "Not sent" to go back without recording anything.

   Per-reminder state, kept in the browser only: { [reminderId]: "opened" | "saving" }; a reminder not in the map
   is idle. Pure functions, no imports, so they can be unit-tested. */

// action: { type: "open" | "cancel" | "confirm" | "saved" | "failed", id }
export function whatsappSendFlow(state, action) {
  const current = state[action.id];
  const without = () => {
    const next = { ...state };
    delete next[action.id];
    return next;
  };
  switch (action.type) {
    case "open": // WhatsApp opened (again): ask whether it was sent. Ignored while saving.
      return current === "saving" ? state : { ...state, [action.id]: "opened" };
    case "cancel": // "Not sent": back to the start, nothing recorded. Ignored while saving.
      return current === "opened" ? without() : state;
    case "confirm": // "Mark as sent": only after WhatsApp was opened, and only once.
      return current === "opened" ? { ...state, [action.id]: "saving" } : state;
    case "saved":
      return current === "saving" ? without() : state;
    case "failed": // the database refused or the request failed: ask again
      return current === "saving" ? { ...state, [action.id]: "opened" } : state;
    default:
      return state;
  }
}

export const isWhatsAppOpened = (state, id) => state[id] === "opened";
export const isWhatsAppSaving = (state, id) => state[id] === "saving";

// "Send all": { ids, index } -> the next reminder, or null after the last one.
export function nextBulkStep(bulk) {
  return bulk && bulk.index + 1 < bulk.ids.length ? { ...bulk, index: bulk.index + 1 } : null;
}

/* Test message for the internal WhatsApp test group: dummy name, date and time only. Never linked to a client or an
   appointment, never saved. values: { name, date: "YYYY-MM-DD", time: "HH:MM" } (clinic time, Asia/Kolkata).
   Returns { startsAt, error }. */
export function testReminderStart({ name, date, time } = {}) {
  const invalid = { startsAt: null, error: "Enter a real date and time." };
  if (!String(name || "").trim()) return { startsAt: null, error: "Enter a dummy client name." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !/^\d{2}:\d{2}$/.test(time || "")) return invalid;
  const startsAt = new Date(`${date}T${time}:00+05:30`);
  if (Number.isNaN(startsAt.getTime())) return invalid;
  // Refuse dates that roll over (30 Feb becomes 2 Mar, 24:00 the next day): the clinic date and time must come back
  // unchanged. Compared part by part, because the formatted text differs between browsers.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(startsAt)
      .map((part) => [part.type, part.value])
  );
  const clinic = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  return clinic === `${date}T${time}` ? { startsAt, error: "" } : invalid;
}
