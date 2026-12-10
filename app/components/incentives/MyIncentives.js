"use client";

import { useEffect, useState } from "react";
import AchievementList from "./AchievementList";
import IncentiveBreakdown from "./IncentiveBreakdown";
import { describeAppointmentError, isMissingBackend } from "../../lib/appointmentsApi";
import {
  clinicMonthKey,
  deriveAchievements,
  formatRupees,
  formatSignedRupees,
  goalProgress,
  INCENTIVE_START_MONTH,
  isIncentiveMonth,
  monthLabel,
  monthRow,
  summarizeIncentives,
} from "../../lib/incentives";
import { listIncentiveMonths } from "../../lib/incentivesApi";

/* My profile: achievements, total incentives earned, this month's goal progress and the breakdown per month.
   Closed months show the frozen amounts; open months are live and may still change until an administrator closes them. */
export default function MyIncentives({ psychologistId }) {
  const [state, setState] = useState({ status: "loading", rows: [], message: "" });
  const [month] = useState(() => clinicMonthKey(new Date()));

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    listIncentiveMonths({ psychologistId })
      .then((rows) => {
        if (!cancelled) setState({ status: "ready", rows, message: "" });
      })
      .catch((error) => {
        console.error("Failed to load incentives:", error);
        if (!cancelled) {
          setState({
            status: isMissingBackend(error) ? "missing" : "error",
            rows: [],
            message: isMissingBackend(error)
              ? "Incentive tracking isn't set up yet. Please contact your clinic administrator."
              : describeAppointmentError(error, "Could not load your incentives."),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId]);

  if (state.status === "loading") {
    return (
      <section className="panel panel-pad">
        <p className="muted">Loading your incentives…</p>
      </section>
    );
  }
  if (state.status !== "ready") {
    return (
      <section className="panel panel-pad">
        <p className="field-error" role="alert">{state.message}</p>
      </section>
    );
  }

  const started = isIncentiveMonth(month);
  const current = monthRow(state.rows, psychologistId, month);
  const progress = goalProgress(current.completed_sessions, current.goal_sessions);
  const totals = summarizeIncentives(state.rows);
  const achievements = deriveAchievements(state.rows);
  const history = state.rows.filter((row) => row.month !== month);

  return (
    <>
      <section className="kpis" aria-label="Incentives earned">
        <div className="kpi">
          <span className="kpi-label">Total incentives earned</span>
          <span className="kpi-value">{formatRupees(totals.total)}</span>
          <span className="kpi-meta">All months</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Finalised</span>
          <span className="kpi-value">{formatRupees(totals.finalised)}</span>
          <span className="kpi-meta">Months closed by the clinic</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Not yet finalised</span>
          <span className="kpi-value">{formatRupees(totals.pending)}</span>
          <span className="kpi-meta">May still change</span>
        </div>
      </section>

      <section className="section" aria-labelledby="goal-title">
        <div className="section-head">
          <div>
            <h2 id="goal-title">Monthly goal: {monthLabel(month)}</h2>
            <p>
              {started
                ? `Completed sessions this month. The ${progress.goal}-session target resets on the 1st of every month.`
                : `The incentive scheme starts in ${monthLabel(INCENTIVE_START_MONTH)}.`}
            </p>
          </div>
        </div>
        <div className="panel panel-pad">
          <div className="meter">
            <div className="meter-head">
              <span>{progress.met ? "Target reached" : `${progress.remaining} sessions to go`}</span>
              <b>
                {progress.completed} / {progress.goal}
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
              <span style={{ width: `${progress.percent}%` }} />
            </div>
          </div>
          <IncentiveBreakdown row={current} />
        </div>
      </section>

      <section className="section" aria-labelledby="achievements-title">
        <div className="section-head">
          <div>
            <h2 id="achievements-title">Achievements</h2>
          </div>
        </div>
        <div className="panel panel-pad">
          <AchievementList achievements={achievements} />
        </div>
      </section>

      <section className="section" aria-labelledby="incentive-history-title">
        <div className="section-head">
          <div>
            <h2 id="incentive-history-title">Incentive breakdown by month</h2>
            <p>
              F5 and F10 count your clients&apos; 5th and 10th completed sessions with you since {monthLabel(INCENTIVE_START_MONTH)}, when the
              scheme started. Overtime is entered by the clinic. A correction to an already finalised month is settled as an adjustment in the
              next open month.
            </p>
          </div>
        </div>
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col" className="right">Sessions</th>
                  <th scope="col" className="right">Base</th>
                  <th scope="col" className="right">F5</th>
                  <th scope="col" className="right">F10</th>
                  <th scope="col" className="right">Overtime</th>
                  <th scope="col" className="right" title="Corrections to 5th/10th sessions in months already closed">
                    Adjustment
                  </th>
                  <th scope="col" className="right">Total</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {history.length === 0 && (
                  <tr>
                    <td colSpan={9} className="muted">No earlier months yet.</td>
                  </tr>
                )}
                {history.map((row) => (
                  <tr key={row.month}>
                    <td>{monthLabel(row.month)}</td>
                    <td className="right num">{row.completed_sessions}</td>
                    <td className="right num">{formatRupees(row.base_amount)}</td>
                    <td className="right num">{formatRupees(row.f5_amount)}</td>
                    <td className="right num">{formatRupees(row.f10_amount)}</td>
                    <td className="right num">{formatRupees(row.overtime_amount)}</td>
                    <td className="right num">
                      {row.adjustment_amount === 0 ? <span className="muted">—</span> : formatSignedRupees(row.adjustment_amount)}
                    </td>
                    <td className="right num">
                      <b>{formatRupees(row.total_amount)}</b>
                    </td>
                    <td>{row.is_closed ? "Finalised" : "Open"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  );
}
