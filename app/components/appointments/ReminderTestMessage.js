"use client";

import { useState } from "react";
import Icon from "../Icon";
import TimeInput from "../ui/TimeInput";
import { whatsappShareLink } from "../../lib/followUpMessages";
import { clinicDayKey } from "../../lib/leadDateFilter";
import { testReminderStart } from "../../lib/reminderSendFlow";
import { reminderMessage } from "../../lib/reminderSteps";

/* Test the WhatsApp reminder with dummy details, for the internal WhatsApp test group. Builds the same message a
   client gets (reminderMessage) from a dummy name, date and time. Nothing is saved and no client, appointment or
   reminder is touched. WhatsApp opens without a number, so staff choose the test group themselves (or copy the
   text and paste it there). */
export default function ReminderTestMessage({ notify }) {
  const [values, setValues] = useState(() => ({ name: "Test Client", date: clinicDayKey(new Date(Date.now() + 2 * 86400000)), time: "10:00" }));
  const { startsAt, error } = testReminderStart(values);
  const text = startsAt ? `[TEST] ${reminderMessage(values.name.trim(), startsAt)}` : "";
  const set = (key) => (event) => setValues((current) => ({ ...current, [key]: event.target.value }));

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      notify?.("Test message copied. Paste it in the internal test group.");
    } catch (copyError) {
      console.error("Could not copy the test message:", copyError);
      notify?.("Could not copy. Select the text and copy it instead.", "error");
    }
  }

  return (
    <details className="ar-test">
      <summary>
        <Icon name="chat" /> Test the WhatsApp reminder
      </summary>
      <div className="ar-test-body">
        <p className="ar-test-note">Dummy details only. Nothing is saved and no client is messaged; choose your test group in WhatsApp.</p>
        <div className="ar-test-fields">
          <label className="ar-test-field">
            <span>Name</span>
            <input id="ar-test-name" value={values.name} maxLength={60} onChange={set("name")} />
          </label>
          <label className="ar-test-field">
            <span>Session date</span>
            <input id="ar-test-date" type="date" value={values.date} onChange={set("date")} />
          </label>
          <div className="ar-test-field">
            <span id="ar-test-time-label">Time</span>
            <TimeInput id="ar-test-time" value={values.time} onChange={set("time")} describedBy="ar-test-time-label" />
          </div>
        </div>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="ar-test-preview" aria-label="Test message">
            {text}
          </p>
        )}
        <div className="ar-test-actions">
          <button type="button" className="appt-btn" disabled={!text} onClick={() => void copy()}>
            Copy message
          </button>
          {text ? (
            <a className="appt-btn dark ar-send" href={whatsappShareLink(text)} target="_blank" rel="noreferrer">
              <Icon name="chat" /> Send to test group
            </a>
          ) : null}
        </div>
      </div>
    </details>
  );
}
