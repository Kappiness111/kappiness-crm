// Task 5: the manual WhatsApp reminder (app/lib/reminderSendFlow.js, reminderSteps.js, followUpMessages.js).
// Opening WhatsApp records nothing; "Mark as sent" records once; "Not sent" goes back. Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isWhatsAppOpened, isWhatsAppSaving, nextBulkStep, testReminderStart, whatsappSendFlow } from "../app/lib/reminderSendFlow.js";
import { reminderMessage } from "../app/lib/reminderSteps.js";
import { whatsappMessageLink, whatsappShareLink } from "../app/lib/followUpMessages.js";

const run = (actions, state = {}) => actions.reduce((current, [type, id = "r1"]) => whatsappSendFlow(current, { type, id }), state);

test("opening WhatsApp only asks whether it was sent; nothing is confirmed by opening", () => {
  const opened = run([["open"]]);
  assert.deepEqual(opened, { r1: "opened" });
  assert.equal(isWhatsAppOpened(opened, "r1"), true);
  assert.equal(isWhatsAppSaving(opened, "r1"), false);
  assert.deepEqual(run([["open"], ["open"]]), { r1: "opened" }); // opening again changes nothing
});

test("Mark as sent works only after WhatsApp was opened, and only once", () => {
  assert.deepEqual(run([["confirm"]]), {}); // never opened: ignored
  assert.deepEqual(run([["open"], ["confirm"]]), { r1: "saving" });
  assert.deepEqual(run([["open"], ["confirm"], ["confirm"]]), { r1: "saving" }); // double tap: still one save
  assert.deepEqual(run([["open"], ["confirm"], ["saved"]]), {});
  assert.deepEqual(run([["open"], ["confirm"], ["saved"], ["confirm"]]), {}); // after saving: nothing to confirm
});

test("Not sent goes back without recording; it cannot interrupt a save", () => {
  assert.deepEqual(run([["open"], ["cancel"]]), {});
  assert.deepEqual(run([["cancel"]]), {});
  assert.deepEqual(run([["open"], ["confirm"], ["cancel"]]), { r1: "saving" });
  assert.deepEqual(run([["open"], ["confirm"], ["open"]]), { r1: "saving" }); // reopening while saving
});

test("a failed save asks again, so staff can retry or go back", () => {
  assert.deepEqual(run([["open"], ["confirm"], ["failed"]]), { r1: "opened" });
  assert.deepEqual(run([["open"], ["confirm"], ["failed"], ["confirm"]]), { r1: "saving" });
  assert.deepEqual(run([["open"], ["confirm"], ["failed"], ["cancel"]]), {});
  assert.deepEqual(run([["failed"]]), {});
});

test("each reminder has its own state", () => {
  const state = run([["open", "a"], ["open", "b"], ["confirm", "a"], ["cancel", "b"]]);
  assert.deepEqual(state, { a: "saving" });
});

test("Send all steps through the list and ends after the last", () => {
  assert.deepEqual(nextBulkStep({ ids: ["a", "b", "c"], index: 0 }), { ids: ["a", "b", "c"], index: 1 });
  assert.equal(nextBulkStep({ ids: ["a", "b"], index: 1 }), null);
  assert.equal(nextBulkStep(null), null);
});

// The screens: no WhatsApp link may record anything when it is clicked.
for (const [file, count] of [["app/components/appointments/AppointmentReminders.js", 2], ["app/components/dashboard/ClinicDashboard.js", 1]]) {
  test(`${file}: opening WhatsApp does not record Sent`, () => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const links = source.match(/<a\b[\s\S]*?<\/a>/g);
    for (const tag of links) assert.doesNotMatch(tag, /markSent|recordReminderDelivery|recordReminderResponse/, tag);
    // The reminder WhatsApp links (the row and, on the Appointments page, "Send all") only note that WhatsApp opened.
    const reminderLinks = links.filter((tag) => /messageLink\(|reminderText\(|href=\{link\}/.test(tag));
    assert.equal(reminderLinks.length, count);
    for (const tag of reminderLinks) assert.match(tag, /onClick=\{\(\) => dispatchSend\(\{ type: "open", id: [\w.]+ \}\)\}/, tag);
    assert.match(source, /recording\.current\.has\(row\.id\)/, "a second tap while saving does nothing");
  });
}

test("the reminder message uses clinic time whatever the browser's zone", () => {
  // 21 Dec 2026 10:00 IST = 04:30 UTC; 00:15 IST on the 22nd is still the 21st in UTC.
  assert.equal(
    reminderMessage("Test Client", "2026-12-21T04:30:00Z"),
    "Hi Test, this is a reminder of your session at Kappiness on Monday 21 December at 10:00 am. Let us know if you need to change it."
  );
  assert.match(reminderMessage("Test", "2026-12-21T18:45:00Z"), /on Tuesday 22 December at 12:15 am\./);
});

test("test message: dummy details only, clinic time, refused when incomplete or impossible", () => {
  const ok = testReminderStart({ name: "Test Client", date: "2026-12-21", time: "10:00" });
  assert.equal(ok.error, "");
  assert.equal(ok.startsAt.toISOString(), "2026-12-21T04:30:00.000Z");
  assert.equal(testReminderStart({ name: " ", date: "2026-12-21", time: "10:00" }).error, "Enter a dummy client name.");
  // Real edge days and times are accepted.
  assert.equal(testReminderStart({ name: "Test", date: "2028-02-29", time: "10:00" }).error, "");
  assert.equal(testReminderStart({ name: "Test", date: "2026-12-21", time: "00:00" }).startsAt.toISOString(), "2026-12-20T18:30:00.000Z");
  assert.equal(testReminderStart({ name: "Test", date: "2026-12-21", time: "23:59" }).error, "");
  for (const [date, time] of [
    ["", "10:00"],
    ["2026-12-21", ""],
    ["2026-02-30", "10:00"], // rolls over to 2 March
    ["2026-04-31", "10:00"],
    ["2026-02-32", "10:00"],
    ["2026-13-01", "10:00"],
    ["2026-12-21", "25:00"],
    ["2026-12-21", "24:00"], // rolls over to the next day
    ["2026-12-21", "10:60"],
    ["21/12/2026", "10:00"],
    ["2026-12-21", "9:00"],
  ]) {
    assert.equal(testReminderStart({ name: "Test", date, time }).startsAt, null, `${date} ${time}`);
  }
});

test("the test-group link has no phone number; the client link keeps the number", () => {
  const text = "[TEST] Hi Test, 10:00 am & more";
  const share = new URL(whatsappShareLink(text));
  assert.equal(share.origin + share.pathname, "https://wa.me/");
  assert.equal(share.searchParams.get("text"), text);
  assert.equal(whatsappShareLink(""), "https://wa.me/");
  assert.equal(whatsappMessageLink("9876543210", "Hi"), "https://wa.me/919876543210?text=Hi");
  assert.equal(whatsappMessageLink("12345", "Hi"), null); // no recognisable number: the screen shows "Check the phone number"
});

test("the test panel never touches reminder records", () => {
  const source = readFileSync(new URL("../app/components/appointments/ReminderTestMessage.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /remindersApi|recordReminder|supabase|whatsappMessageLink|client_phone/);
  assert.match(source, /whatsappShareLink/);
});
