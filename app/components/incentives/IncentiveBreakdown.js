"use client";

import { formatRupees, formatSignedRupees, incentiveBreakdown, normalizeIncentiveRow } from "../../lib/incentives";

/* One month's incentive, each part on its own line (base, follow-ups, overtime, and any earlier-month adjustment) and the total.
   Amounts come from the database (live for open months, the frozen snapshot for closed months). */
export default function IncentiveBreakdown({ row, compact = false }) {
  const total = normalizeIncentiveRow(row).total_amount;
  return (
    <dl className={`incentive-lines${compact ? " compact" : ""}`}>
      {incentiveBreakdown(row).map((line) => (
        <div key={line.key} className="incentive-line">
          <dt>
            {line.label}
            {compact ? null : <small>{line.detail}</small>}
          </dt>
          <dd className="num" title={compact ? line.detail : undefined}>
            {line.key === "adjustment" ? formatSignedRupees(line.amount) : formatRupees(line.amount)}
          </dd>
        </div>
      ))}
      <div className="incentive-line total">
        <dt>Total</dt>
        <dd className="num">{formatRupees(total)}</dd>
      </div>
    </dl>
  );
}
