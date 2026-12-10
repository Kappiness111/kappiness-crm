// Tests for saving a new lead (app/lib/leadSaver.js): the code behind the Add Lead buttons, run against a fake database
// that applies the same rules as the real one (leads_pkey, the active-psychologist check, one client per Confirmed
// lead, lead_activities_pkey). A request can be lost before it arrives, or saved with its answer lost.
// No network and no real database. Run with:  node --test
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { MESSAGES, SETTLE_MS, UNKNOWN_START, createEntryStore, createLeadSaver } from "../app/lib/leadSaver.js";

// Expected failures are logged by the code under test.
console.error = () => {};

const LOST = { code: "", message: "TypeError: Failed to fetch" };
const CREATED_AT = "2030-01-01T10:00:00.000Z";

function fakeStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index],
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
    text: () => JSON.stringify([...map]),
  };
}

let db; // rows and failures to simulate
let user;
let clock;
let ids;
let storage;

beforeEach(() => {
  db = { leads: [], clients: [], history: [], active: new Set(["p1", "p2"]), inserts: 0, insert: [], find: [], saveHistory: [], problem: "", crash: false };
  user = { id: "u1", name: "Staff One" };
  clock = 1_000_000;
  ids = 0;
  storage = fakeStorage();
});

function commit(payload) {
  if (payload.status === "Confirmed" && !db.active.has(payload.assigned_psychologist_id)) {
    return { data: null, error: { code: "P0001", message: "The assigned psychologist is not active." } };
  }
  if (db.leads.some((row) => row.id === payload.id)) {
    return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "leads_pkey"' } };
  }
  const row = { ...payload, lead_code: `KAP-00${db.leads.length + 1}`, created_at: CREATED_AT };
  db.leads.push(row);
  if (row.status === "Confirmed") db.clients.push({ lead_id: row.id, psychologist: row.assigned_psychologist_id });
  return { data: { ...row }, error: null };
}

const api = {
  getUser: async () => user,
  // db.insert: what happens to the next inserts. "lost" = saved, answer lost; "unsent" = never arrived;
  // "late" = arrives when the test calls db.deliver(); "throw" = saved, then an exception. Otherwise a normal answer.
  insertLead: async (payload) => {
    db.inserts += 1;
    const mode = db.insert.shift();
    if (mode === "unsent") return { data: null, error: LOST };
    if (mode === "late") {
      db.deliver = () => commit(payload);
      return { data: null, error: LOST };
    }
    const result = commit(payload);
    if (mode === "throw") throw new Error("connection closed");
    return mode === "lost" ? { data: null, error: LOST } : result;
  },
  findLead: async (id) => {
    if (db.find.shift() === "fail") return { data: null, error: LOST };
    const row = db.leads.find((item) => item.id === id);
    return { data: row ? { ...row } : null, error: null };
  },
  checkBeforeInsert: async () => db.problem,
  saveHistory: async (leadId, events, staff) => {
    const mode = db.saveHistory.shift();
    if (mode === "fail") return false;
    if (!db.history.some((row) => events.some((event) => event.id === row.id))) {
      db.history.push(...events.map((event) => ({ ...event, leadId, staff })));
    }
    return mode !== "lost"; // "lost" = recorded, answer lost
  },
  psychologistName: (id) => ({ p1: "Dr One", p2: "Dr Two" })[id],
  describeError: (error) => error.message,
  onSaved: () => {
    if (db.crash) throw new Error("render failed");
  },
};

const newSaver = () =>
  createLeadSaver({ store: createEntryStore(() => storage), newId: () => `id-${(ids += 1)}`, now: () => clock });

const form = (overrides = {}) => ({
  full_name: "Asha Private",
  phone: "98765 43210",
  email: "asha@example.invalid",
  source: "Meta Ad",
  contact_method: "Call",
  service_interest: "Individual counselling",
  notes: "private note",
  assigned_staff: "",
  next_follow_up_at: "",
  status: "New Lead",
  assigned_psychologist_id: "",
  ...overrides,
});
const confirmed = (overrides = {}) => form({ status: "Confirmed", assigned_psychologist_id: "p1", ...overrides });

const counts = () => [db.leads.length, db.clients.length];
const historyText = () => db.history.map((row) => row.text);

/* ----- first save ----- */

test("first save: one lead, one history entry, nothing left to settle; the next save is a new lead", async () => {
  const saver = newSaver();
  assert.deepEqual(await saver.begin(api), { stage: "form", error: "", unconfirmed: false });
  assert.equal((await saver.save(form(), api)).stage, "done");
  assert.deepEqual(counts(), [1, 0]);
  assert.deepEqual(db.history.map(({ text, staff, at }) => ({ text, staff, at })), [
    { text: "Lead created from Meta Ad", staff: "Staff One", at: CREATED_AT },
  ]);
  assert.equal(storage.length, 0);

  // Save & add another
  assert.equal((await saver.save(confirmed({ full_name: "Ravi" }), api)).stage, "done");
  assert.deepEqual(counts(), [2, 1]);
  assert.notEqual(db.leads[0].id, db.leads[1].id);
});

test("a second click while saving does nothing", async () => {
  const saver = newSaver();
  const results = await Promise.all([saver.save(confirmed(), api), saver.save(confirmed(), api)]);
  assert.equal(results[0].stage, "done");
  assert.equal(results[1], null);
  assert.deepEqual(counts(), [1, 1]);
});

/* ----- lost response ----- */

for (const mode of ["lost", "throw"]) {
  test(`answer ${mode}: an unchanged retry finishes the same lead`, async () => {
    db.insert = [mode];
    const saver = newSaver();
    const first = await saver.save(confirmed(), api);
    assert.deepEqual(first, { stage: "form", error: MESSAGES.unknown, unconfirmed: true });
    assert.equal((await saver.save(confirmed(), api)).stage, "done");
    assert.equal(db.inserts, 1); // found first: no second insert was even sent
    assert.deepEqual(counts(), [1, 1]);
    assert.deepEqual(historyText(), ["Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr One"]);
    assert.equal(storage.length, 0);
  });
}

test("the request never arrived: the retry saves it under the same id, with the edits", async () => {
  db.insert = ["unsent"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  const id = JSON.parse(storage.getItem(storage.key(0))).id;
  assert.equal((await saver.save(confirmed({ phone: "90000 11111", assigned_psychologist_id: "p2" }), api)).stage, "done");
  assert.equal(db.leads[0].id, id);
  assert.equal(db.leads[0].phone, "90000 11111");
  assert.deepEqual(counts(), [1, 1]);
  assert.deepEqual(historyText(), ["Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr Two"]);
});

test("the first request arrives after the retry: the same id refuses it", async () => {
  db.insert = ["late"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  assert.equal((await saver.save(confirmed({ phone: "90000 11111" }), api)).stage, "done");
  assert.equal(db.deliver().error.code, "23505");
  assert.deepEqual(counts(), [1, 1]);
});

/* ----- edited and repeated retries ----- */

const edits = {
  phone: [confirmed(), confirmed({ phone: "90000 11111" })],
  psychologist: [confirmed(), confirmed({ assigned_psychologist_id: "p2" })],
  "Confirmed to New Lead": [confirmed(), form()],
  "New Lead to Confirmed": [form(), confirmed({ phone: "90000 11111" })],
};
for (const [label, [first, edited]] of Object.entries(edits)) {
  test(`edited retry (${label}): however often staff save, there is still one lead`, async () => {
    db.insert = ["lost"];
    const saver = newSaver();
    await saver.save(first, api);
    const expected = counts();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const result = await saver.save(attempt === 3 ? { ...edited, full_name: "Edited again" } : edited, api);
      assert.equal(result.stage, "saved");
      assert.equal(result.edited, true);
      assert.equal(result.lead.lead_code, "KAP-001");
    }
    assert.equal(db.inserts, 1);
    assert.deepEqual(counts(), expected);
    assert.equal(db.leads[0].phone, first.phone);
    assert.equal(db.history.length, 1);
    assert.equal(db.history[0].text.includes("as Confirmed"), first.status === "Confirmed");
    assert.equal(db.history[0].text.includes("Dr Two"), false);

    // Not acknowledged yet, so closing and reopening shows it again.
    assert.equal((await saver.begin(api)).stage, "saved");
    assert.equal(db.history.length, 1);

    // Only an explicit new lead gets a new id.
    assert.equal((await saver.acknowledge(api)).stage, "form");
    assert.equal(storage.length, 0);
    assert.equal((await saver.save(form({ full_name: "Someone else" }), api)).stage, "done");
    assert.equal(db.leads.length, 2);
  });
}

test("repeated lost answers and failed checks never change the id", async () => {
  db.insert = ["unsent", "unsent", "lost"];
  db.find = ["", "", "fail"];
  const saver = newSaver();
  assert.equal((await saver.save(confirmed(), api)).unconfirmed, true);
  assert.equal((await saver.save(confirmed({ phone: "90000 11111" }), api)).unconfirmed, true);
  assert.equal((await saver.save(confirmed({ phone: "90000 22222" }), api)).unconfirmed, true); // this one is saved
  const failedCheck = await saver.save(confirmed({ phone: "90000 33333" }), api);
  assert.deepEqual(failedCheck, { stage: "form", error: MESSAGES.lookup, unconfirmed: true, missing: false });
  assert.equal(db.inserts, 3); // no insert while the check fails
  assert.equal((await saver.save(confirmed({ phone: "90000 33333" }), api)).stage, "saved");
  assert.deepEqual(counts(), [1, 1]);
  assert.equal(storage.length, 1);
});

test("the insert reports the id conflict itself (the check ran just too early)", async () => {
  db.insert = ["late"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  const checkBeforeInsert = async () => {
    db.deliver(); // the first request is saved between the check and the second insert
    return "";
  };
  const result = await saver.save(confirmed({ assigned_psychologist_id: "p2" }), { ...api, checkBeforeInsert });
  assert.equal(result.stage, "saved");
  assert.equal(db.inserts, 2);
  assert.deepEqual(counts(), [1, 1]);
  assert.equal(db.clients[0].psychologist, "p1");
  // Either attempt could be the saved one, so the history doesn't guess.
  assert.deepEqual(historyText(), [UNKNOWN_START]);
});

test("an unchanged retry succeeds even if a colleague has edited the saved lead; history keeps the starting details", async () => {
  db.insert = ["lost"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  Object.assign(db.leads[0], { full_name: "Corrected", assigned_psychologist_id: "p2", next_follow_up_at: "2031-01-01T00:00:00Z" });
  db.history.push({ id: "call", text: "Phone call", leadId: db.leads[0].id, staff: "Colleague" });
  assert.equal((await saver.save(confirmed(), api)).stage, "done");
  assert.deepEqual(historyText(), ["Phone call", "Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr One"]);
  assert.deepEqual(counts(), [1, 1]);
});

/* ----- psychologist deactivated between attempts ----- */

test("psychologist deactivated after a lost answer: the saved lead is found, not hidden by the psychologist error", async () => {
  db.insert = ["lost"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  db.active.delete("p1");
  assert.equal((await saver.save(confirmed({ assigned_psychologist_id: "p2" }), api)).stage, "saved");
  assert.equal((await saver.save(confirmed({ assigned_psychologist_id: "p2" }), api)).stage, "saved");
  assert.deepEqual(counts(), [1, 1]);
  assert.equal(db.clients[0].psychologist, "p1");
});

test("psychologist deactivated and the form can't be submitted: Check now still finds the lead", async () => {
  db.insert = ["lost"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  db.active.delete("p1");
  assert.equal((await saver.check(api)).stage, "saved");
  assert.equal(db.inserts, 1);
});

test("psychologist refused on a retry: the earlier save stays unconfirmed, and its late arrival is still the only lead", async () => {
  db.insert = ["late"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  db.active.delete("p1");
  const refused = await saver.save(confirmed(), api);
  assert.equal(refused.error, "The assigned psychologist is not active.");
  assert.equal(refused.unconfirmed, true); // the refusal says nothing about the first request
  assert.equal(storage.length, 1);

  db.active.add("p1");
  db.deliver();
  assert.equal((await saver.save(confirmed({ assigned_psychologist_id: "p2" }), api)).stage, "saved");
  assert.deepEqual(counts(), [1, 1]);
  assert.deepEqual(historyText(), ["Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr One"]);
});

test("a first save that is clearly refused leaves nothing to settle", async () => {
  db.active.delete("p1");
  const saver = newSaver();
  const refused = await saver.save(confirmed(), api);
  assert.deepEqual(refused, { stage: "form", error: "The assigned psychologist is not active.", unconfirmed: false });
  assert.equal(storage.length, 0);
  assert.equal((await saver.save(confirmed({ assigned_psychologist_id: "p2" }), api)).stage, "done");
  assert.deepEqual(counts(), [1, 1]);
});

test("a message from the client check stops the save before anything is sent", async () => {
  db.problem = "Existing clients use this number.";
  const saver = newSaver();
  assert.deepEqual(await saver.save(confirmed(), api), { stage: "form", error: db.problem, unconfirmed: false });
  assert.equal(db.inserts, 0);
  assert.equal(storage.length, 0);
});

/* ----- closing, reopening and reloading ----- */

for (const [label, reopen] of [
  ["closing and reopening", (saver) => saver],
  ["reloading the page", () => newSaver()],
]) {
  test(`${label} after a lost answer shows the saved lead, and an unrelated entry never uses its id`, async () => {
    db.insert = ["lost"];
    let saver = newSaver();
    await saver.begin(api);
    await saver.save(confirmed(), api);
    const id = db.leads[0].id;

    saver = reopen(saver);
    const opened = await saver.begin(api);
    assert.equal(opened.stage, "saved");
    assert.equal(opened.lead.id, id);
    assert.deepEqual(historyText(), ["Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr One"]);
    // Saving anyway is refused until staff choose.
    assert.equal((await saver.save(form({ full_name: "Unrelated" }), api)).stage, "saved");
    assert.equal(db.leads.length, 1);

    assert.equal((await saver.acknowledge(api)).stage, "form");
    assert.equal((await saver.save(form({ full_name: "Unrelated" }), api)).stage, "done");
    assert.deepEqual(db.leads.map((row) => row.full_name), ["Asha Private", "Unrelated"]);
    assert.notEqual(db.leads[1].id, id);
  });

  test(`${label} when nothing was saved: saving is blocked until staff discard, not before ${SETTLE_MS / 1000} s`, async () => {
    db.insert = ["unsent"];
    let saver = newSaver();
    await saver.save(confirmed(), api);
    const id = JSON.parse(storage.getItem(storage.key(0))).id;

    saver = reopen(saver);
    assert.deepEqual(await saver.begin(api), { stage: "unconfirmed", error: MESSAGES.missing, missing: true });
    assert.equal((await saver.save(form({ full_name: "Unrelated" }), api)).stage, "unconfirmed");
    assert.equal((await saver.acknowledge(api)).stage, "unconfirmed"); // nothing is saved to acknowledge
    assert.equal(db.inserts, 1);

    clock += SETTLE_MS - 1;
    assert.deepEqual(await saver.discard(api), { stage: "unconfirmed", error: MESSAGES.wait, missing: true });
    assert.equal(storage.length, 1);
    clock += 1;
    db.find = ["fail"];
    assert.equal((await saver.discard(api)).error, MESSAGES.lookup); // never discarded without checking
    assert.equal(storage.length, 1);
    assert.equal((await saver.discard(api)).stage, "form");

    assert.equal((await saver.save(form({ full_name: "Unrelated" }), api)).stage, "done");
    assert.notEqual(db.leads[0].id, id);
    assert.equal(db.leads.length, 1);
  });
}

test("discarding shows the lead instead if it has been saved in the meantime", async () => {
  db.insert = ["late"];
  const saver = newSaver();
  await saver.save(confirmed(), api);
  assert.equal((await saver.begin(api)).stage, "unconfirmed");
  db.deliver();
  clock += SETTLE_MS;
  assert.equal((await saver.discard(api)).stage, "saved");
  assert.deepEqual(counts(), [1, 1]);
});

test("an unsettled save from another tab is settled before this tab can add a lead", async () => {
  const here = newSaver();
  assert.equal((await here.begin(api)).stage, "form");
  db.insert = ["lost"];
  await newSaver().save(confirmed(), api);
  assert.equal((await here.save(confirmed({ phone: "90000 11111" }), api)).stage, "saved");
  assert.equal(db.inserts, 1);
  assert.deepEqual(counts(), [1, 1]);
});

test("two tabs settling the same save record its history once", async () => {
  db.insert = ["lost"];
  await newSaver().save(confirmed({ next_follow_up_at: "2030-01-02T10:00" }), api);
  const [a, b] = await Promise.all([newSaver().begin(api), newSaver().begin(api)]);
  assert.equal(a.stage, "saved");
  assert.equal(b.stage, "saved");
  assert.equal(db.history.length, 2); // creation and follow up, once each
});

test("several unsettled saves are shown one after the other", async () => {
  db.insert = ["lost", "lost"];
  const tabs = [newSaver(), newSaver()];
  await tabs[0].begin(api);
  await tabs[1].begin(api);
  // Both sent before either was stored as unsettled.
  await Promise.all([tabs[0].save(form({ full_name: "A" }), api), tabs[1].save(form({ full_name: "B" }), api)]);
  assert.equal(db.leads.length, 2);
  const saver = newSaver();
  const first = await saver.begin(api);
  const second = await saver.acknowledge(api);
  assert.deepEqual([first.stage, second.stage], ["saved", "saved"]);
  assert.deepEqual([first.lead.full_name, second.lead.full_name].sort(), ["A", "B"]);
  assert.equal((await saver.acknowledge(api)).stage, "form");
});

test("a form opened while a save is still running waits for it and doesn't take over its id", async () => {
  db.insert = ["lost"];
  const saver = newSaver();
  const saving = saver.save(confirmed(), api);
  const opened = await saver.begin(api);
  assert.equal((await saving).unconfirmed, true);
  assert.equal(opened.stage, "saved");
});

test("what is stored has no lead name, phone, email or notes", async () => {
  db.insert = ["lost"];
  await newSaver().save(confirmed(), api);
  assert.equal(storage.length, 1);
  for (const text of ["Asha", "98765", "example.invalid", "private note"]) assert.equal(storage.text().includes(text), false, text);
});

test("without browser storage, entries still survive closing and reopening the form", async () => {
  const store = createEntryStore(() => {
    throw new Error("storage is blocked");
  });
  const saver = createLeadSaver({ store, newId: () => `id-${(ids += 1)}`, now: () => clock });
  db.insert = ["lost"];
  await saver.save(confirmed(), api);
  assert.equal((await saver.begin(api)).stage, "saved");
  assert.equal((await saver.acknowledge(api)).stage, "form");
});

test("unreadable stored data is ignored", async () => {
  storage.setItem("kappiness.unconfirmedLead.u1.x", "{not json");
  storage.setItem("kappiness.unconfirmedLead.u1.y", "null");
  assert.equal((await newSaver().begin(api)).stage, "form");
});

/* ----- signed-in account ----- */

test("another account never sees, retries or records history for someone else's save", async () => {
  db.insert = ["lost"];
  const saver = newSaver();
  await saver.save(confirmed(), api);

  user = { id: "u2", name: "Staff Two" };
  assert.equal((await saver.save(confirmed(), api)).error, MESSAGES.otherUser);
  assert.equal((await saver.check(api)).error, MESSAGES.otherUser);
  assert.equal(db.history.length, 0);
  assert.equal((await newSaver().begin(api)).stage, "form");

  user = null;
  assert.equal((await saver.save(confirmed(), api)).error, MESSAGES.noUser);
  assert.equal(db.inserts, 1);

  user = { id: "u1", name: "Staff One (renamed)" };
  assert.equal((await newSaver().begin(api)).stage, "saved");
  assert.deepEqual(db.history.map((row) => row.staff), ["Staff One"]);
});

test("a new entry uses the account that is signed in when it is saved", async () => {
  const saver = newSaver();
  await saver.begin(api);
  db.active.delete("p1");
  await saver.save(confirmed(), api); // refused: nothing saved
  db.active.add("p1");
  user = { id: "u2", name: "Staff Two" };
  assert.equal((await saver.save(confirmed(), api)).stage, "done");
  assert.deepEqual(db.history.map((row) => row.staff), ["Staff Two"]);
});

/* ----- after the save ----- */

for (const mode of ["fail", "lost"]) {
  test(`history ${mode === "fail" ? "not recorded" : "recorded, answer lost"}: staff are told, and trying again records it once`, async () => {
    db.saveHistory = [mode];
    const saver = newSaver();
    const result = await saver.save(confirmed(), api);
    assert.equal(result.stage, "saved");
    assert.equal(result.historySaved, false);
    assert.equal(result.edited, false);
    assert.equal((await saver.save(confirmed(), api)).stage, "saved"); // no second insert
    assert.equal(db.inserts, 1);

    db.find = ["fail"];
    const failedCheck = await saver.check(api);
    assert.equal(failedCheck.stage, "saved"); // a failed check never unblocks a lead known to be saved
    assert.equal(failedCheck.error, MESSAGES.lookup);

    assert.equal((await saver.check(api)).historySaved, true);
    assert.deepEqual(historyText(), ["Lead created from Meta Ad as Confirmed. Psychologist assigned: Dr One"]);
  });
}

test("missing history is still recorded after a reload", async () => {
  db.saveHistory = ["fail"];
  await newSaver().save(form(), api);
  assert.equal((await newSaver().begin(api)).historySaved, true);
  assert.deepEqual(historyText(), ["Lead created from Meta Ad"]);
});

test("an error on the page after the save is not reported as a failed save", async () => {
  db.crash = true;
  const saver = newSaver();
  assert.equal((await saver.save(confirmed(), api)).stage, "done");
  assert.deepEqual(counts(), [1, 1]);
  assert.equal(db.history.length, 1);
});

test("an unexpected error doesn't block the next action", async () => {
  const saver = newSaver();
  const failed = await saver.save(form(), { ...api, checkBeforeInsert: async () => Promise.reject(new Error("bug")) });
  assert.deepEqual(failed, { stage: "form", error: MESSAGES.failed, unconfirmed: false, missing: false });
  assert.equal((await saver.save(form(), api)).stage, "done");
  assert.equal(db.leads.length, 1);
});
