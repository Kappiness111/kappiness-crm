"use client";

import { useEffect, useState } from "react";
import AchievementList from "./AchievementList";
import FollowUpBreakdown from "./FollowUpBreakdown";
import IncentiveBreakdown from "./IncentiveBreakdown";
import Icon from "../Icon";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { classifyLoadError } from "../../lib/backendErrors";
import {
  clinicMonthKey,
  deriveAchievements,
  formatHours,
  formatRupees,
  formatSignedRupees,
  goalProgress,
  INCENTIVE_RULES,
  INCENTIVE_START_MONTH,
  isIncentiveMonth,
  monthLabel,
  monthRow,
  summarizeIncentives,
} from "../../lib/incentives";
import { listIncentiveMonths } from "../../lib/incentivesApi";

/* My profile: achievements, total incentives earned, this month's goal progress, the breakdown per month, and the
   follow-up incentive per client for a chosen month. Closed months show the frozen amounts; open months are live and
   may still change until an administrator closes them. */
export default function MyIncentives({ psychologistId }) {
  const [state, setState] = useState({ status: "loading", rows: [], message: "" });
  const [month] = useState(() => clinicMonthKey(new Date()));
  const [detailMonth, setDetailMonth] = useState(null); // month whose follow-ups per client are shown (null: this month)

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

  if (state.status === "loading") {
    return (
      <section className="panel panel-pad">
        <p className="muted">Loading your incentives…</p>
      </section>
    );
  }
  if (state.status === "missing") {
    return (
      <section className="panel panel-pad">
        <div className="notice" role="status">
          <Icon name="info" />
          <div>
            <strong>Incentive tracking isn&apos;t set up yet</strong>
            Your incentives will appear here once your clinic administrator turns incentive tracking on.
          </div>
        </div>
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
  const detailMonths = [...new Set([...(started ? [month] : []), ...state.rows.map((row) => row.month)])].sort().reverse();
  const shownDetailMonth = detailMonth && detailMonths.includes(detailMonth) ? detailMonth : detailMonths[0] || null;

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
              Follow-ups count your clients&apos; completed follow-up sessions with you since {monthLabel(INCENTIVE_START_MONTH)}, when the
              scheme started: the {INCENTIVE_RULES.followUpPaidFrom}th to {INCENTIVE_RULES.followUpHigherFrom - 1}th earn{" "}
              {formatRupees(INCENTIVE_RULES.followUpAmount)} each and from the {INCENTIVE_RULES.followUpHigherFrom}th{" "}
              {formatRupees(INCENTIVE_RULES.followUpHigherAmount)} each. Overtime is entered by the clinic at{" "}
              {formatRupees(INCENTIVE_RULES.overtimeHourlyAmount)} an hour. A correction to an already finalised month is settled as an
              adjustment in the next open month.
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
                  <th scope="col" className="right">Follow-ups</th>
                  <th scope="col" className="right">Overtime</th>
                  <th scope="col" className="right" title="Corrections to follow-ups in months already closed">
                    Adjustment
                  </th>
                  <th scope="col" className="right">Total</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {history.length === 0 && (
                  <tr>
                    <td colSpan={8} className="muted">No earlier months yet.</td>
                  </tr>
                )}
                {history.map((row) => (
                  <tr key={row.month}>
                    <td>{monthLabel(row.month)}</td>
                    <td className="right num">{row.completed_sessions}</td>
                    <td className="right num">{formatRupees(row.base_amount)}</td>
                    <td className="right num">
                      {formatRupees(row.follow_up_amount)}{" "}
                      <span className="muted">({row.follow_up_paid_lower + row.follow_up_paid_higher} paid)</span>
                    </td>
                    <td className="right num">
                      {formatRupees(row.overtime_amount)} <span className="muted">({formatHours(row.overtime_hours)})</span>
                    </td>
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

      {shownDetailMonth && (
        <section className="section" aria-labelledby="follow-up-details-title">
          <div className="section-head">
            <div>
              <h2 id="follow-up-details-title">Follow-up incentive details</h2>
              <p>Paid follow-ups per client, with any correction to a finalised month.</p>
            </div>
            <label className="field" style={{ minWidth: 170 }}>
              <span className="field-label">Month</span>
              <select value={shownDetailMonth} onChange={(event) => setDetailMonth(event.target.value)}>
                {detailMonths.map((key) => (
                  <option key={key} value={key}>
                    {monthLabel(key)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="panel panel-pad">
            <FollowUpBreakdown psychologistId={psychologistId} month={shownDetailMonth} />
          </div>
        </section>
      )}
    </>
  );
}
