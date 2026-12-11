/* The two reminders every appointment gets (appointment_reminder_settings):
     1  WhatsApp message, 2 days before (session on 13 Dec -> message on 11 Dec)
     2  Confirmation call, 1 day before (12 Dec)
   Sending the WhatsApp or placing the call records the reminder as Sent; after the call staff note the answer. */

export const REMINDER_STEP = {
  1: { label: "WhatsApp reminder", channel: "whatsapp" },
  2: { label: "Confirmation call", channel: "call" },
};

export const reminderLabel = (number) => (REMINDER_STEP[number] || REMINDER_STEP[1]).label;
export const isCallReminder = (number) => Number(number) === 2;

export function reminderMessage(name, startsAt) {
  const first = String(name || "").split(/\s+/)[0];
  const start = new Date(startsAt);
  const date = start.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const time = start.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return `Hi ${first}, this is a reminder of your session at Kappiness on ${date} at ${time}. Let us know if you need to change it.`;
}

export const telLink = (phone) => `tel:${String(phone || "").replace(/[^\d+]/g, "")}`;
