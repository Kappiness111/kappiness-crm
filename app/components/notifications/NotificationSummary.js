"use client";

import Icon from "../Icon";
import { timeAgo } from "./notificationDisplay";
import styles from "./NotificationToast.module.css";

/* One notification as shown in the notification box and in the toast: a category icon in a soft tone colour, the
   title (with a dot while unread), the description and the time ("Just now", "15 minutes ago").
   display: { title, description, icon, tone } from displayOf(); description is text or pieces [{ text, strong }]
   (names in bold). at: the event time. now: a Date set after mount
   (null renders no time, so server and browser HTML match). */
export default function NotificationSummary({ display, at, now, unread = false }) {
  const when = timeAgo(at, now);
  return (
    <span className={styles.row}>
      <span className={`${styles.icon} ${styles[`tone-${display.tone}`] || ""}`} aria-hidden="true">
        <Icon name={display.icon} />
      </span>
      <span className={styles.body}>
        <span className={styles.titleLine}>
          <strong className={styles.title}>{display.title}</strong>
          {unread ? <span className={styles.unreadDot} aria-hidden="true" /> : null}
          {unread ? <span className="sr-only">Unread.</span> : null}
        </span>
        {display.description && display.description.length ? (
          <span className={styles.description}>
            {Array.isArray(display.description)
              ? display.description.map((piece, index) =>
                  piece.strong ? (
                    <strong key={index} className={styles.descriptionName}>
                      {piece.text}
                    </strong>
                  ) : (
                    <span key={index}>{piece.text}</span>
                  )
                )
              : display.description}
          </span>
        ) : null}
        {when ? <span className={styles.when}>{when}</span> : null}
      </span>
    </span>
  );
}
