"use client";

import { useEffect, useState } from "react";
import Icon from "../Icon";
import NotificationSummary from "./NotificationSummary";
import { displayOf } from "./notificationDisplay";
import styles from "./NotificationToast.module.css";
import useNewNotificationQueue from "./useNewNotificationQueue";

// About 4 seconds on screen; paused while the pointer or keyboard focus is on the pop-up, so its buttons stay usable.
const AUTO_CLOSE_MS = 4000;

// A short, soft two-note "ding" (about 0.4 s), made with the Web Audio API. Any failure is silent.
function playDing() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const note = (frequency, start, length) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = frequency;
      const t = ctx.currentTime + start;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.07, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + length + 0.02);
      return osc;
    };
    note(880, 0, 0.18); // A5
    const last = note(1318.5, 0.14, 0.26); // E6
    last.onended = () => ctx.close().catch(() => {});
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
  } catch {
    // ignore: sound is optional
  }
}

/* Live toast for each notification that arrives while the CRM is open (never the ones already there when the page
   loaded), one at a time, near the bell at the top right. It shows the same title, description and time as the
   notification box (same records, same read state):
     Mark as read            marks only this notification as read (onAcknowledge([id])); the bell count drops
     View all notifications  opens the full list in the notification box (onView); marks nothing as read
     ×                       dismisses the toast only: the notification stays unread in the box
   A short ding plays when something new arrives (never when a pop-up closes). Each pop-up closes after about 4 seconds (not while hovered or focused). hidden: true while the notification box is open.
   items / ready / read: the bell's list, load state and read ids. parts: display details (useNotificationParts). */
export default function NotificationToast({ items, ready, read, sourceStatus = {}, hidden = false, parts = {}, onAcknowledge, onView }) {
  const { current, waiting, done, dismiss, arrivals } = useNewNotificationQueue({ items, ready, read, sourceStatus });
  const currentId = current ? current.id : "";
  const visible = Boolean(current) && !hidden;
  const [now, setNow] = useState(null); // set after mount, so server and browser render the same HTML
  // Which pop-up the pointer / keyboard focus is on. Keyed by id, so a pop-up that closed while hovered cannot keep
  // the next one open.
  const [hoverId, setHoverId] = useState("");
  const [focusId, setFocusId] = useState("");
  const paused = Boolean(currentId) && (hoverId === currentId || focusId === currentId);

  // Sound only when something new arrives: never when a pop-up closes, the next one shows, or the box closes.
  useEffect(() => {
    if (arrivals > 0) playDing();
  }, [arrivals]);

  // Each pop-up closes by itself after about 4 seconds (it stays unread in the bell). Hover or focus pauses it; the
  // full time starts again when the pointer / focus leaves.
  useEffect(() => {
    if (!currentId || paused) return undefined;
    const timer = setTimeout(() => dismiss(currentId), AUTO_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [currentId, dismiss, paused]);

  // Keep "5 minutes ago" current while a toast is on screen.
  useEffect(() => {
    if (!visible) return undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, [visible, currentId]);

  if (!visible) return null;

  return (
    <div
      className={styles.toast}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      onMouseEnter={() => setHoverId(currentId)}
      onMouseLeave={() => setHoverId("")}
      onFocus={() => setFocusId(currentId)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusId("");
      }}
    >
      <button type="button" className={styles.dismiss} onClick={done} aria-label="Dismiss this pop-up (the notification stays unread)">
        <Icon name="close" />
      </button>
      <NotificationSummary display={displayOf(current, parts)} at={current.at} now={now} />
      <div className={styles.actions}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            onAcknowledge([current.id]);
            done();
          }}
        >
          Mark as read
        </button>
        <button type="button" className={styles.link} onClick={onView}>
          View all notifications
        </button>
        {waiting > 0 ? <span className={styles.waiting}>+{waiting} more</span> : null}
      </div>
    </div>
  );
}
