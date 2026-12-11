"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { findNewNotifications } from "../../lib/notificationQueue";

/* Which notifications are NEW since this page was opened, for the live toast.
   - Each source's first successful list is its baseline; failed sources are re-baselined on recovery.
   - Each later refresh queues the unread items that were not there before, one toast per notification, oldest
     first. An id is queued only once, so a refresh never shows the same toast twice.
   - A queued item that is read elsewhere (dropdown, Mark all as read) or disappears from the list is dropped.
   items: the bell's notification list. ready: true once a load finished. read: Set of read ids.
   Returns { current: item | null, waiting: number, done() } where done() removes the current toast from the queue
   (used by Mark as read and by dismiss; dismiss does NOT mark it as read). */
export default function useNewNotificationQueue({ items, ready, read, sourceStatus = {} }) {
  const previous = useRef({});
  const seen = useRef(new Set()); // ids already known (baseline + queued)
  const [queue, setQueue] = useState([]); // ids, in the order they are shown
  const shownKeys = useRef(new Set()); // title + text already shown in a pop-up: never shown again
  const [arrivals, setArrivals] = useState(0); // goes up each time something new arrives (for the sound)

  useEffect(() => {
    if (!ready) return;
    const result = findNewNotifications({
      items,
      sourceStatus,
      previous: previous.current,
      read,
      seen: seen.current,
    });
    previous.current = result.snapshot;
    items.forEach((item) => seen.current.add(item.id));
    if (result.fresh.length) {
      result.fresh.forEach((item) => seen.current.add(item.id));
      const newOnes = result.fresh.filter((item) => {
        const key = `${item.display ? item.display.title : item.title}|${item.message || ""}`.toLowerCase();
        if (shownKeys.current.has(key)) return false;
        shownKeys.current.add(key);
        return true;
      });
      if (newOnes.length) {
        setQueue((current) => {
          const queued = new Set(current);
          const added = newOnes.map((item) => item.id).filter((id) => !queued.has(id));
          return [...current, ...added];
        });
        setArrivals((n) => n + 1);
      }
    }
  }, [items, ready, read, sourceStatus]);

  const byId = new Map(items.map((item) => [item.id, item]));
  const live = queue.filter((id) => byId.has(id) && !read.has(id));
  const current = live.length ? byId.get(live[0]) : null;

  function done() {
    if (!current) return;
    setQueue((existing) => existing.filter((id) => id !== current.id));
  }

  // Removes one pop-up by id (used by the one-minute auto close).
  const dismiss = useCallback((id) => setQueue((existing) => existing.filter((item) => item !== id)), []);

  return { current, waiting: Math.max(0, live.length - 1), done, dismiss, arrivals };
}
