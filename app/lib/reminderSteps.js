/* The reminders every appointment gets (appointment_reminder_settings). For a session on the 15th:
     1  WhatsApp message, 2 days before (13th): tapping WhatsApp only opens the chat; staff tap "Mark as sent"
        after sending it (reminderSendFlow.js)
     2  Confirmation call, 1 day before (14th)
     3  Call 1 hour before the session (15th)
   Tapping Call only opens the phone dialler. Staff then record "No answer" (stays on the list to call again, tries
   are counted) or "Confirmed" / "Reschedule". A call counts as done only once the client's answer is recorded. */

export const REMINDER_STEP = {
  1: { label: "WhatsApp reminder", channel: "whatsapp" },
  2: { label: "Confirmation call", channel: "call" },
  3: { label: "Call 1 hour before", channel: "call" },
};

export const reminderLabel = (number) => (REMINDER_STEP[number] || REMINDER_STEP[1]).label;
export const isCallReminder = (number) => Number(number) >= 2;

// Done: the WhatsApp is sent, or the call has the client's answer.
export function isReminderDone(row) {
  if (row.delivery_status === "Cancelled") return true;
  if (isCallReminder(row.reminder_number)) return Boolean(row.client_response && row.client_response !== "No Response");
  return row.delivery_status === "Sent" || row.delivery_status === "Delivered";
}

// "No answer (2)" -> 2
export function noAnswerTries(row) {
  const match = /No answer \((\d+)\)/.exec(String(row.failure_reason || ""));
  return match ? Number(match[1]) : row.delivery_status === "Failed" ? 1 : 0;
}

// The session's date and time are given in clinic time (Asia/Kolkata), whatever the browser's time zone.
export function reminderMessage(name, startsAt) {
  const first = String(name || "").split(/\s+/)[0];
  const start = new Date(startsAt);
  const date = start.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" });
  const time = start.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  return `Hi ${first}, this is a reminder of your session at Kappiness on ${date} at ${time}. Let us know if you need to change it.`;
}

export const telLink = (phone) => `tel:${String(phone || "").replace(/[^\d+]/g, "")}`;
