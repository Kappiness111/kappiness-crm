"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Icon from "../Icon";
import NotificationToast from "./NotificationToast";
import useUnreadTitle from "./useUnreadTitle";
import NotificationSummary from "./NotificationSummary";
import styles from "./NotificationToast.module.css";
import { displayOf, useNotificationParts } from "./notificationDisplay";
import { loadNotifications, NOTIFICATION_CATEGORIES, readIds, saveReadIds } from "../../lib/notifications";
import { EVENT_CATEGORIES, loadNotificationEvents, plainText } from "../../lib/notificationEvents";
import { loadPsychologistNotifications, PSYCHOLOGIST_CATEGORIES } from "../../lib/psychologistNotifications";
import { getStaffName } from "../../lib/staff";
import { notificationViewer } from "../../lib/notificationViewer";
import { createClient } from "../../../utils/supabase/client";

const RECENT = 5; // notifications shown before "View all notifications"
const POLL_MS = 4000; // how often an open tab checks for new notifications

/* Bell + notification box for staff pages. Built from real records on open (and every 4 seconds); nothing is sent to
   clients from here. The bell shows the unread count; the box shows the latest notifications and, after
   "View all notifications", the complete list (read and unread, newest first). Psychologist-related events
   (bookings, status changes, availability, time off, new profiles) come from app/lib/notificationEvents.js.
   Read state is kept in this browser (saveReadIds) and shared by the bell, the box and the toast.
   sessionItems: changes made in this browser tab ({ id, text, at, read }). onNavigate(href): opens the related page. */
// The same news from two sources (or with a new id) is shown once: items with the same title and text are merged,
// keeping the newest.
function contentKey(item) {
  const display = item.display || {};
  return `${display.title || item.title || ""}|${display.description ? plainText(display.description) : item.message || ""}`.toLowerCase();
}
export function uniqueByContent(items) {
  const byKey = new Map();
  [...items]
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .forEach((item) => {
      const key = contentKey(item);
      if (!byKey.has(key)) byKey.set(key, item);
    });
  return [...byKey.values()];
}

/* mode: "staff" (the CRM) or "psychologist" (the psychologist workspace: their own arrivals, bookings and changes).
   Nothing you did yourself is ever shown to you. */
export default function NotificationCenter({ onNavigate, sessionItems = [], onSessionRead, mode = "staff" }) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [items, setItems] = useState([]);
  const [sourceStatus, setSourceStatus] = useState({});
  const [failed, setFailed] = useState([]); // sources that could not be read, shown in the box
  const [status, setStatus] = useState("idle"); // idle | loading | ready | error | signed-out
  const [read, setRead] = useState(() => new Set());
  const [filter, setFilter] = useState("all");
  const [now, setNow] = useState(null); // set on each load, so server and browser render the same HTML
  const wrapRef = useRef(null);
  const meRef = useRef(null); // { id, name } of the signed-in account

  const refresh = useCallback(async () => {
    setStatus((current) => (current === "ready" ? "ready" : "loading"));
    try {
      const at = new Date();
      // Every source is data only the signed-in (`authenticated`) role may read. Without a session the requests would
      // run as `anon` and every table would answer "permission denied" (for example after signing out in another tab
      // or when the session can no longer be refreshed). Load nothing then, and say so in the box.
      const { data } = await createClient().auth.getSession();
      const viewer = notificationViewer(data ? data.session : null, getStaffName);
      if (!viewer) {
        meRef.current = null;
        setItems([]);
        setFailed([]);
        // Like a failed load: the toast queue starts a fresh baseline once the sources answer again (no flood).
        setSourceStatus((current) => Object.fromEntries(Object.keys(current).map((source) => [source, false])));
        setStatus("signed-out");
        return;
      }
      if (!meRef.current || meRef.current.id !== viewer.id) meRef.current = viewer;
      const me = meRef.current;
      const [base, events] =
        mode === "psychologist"
          ? [await loadPsychologistNotifications(at, me), []]
          : await Promise.all([loadNotifications(at, me), loadNotificationEvents(at, me)]);
      // Events replace base items with the same id (clearer wording, same read state).
      const byId = new Map(base.map((item) => [item.id, item]));
      events.forEach((item) => {
        const existing = byId.get(item.id);
        byId.set(
          item.id,
          existing
            ? { ...existing, ...item, sources: [...new Set([...(existing.sources || []), ...(item.sources || [])])] }
            : item
        );
      });
      setItems(uniqueByContent([...byId.values()]));
      setSourceStatus({ ...(base.sourceStatus || {}), ...(events.sourceStatus || {}) });
      setFailed([...(base.failedSources || []), ...(events.failedSources || [])]);
      setNow(at);
      setStatus("ready");
    } catch (error) {
      console.error(`Failed to load notifications: ${(error && error.message) || error}`, error);
      setSourceStatus((current) => Object.fromEntries(Object.keys(current).map((source) => [source, false])));
      setStatus("error");
    }
  }, [mode]);

  useEffect(() => {
    // First load after mount, then every few seconds while the tab is open on screen, so new notifications show up
    // within about 4 seconds. Hidden tabs are not polled; coming back to the tab refreshes at once. A check never
    // starts while the previous one is still running.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRead(readIds());
    let running = false;
    const tick = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        await refresh();
      } finally {
        running = false;
      }
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === "Escape") setOpen(false);
    }
    function onClick(event) {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const unread = items.filter((item) => !read.has(item.id)).length + sessionItems.filter((item) => !item.read).length;
  useUnreadTitle(unread);
  const parts = useNotificationParts(items); // real details for availability and profile items
  const ordered = useMemo(() => {
    const local = sessionItems.map((item) => ({ ...item, sessionItem: true }));
    const past = [...items.filter((item) => !item.upcoming), ...local].sort((a, b) => new Date(b.at) - new Date(a.at));
    const upcoming = items.filter((item) => item.upcoming).sort((a, b) => new Date(a.at) - new Date(b.at));
    return [...past, ...upcoming];
  }, [items, sessionItems]);
  const filters = useMemo(() => {
    const labels = { ...NOTIFICATION_CATEGORIES, ...EVENT_CATEGORIES, ...PSYCHOLOGIST_CATEGORIES };
    const categories = [...new Set(items.map((item) => item.category))];
    return [
      { id: "all", label: "All" },
      { id: "unread", label: "Unread" },
      ...categories.map((id) => ({ id, label: labels[id]?.label || id })),
    ];
  }, [items]);
  const matches = (item, id) =>
    item.sessionItem
      ? id === "all" || (id === "unread" && !item.read)
      : id === "all"
        ? true
        : id === "unread"
          ? !read.has(item.id)
          : item.category === id;
  const filtered = showAll ? ordered.filter((item) => matches(item, filter)) : ordered;
  const visible = showAll ? filtered : ordered.slice(0, RECENT);

  function markRead(ids) {
    setRead((current) => {
      const next = new Set(current);
      ids.forEach((id) => next.add(id));
      saveReadIds(next);
      return next;
    });
  }

  function openItem(item) {
    markRead([item.id]);
    setOpen(false);
    onNavigate(item.href);
  }

  function openBox(all) {
    setShowAll(all);
    setFilter("all");
    setOpen(true);
    refresh();
  }

  return (
    <div className="popover-wrap" ref={wrapRef}>
      <button
        type="button"
        className="icon-btn"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => (open ? setOpen(false) : openBox(false))}
      >
        <Icon name="bell" />
        {unread > 0 && (
          <span className={styles.count} aria-hidden="true">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      <NotificationToast
        items={items}
        ready={status !== "loading" && status !== "idle"}
        read={read}
        sourceStatus={sourceStatus}
        hidden={open}
        parts={parts}
        onAcknowledge={markRead}
        onView={() => openBox(true)}
      />

      {open && (
        <div className={`menu notif-panel notif-center ${styles.box}`} role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <strong>
              Notifications
              {unread > 0 ? <span className={styles.newLabel}>{unread} New</span> : null}
            </strong>
            {unread > 0 && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  markRead(items.map((item) => item.id));
                  if (onSessionRead) onSessionRead();
                }}
              >
                Mark all as read
              </button>
            )}
          </div>

          {showAll && (
            <div className={styles.filters} role="radiogroup" aria-label="Show notifications">
              {filters.map((item) => (
                <button key={item.id} type="button" role="radio" aria-checked={filter === item.id} onClick={() => setFilter(item.id)}>
                  {item.label}
                  <span className={styles.chipCount}>{ordered.filter((entry) => matches(entry, item.id)).length}</span>
                </button>
              ))}
            </div>
          )}

          <div className="notif-list">
            {status === "loading" && <p className="notif-empty">Loading notifications…</p>}
            {status === "error" && <p className="notif-empty">We couldn&apos;t load notifications. Close and open this box to try again.</p>}
            {status === "signed-out" && (
              <p className="notif-empty" role="status">
                You&apos;re signed out. Sign in again to see notifications.
              </p>
            )}

            {visible.map((item) => {
              if (item.sessionItem) {
                return (
                  <div className={`notif-item ${item.read ? "" : "unread"}`} key={item.id}>
                    <NotificationSummary
                      display={{ title: item.text, description: "", icon: "check", tone: "info" }}
                      at={item.at}
                      now={now}
                      unread={!item.read}
                    />
                  </div>
                );
              }
              if (status !== "ready") return null;
              const isRead = read.has(item.id);
              return (
                <button type="button" className={`notif-item ${isRead ? "" : "unread"}`} key={item.id} onClick={() => openItem(item)}>
                  <NotificationSummary display={displayOf(item, parts)} at={item.at} now={now} unread={!isRead} />
                </button>
              );
            })}

            {status === "ready" && visible.length === 0 && (
              <p className="notif-empty">
                {filter === "all" ? "You’re all caught up. There are no notifications at the moment." : "No notifications match this filter."}
              </p>
            )}
          </div>

          {failed.length > 0 && (
            <p className={styles.problem} role="status">
              Some notifications could not be loaded ({[...new Set(failed.map((item) => item.source))].join(", ")}). Details are in the browser console.
            </p>
          )}

          {status === "ready" && ordered.length > RECENT && (
            <div className={styles.foot}>
              <span className="muted">{showAll ? `${filtered.length} notifications` : `Latest ${RECENT} of ${ordered.length}`}</span>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setShowAll((value) => !value);
                  setFilter("all");
                }}
              >
                {showAll ? "Show recent only" : "View all notifications"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
