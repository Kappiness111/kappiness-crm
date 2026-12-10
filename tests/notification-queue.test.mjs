import { test } from "node:test";
import assert from "node:assert/strict";
import { findNewNotifications } from "../app/lib/notificationQueue.js";

const notification = (id, source, category = "availability") => ({
  id,
  category,
  sources: [source],
});

test("a failed source is marked unavailable and its recovery establishes a baseline", () => {
  const first = findNewNotifications({
    sourceStatus: { "availability changes": false },
  });

  const recovered = findNewNotifications({
    items: [notification("existing", "availability changes")],
    sourceStatus: { "availability changes": true },
    previous: first.snapshot,
  });

  assert.deepEqual(recovered.fresh, []);
  assert.equal(recovered.snapshot.sourceStatus["availability changes"], true);
  assert.ok(recovered.snapshot.idsBySource["availability changes"].has("existing"));
});

test("existing notifications do not toast after a failed initial load recovers", () => {
  const failed = findNewNotifications({
    sourceStatus: { appointments: false },
  });
  const recovered = findNewNotifications({
    items: [notification("old-1", "appointments"), notification("old-2", "appointments")],
    sourceStatus: { appointments: true },
    previous: failed.snapshot,
  });

  assert.deepEqual(recovered.fresh, []);
});

test("a new notification toasts when its source loaded in both refreshes", () => {
  const baseline = findNewNotifications({
    items: [notification("existing", "availability")],
    sourceStatus: { availability: true },
  });
  const next = findNewNotifications({
    items: [notification("existing", "availability"), notification("new", "availability")],
    sourceStatus: { availability: true },
    previous: baseline.snapshot,
  });

  assert.deepEqual(next.fresh.map((item) => item.id), ["new"]);
});

test("a duplicate notification ID from multiple sources is queued only once", () => {
  const baseline = findNewNotifications({
    sourceStatus: { bookings: true, "appointment status": true },
  });
  const next = findNewNotifications({
    items: [
      notification("same-id", "bookings", "booking"),
      notification("same-id", "appointment status", "status"),
    ],
    sourceStatus: { bookings: true, "appointment status": true },
    previous: baseline.snapshot,
  });

  assert.deepEqual(next.fresh.map((item) => item.id), ["same-id"]);
});

test("built-in reminders remain excluded from new-toast candidates", () => {
  const baseline = findNewNotifications({
    sourceStatus: { reminders: true },
  });
  const next = findNewNotifications({
    items: [notification("due-reminder", "reminders", "reminder")],
    sourceStatus: { reminders: true },
    previous: baseline.snapshot,
  });

  assert.deepEqual(next.fresh, []);
});

test("read or already-seen notifications are not queued again", () => {
  const baseline = findNewNotifications({
    sourceStatus: { bookings: true },
  });
  const next = findNewNotifications({
    items: [
      notification("read-item", "bookings"),
      notification("seen-item", "bookings"),
    ],
    sourceStatus: { bookings: true },
    previous: baseline.snapshot,
    read: new Set(["read-item"]),
    seen: new Set(["seen-item"]),
  });

  assert.deepEqual(next.fresh, []);
});
