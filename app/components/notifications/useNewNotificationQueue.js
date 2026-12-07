"use client";

import { useEffect, useRef, useState } from "react";

/* Which notifications are NEW since this page was opened, for the live toast.
   - The first ready list is the baseline: nothing in it is ever shown as a toast.
   - Each later refresh queues the unread items that were not there before, one toast per notification, oldest
     first. An id is queued only once, so a refresh never shows the same toast twice.
   - A queued item that is read elsewhere (dropdown, Mark all as read) or disappears from the list is dropped.
   items: the bell's notification list. ready: true once a load finished. read: Set of read ids.
   Returns { current: item | null, waiting: number, done() } where done() removes the current toast from the queue
   (used by Mark as read and by dismiss; dismiss does NOT mark it as read). */
export default function useNewNotificationQueue({ items, ready, read }) {
  const seen = useRef(null); // ids already known (baseline + queued)
  const [queue, setQueue] = useState([]); // ids, in the order they are shown

  useEffect(() => {
    if (!ready) return;
    if (seen.current === null) {
      seen.current = new Set(items.map((item) => item.id));
      return;
    }
    const fresh = items
      .filter((item) => item.category !== "reminder" && !seen.current.has(item.id) && !read.has(item.id))
      .sort((a, b) => new Date(a.at) - new Date(b.at));
    items.forEach((item) => seen.current.add(item.id));
    if (fresh.length) setQueue((current) => [...current, ...fresh.map((item) => item.id)]);
  }, [items, ready, read]);

  const byId = new Map(items.map((item) => [item.id, item]));
  const live = queue.filter((id) => byId.has(id) && !read.has(id));
  const current = live.length ? byId.get(live[0]) : null;

  function done() {
    if (!current) return;
    setQueue((existing) => existing.filter((id) => id !== current.id));
  }

  return { current, waiting: Math.max(0, live.length - 1), done };
}
