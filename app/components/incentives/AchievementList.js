"use client";

import Icon from "../Icon";

/* Achievements from deriveAchievements (app/lib/incentives.js): each listed once, by its stable key. */
export default function AchievementList({ achievements }) {
  if (!achievements.length) {
    return <p className="muted">No achievements yet. They appear here as you reach the monthly target and your clients reach their 5th and 10th sessions.</p>;
  }
  return (
    <ul className="achievement-list">
      {achievements.map((item) => (
        <li key={item.key}>
          <span className="achievement-icon" aria-hidden="true">
            <Icon name="sparkle" />
          </span>
          <div>
            <strong>{item.title}</strong>
            <span>{item.detail}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
