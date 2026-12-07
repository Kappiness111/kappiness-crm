"use client";

import { useEffect, useRef, useState } from "react";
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
      setQueue((current) => {
        const queued = new Set(current);
        const added = result.fresh.map((item) => item.id).filter((id) => !queued.has(id));
        return [...current, ...added];
      });
    }
  }, [items, ready, read, sourceStatus]);

  const byId = new Map(items.map((item) => [item.id, item]));
  const live = queue.filter((id) => byId.has(id) && !read.has(id));
  const current = live.length ? byId.get(live[0]) : null;

  function done() {
    if (!current) return;
    setQueue((existing) => existing.filter((id) => id !== current.id));
  }

  return { current, waiting: Math.max(0, live.length - 1), done };
}
