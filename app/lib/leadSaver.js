/* Saves a new lead without adding it twice, even when the browser doesn't hear back about a save.

   - Every entry has one lead id. Edits never change it, so leads_pkey lets at most one attempt through.
   - The entry is stored BEFORE the insert and removed only when its outcome is settled: saved and recorded, definitely
     refused, or dealt with by staff (acknowledge / discard). It therefore survives closing the form and reloading.
   - While an entry is unsettled, a retry first looks for the saved lead. That must come before the insert: a psychologist
     deactivated in between makes the insert fail with P0001, which would hide the leads_pkey conflict.
   - A restored entry can only be checked, acknowledged or discarded. Its id is never used for what is typed in a new form.
   - History is prepared with each attempt, for the staff member who made it, and its row ids are fixed, so it can be
     written again safely. It describes what was first saved, not the lead's current values.

   Entries are kept per signed-in account and hold no lead name, phone, email or notes.

   No React or Supabase here: page.js passes the database calls as `api`, and tests/lead-saver.test.mjs uses a fake one.
     getUser()                    -> { id, name } | null   the account the requests are really sent as
     insertLead(payload)          -> { data, error }
     findLead(id)                 -> { data, error }       data is null when there is no such lead
     checkBeforeInsert(payload)   -> "" or a message that stops the save
     saveHistory(leadId, events, staffName) -> boolean     true when recorded, now or earlier
     psychologistName(id), describeError(error), onSaved(row)

   Every action resolves to what the form should show, or null if another action is still running:
     { stage: "form", error, unconfirmed }          unconfirmed: an earlier save may or may not have worked
     { stage: "unconfirmed", error, missing }       an earlier entry must be settled first; missing: not found just now
     { stage: "saved", lead, edited, historySaved } it is saved, but staff must see this before adding another lead
     { stage: "done", lead } */

import { isAlreadySaved, isRejected, newLeadEvents, newLeadPayload } from "./newLead.js";

// A request that never answered can still be finishing on the server, so an entry can't be discarded before this.
export const SETTLE_MS = 60000;

export const UNKNOWN_START = "Lead created. Its starting details could not be confirmed after a retry.";

export const MESSAGES = {
  noUser: "We couldn't confirm who is signed in. Check your connection or sign in again, then retry.",
  otherUser: "A different account is signed in now. Refresh the page before continuing.",
  unknown: "We couldn't confirm whether this lead was saved. Save again or use Check now: neither can add it twice.",
  lookup: "We couldn't check whether the lead was saved. Check your connection and try again.",
  missing: "The lead isn't saved as of now, but the earlier save could still be finishing.",
  wait: "The earlier save could still be finishing. Wait a minute, then try again.",
  failed: "We couldn't save this lead. Your details are still in the form, so please try again.",
};

const PREFIX = "kappiness.unconfirmedLead.";

// Unsettled entries: localStorage, or memory when storage is unavailable (then they don't survive a reload).
export function createEntryStore(getStorage, memory = new Map()) {
  const keyOf = (entry) => `${PREFIX}${entry.userId}.${entry.id}`;
  return {
    put(entry) {
      const text = JSON.stringify(entry);
      try {
        getStorage().setItem(keyOf(entry), text);
        memory.delete(keyOf(entry));
      } catch {
        memory.set(keyOf(entry), text);
      }
    },
    remove(entry) {
      memory.delete(keyOf(entry));
      try {
        getStorage().removeItem(keyOf(entry));
      } catch {
        // Nothing was stored.
      }
    },
    // Oldest first. Only this account's entries.
    list(userId) {
      const found = new Map(memory);
      try {
        const storage = getStorage();
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index);
          if (key.startsWith(`${PREFIX}${userId}.`) && !found.has(key)) found.set(key, storage.getItem(key));
        }
      } catch {
        // Memory only.
      }
      const entries = [];
      for (const text of found.values()) {
        try {
          const entry = JSON.parse(text);
          if (entry.id && entry.userId === userId && Array.isArray(entry.attempts) && Array.isArray(entry.historyIds)) {
            entries.push(entry);
          }
        } catch {
          // Not one of our entries.
        }
      }
      return entries.sort((a, b) => a.lastAttemptAt - b.lastAttemptAt);
    },
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function call(action) {
  try {
    return await action();
  } catch (error) {
    return { data: null, error };
  }
}

export function createLeadSaver({ store, newId, now = Date.now }) {
  // The entry being handled. `stored` is what is kept; `payloads` (one per attempt, with the lead's details) stays in
  // memory, so it is empty for a restored entry. `lead` is set once the lead is known to be saved.
  let entry = null;
  let running = null;

  const unsettled = () => Boolean(entry) && entry.stored.attempts.length > 0;
  const formState = (error = "") => ({ stage: "form", error, unconfirmed: unsettled() });
  const savedState = (error = "") => ({
    stage: "saved",
    error,
    lead: entry.lead,
    edited: entry.edited,
    historySaved: entry.historySaved,
  });
  // A check that didn't find the lead, or couldn't run. A lead already known to be saved stays "saved".
  function openState(error, missing = false) {
    if (entry.lead) return savedState(error);
    return entry.restored ? { stage: "unconfirmed", error, missing } : { ...formState(error), missing };
  }

  function persist() {
    if (unsettled()) store.put(entry.stored);
    else store.remove(entry.stored);
  }

  function settle() {
    store.remove(entry.stored);
    entry = null;
  }

  // What was first saved. Normally there is one answer; if attempts with different details are all still possible,
  // the history says so instead of guessing.
  function startingEvents() {
    const [first, ...others] = entry.stored.attempts.map((attempt) => attempt.events);
    if (first && others.every((events) => same(events, first))) return first;
    return [{ type: "created", text: UNKNOWN_START }];
  }

  // The lead is in the database: from here on, nothing may be reported as a failed save. `payload` is what is in the
  // form now, or null when that isn't known (a check).
  async function finish(row, payload, api) {
    entry.lead = row;
    if (payload) entry.edited = entry.payloads.some((item) => !same(item, payload));
    else entry.edited ??= true; // there may be changes that were not saved
    entry.historySaved = false;
    try {
      api.onSaved(row);
    } catch (error) {
      console.error("The lead was saved, but the page could not be updated:", error);
    }
    try {
      const start = Date.parse(row.created_at) || entry.stored.lastAttemptAt;
      const events = startingEvents().map((event, index) => ({
        ...event,
        id: entry.stored.historyIds[index],
        at: new Date(start + index).toISOString(), // one millisecond apart, to keep their order
      }));
      entry.historySaved = await api.saveHistory(row.id, events, entry.stored.staffName);
    } catch (error) {
      console.error("The lead was saved, but its history could not be recorded:", error);
    }
    if (!payload || entry.edited || !entry.historySaved) return savedState();
    settle();
    return { stage: "done", lead: row };
  }

  // Looks for the saved lead. Resolves to the state to show, or null when there is no such lead.
  async function lookUp(payload, api) {
    const { data, error } = await call(() => api.findLead(entry.stored.id));
    if (error) {
      console.error("Failed to check whether the lead was saved:", error);
      return openState(MESSAGES.lookup);
    }
    return data ? finish(data, payload, api) : null;
  }

  async function checkEntry(api) {
    const user = await api.getUser();
    if (!user) return openState(MESSAGES.noUser);
    if (user.id !== entry.stored.userId) return openState(MESSAGES.otherUser);
    return (await lookUp(null, api)) || openState(MESSAGES.missing, true);
  }

  // Takes up the account's oldest unsettled entry. Resolves to null when there is none.
  async function restore(userId, api) {
    const [stored] = store.list(userId);
    if (!stored) return null;
    entry = { stored, payloads: [], restored: true };
    return checkEntry(api);
  }

  async function start(api) {
    entry = null;
    const user = await api.getUser();
    // Without a user the form still opens: saveEntry asks again before anything is sent.
    return (user && (await restore(user.id, api))) || formState();
  }

  async function saveEntry(values, api) {
    if (entry?.lead) return savedState();
    if (entry?.restored) return checkEntry(api);

    const user = await api.getUser();
    if (!user) return formState(MESSAGES.noUser);

    if (unsettled()) {
      if (user.id !== entry.stored.userId) return formState(MESSAGES.otherUser);
      const found = await lookUp(newLeadPayload(values, entry.stored.id), api);
      if (found) return found;
    } else {
      // Also covers a save left unsettled in another tab after this form was opened.
      const earlier = await restore(user.id, api);
      if (earlier) return earlier;
      if (entry?.stored.userId !== user.id) {
        entry = {
          stored: {
            id: newId(),
            userId: user.id,
            staffName: user.name,
            historyIds: [newId(), newId()],
            attempts: [],
            lastAttemptAt: 0,
          },
          payloads: [],
          restored: false,
        };
      }
    }

    const payload = newLeadPayload(values, entry.stored.id);
    const problem = await api.checkBeforeInsert(payload);
    if (problem) return formState(problem);

    const attempt = { events: newLeadEvents(payload, api.psychologistName(payload.assigned_psychologist_id)) };
    entry.stored.attempts.push(attempt);
    entry.payloads.push(payload);
    entry.stored.lastAttemptAt = now();
    persist();

    const { data, error } = await call(() => api.insertLead(payload));
    if (data && !error) {
      // This attempt is the one that was saved.
      entry.stored.attempts = [attempt];
      entry.payloads = [payload];
      persist();
      return finish(data, payload, api);
    }

    console.error("Failed to create lead in Supabase:", error);
    if (isAlreadySaved(error)) return (await lookUp(payload, api)) || formState(MESSAGES.unknown);
    if (isRejected(error)) {
      // Only this attempt is ruled out: an earlier one may still have been saved.
      entry.stored.attempts.pop();
      entry.payloads.pop();
      persist();
      return formState(api.describeError(error));
    }
    return formState(MESSAGES.unknown);
  }

  async function discardEntry(api) {
    if (!entry) return start(api);
    const state = await checkEntry(api);
    if (!state.missing) return state;
    const waited = now() - entry.stored.lastAttemptAt;
    if (waited >= 0 && waited < SETTLE_MS) return openState(MESSAGES.wait, true);
    settle();
    return start(api);
  }

  // One action at a time: a second click gets null and does nothing.
  async function exclusive(action) {
    if (running) return null;
    running = (async () => {
      try {
        return await action();
      } catch (error) {
        console.error("Unexpected error while adding a lead:", error);
        if (!entry) return formState(MESSAGES.failed);
        return openState(unsettled() ? MESSAGES.unknown : MESSAGES.failed);
      }
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  return {
    // A form was opened. Waits for a running action, so a new form never takes over its entry.
    async begin(api) {
      while (running) await running;
      return exclusive(() => start(api));
    },
    save: (values, api) => exclusive(() => saveEntry(values, api)),
    // Looks for the lead again, and records its history if that is still missing.
    check: (api) => exclusive(() => (entry ? checkEntry(api) : start(api))),
    // Staff have seen that the lead is saved: the next save is a new entry.
    acknowledge: (api) =>
      exclusive(() => {
        if (entry && !entry.lead) return checkEntry(api);
        if (entry) settle();
        return start(api);
      }),
    // Staff give up on an entry. Refused while it could still be saved; if it turns out to be saved, it is shown.
    discard: (api) => exclusive(() => discardEntry(api)),
  };
}
