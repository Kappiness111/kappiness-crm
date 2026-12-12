"use client";

import { useEffect, useState } from "react";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { classifyLoadError } from "../../lib/backendErrors";
import { formatRupees, formatSignedRupees, groupFollowUpItems, INCENTIVE_RULES, monthLabel } from "../../lib/incentives";
import { listFollowUpItems } from "../../lib/incentivesApi";

const ordinal = (n) => {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
};

/* Follow-up incentive per client for one month: how many follow-ups were paid at each rate, any correction to a closed
   month, and the client's latest follow-up number with this psychologist. Closed months show what was paid (the
   ledger); open months what will be paid. Row-level security limits a psychologist to their own clients.
   reloadKey: change it to load again (for example after the month is closed). */
export default function FollowUpBreakdown({ psychologistId, month, reloadKey = 0, compact = false }) {
  const [state, setState] = useState({ key: "", items: [], status: "loading", message: "" });
  const key = psychologistId && month ? `${psychologistId}|${month}|${reloadKey}` : "";

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    listFollowUpItems({ psychologistId, month })
      .then((items) => {
        if (!cancelled) setState({ key, items, status: "ready", message: "" });
      })
      .catch((error) => {
        const status = classifyLoadError(error, "Failed to load follow-up incentives:"); // "missing" is expected: not logged
        if (!cancelled) {
          setState({
            key,
            items: [],
            status,
            message: status === "missing" ? "" : describeAppointmentError(error, "Could not load the follow-up incentive details."),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, psychologistId, month]);

  if (!key || state.status === "missing") return null;
  const loading = state.key !== key;
  const clients = loading ? [] : groupFollowUpItems(state.items);
  const ratesOf = (client) =>
    [
      client.lower > 0 ? `${client.lower} × ${formatRupees(INCENTIVE_RULES.followUpAmount)}` : null,
      client.higher > 0 ? `${client.higher} × ${formatRupees(INCENTIVE_RULES.followUpHigherAmount)}` : null,
    ]
      .filter(Boolean)
      .join(" + ");
  const rule = `From each client's ${ordinal(INCENTIVE_RULES.followUpPaidFrom)} to ${ordinal(INCENTIVE_RULES.followUpHigherFrom - 1)} completed follow-up: ${formatRupees(INCENTIVE_RULES.followUpAmount)} each; from the ${ordinal(INCENTIVE_RULES.followUpHigherFrom)}: ${formatRupees(INCENTIVE_RULES.followUpHigherAmount)} each.`;

  return (
    <div className={`follow-up-breakdown${compact ? " compact" : ""}`} aria-busy={loading}>
      <h3 className="follow-up-breakdown-title">Follow-up incentive by client · {monthLabel(month)}</h3>
      {!compact && <p className="subtle-text">{rule}</p>}
      {state.status === "error" && !loading ? (
        <p className="field-error" role="alert">
          {state.message}
        </p>
      ) : loading ? (
        <p className="muted">Loading…</p>
      ) : clients.length === 0 ? (
        <p className="muted">No follow-up incentive this month yet.</p>
      ) : compact ? (
        <ul className="follow-up-clients">
          {clients.map((client) => (
            <li key={client.clientId || client.name}>
              <span>
                {client.name}
                <small>
                  {[ratesOf(client), client.adjustmentItems > 0 ? `correction ${formatSignedRupees(client.adjustment)}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <b className="num">{formatRupees(client.amount + client.adjustment)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col" className="right" title={rule}>
                  Paid follow-ups
                </th>
                <th scope="col" className="right" title="Corrections to follow-ups in months already closed">
                  Correction
                </th>
                <th scope="col" className="right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((client) => (
                <tr key={client.clientId || client.name}>
                  <td>
                    {client.name}
                    {client.lastNumber > 0 && <small className="muted"> · up to the {ordinal(client.lastNumber)} follow-up</small>}
                  </td>
                  <td className="right num">{ratesOf(client) || <span className="muted">—</span>}</td>
                  <td className="right num">
                    {client.adjustmentItems === 0 ? <span className="muted">—</span> : formatSignedRupees(client.adjustment)}
                  </td>
                  <td className="right num">
                    <b>{formatRupees(client.amount + client.adjustment)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
