"use client";

import { useEffect, useState } from "react";
import { Badge } from "../ui/StatusBadges";
import FollowUpBreakdown from "./FollowUpBreakdown";
import IncentiveBreakdown from "./IncentiveBreakdown";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { classifyLoadError } from "../../lib/backendErrors";
import { clinicMonthKey, goalProgress, INCENTIVE_START_MONTH, isIncentiveMonth, monthIndicators, monthLabel, monthRow } from "../../lib/incentives";
import { listIncentiveMonths } from "../../lib/incentivesApi";

/* Psychologist dashboard, top right: this clinic month's completed sessions against the 110-session goal, the
   incentive breakdown (base status, follow-ups at each rate, overtime hours and amount, total), the follow-ups per
   client and achievement indicators. Only the signed-in psychologist's own rows are readable (RLS). */
export default function IncentiveGoalCard({ psychologistId, now }) {
  const month = clinicMonthKey(now);
  const [state, setState] = useState({ status: "loading", rows: [], message: "" });

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    listIncentiveMonths({ psychologistId })
      .then((rows) => {
        if (!cancelled) setState({ status: "ready", rows, message: "" });
      })
      .catch((error) => {
        const status = classifyLoadError(error, "Failed to load incentives:"); // "missing" is expected: not logged
        if (!cancelled) {
          setState({
            status,
            rows: [],
            message: status === "missing" ? "" : describeAppointmentError(error, "Could not load your incentives."),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId]);

  if (state.status === "missing") return null; // migration 20261211184322 not applied yet: the rest of the dashboard works

  const row = monthRow(state.rows, psychologistId, month);
  const progress = goalProgress(row.completed_sessions, row.goal_sessions);
  const indicators = monthIndicators(row, state.rows);
  const loading = state.status === "loading";

  return (
    <section className="incentive-card" aria-labelledby="incentive-card-title" aria-busy={loading}>
      <header>
        <h2 id="incentive-card-title">Goal &amp; incentives</h2>
        <span className="muted">{monthLabel(month)}</span>
      </header>
      {state.status === "error" ? (
        <p className="field-error" role="alert">{state.message}</p>
      ) : !isIncentiveMonth(month) ? (
        <p className="muted">The incentive scheme starts in {monthLabel(INCENTIVE_START_MONTH)}.</p>
      ) : (
        <>
          <div className="meter">
            <div className="meter-head">
              <span>Completed sessions</span>
              <b>
                {loading ? "…" : progress.completed} / {progress.goal}
              </b>
            </div>
            <div
              className="meter-track"
              role="progressbar"
              aria-label="Progress towards the monthly goal"
              aria-valuemin={0}
              aria-valuemax={progress.goal}
              aria-valuenow={progress.completed}
            >
              <span style={{ width: `${loading ? 0 : progress.percent}%` }} />
            </div>
            <small>
              {loading ? "Loading…" : progress.met ? "Monthly target reached." : `${progress.remaining} more to reach the monthly target.`}
            </small>
          </div>
          {/* No amounts until loaded: a ₹0 placeholder would read as "nothing earned". */}
          {loading ? null : <IncentiveBreakdown row={row} />}
          {loading ? null : <FollowUpBreakdown psychologistId={psychologistId} month={month} compact />}
          {indicators.length > 0 && (
            <div className="incentive-badges" aria-label="Achievements this month">
              {indicators.map((item) => (
                <Badge key={item.key} tone={item.tone}>
                  {item.label}
                </Badge>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
