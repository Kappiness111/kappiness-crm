"use client";

import { useEffect, useMemo, useState } from "react";
import { RingGauge } from "../dashboard/Charts";
import { Badge } from "../ui/StatusBadges";
import Icon from "../Icon";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { classifyLoadError } from "../../lib/backendErrors";
import { MONTHLY_GOAL_TARGET, PACE_LABELS, computeProgress, listCompletedSince, periodNoun, periodRange } from "../../lib/incentivesApi";

const PACE_TONE = { achieved: "success", "on-track": "info", behind: "warning", none: "neutral" };

/* Incentive progress for one psychologist: Completed sessions this clinic month against the incentive scheme's
   110-session monthly goal (MONTHLY_GOAL_TARGET, the same for every psychologist). Row-level security returns a
   psychologist only their own appointments; admins see everyone's. */
export default function IncentiveProgressCard({ psychologistId, now }) {
  const [state, setState] = useState({ status: "loading", target: MONTHLY_GOAL_TARGET, completed: [], message: "" });

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    async function load() {
      try {
        const completed = await listCompletedSince(periodRange(MONTHLY_GOAL_TARGET.period).start, psychologistId);
        if (!cancelled) setState({ status: "ready", target: MONTHLY_GOAL_TARGET, completed, message: "" });
      } catch (error) {
        const status = classifyLoadError(error, "Failed to load incentive progress:"); // "missing" is expected: not logged
        const message = status === "missing" ? "" : describeAppointmentError(error, "Could not load your incentive progress.");
        if (!cancelled) setState({ status, target: MONTHLY_GOAL_TARGET, completed: [], message });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId]);

  const progress = useMemo(
    () => (state.status === "ready" ? computeProgress(state.target, state.completed, now) : null),
    [state.status, state.target, state.completed, now]
  );

  return (
    <section className="dash-card incentive-card incentive-progress-card" aria-labelledby="incentive-title">
      <header className="dash-card-head">
        <div>
          <h2 id="incentive-title">Incentive progress</h2>
          <p>
            {progress ? `This ${periodNoun(progress.period)} · ${progress.range.label}` : "Completed sessions"}
          </p>
        </div>
        {progress && <Badge tone={PACE_TONE[progress.pace]}>{PACE_LABELS[progress.pace]}</Badge>}
      </header>
      <div className="dash-card-body">
        {state.status === "loading" && <p className="subtle-text">Loading…</p>}
        {state.status === "missing" && (
          <div className="notice" role="status">
            <Icon name="info" />
            <div>Incentive progress isn&apos;t available yet: session tracking isn&apos;t set up on this database.</div>
          </div>
        )}
        {state.status === "error" && (
          <p className="field-error" role="alert">
            {state.message}
          </p>
        )}
        {progress && (
          <div className="incentive-body">
            <RingGauge
              size={168}
              stroke={14}
              value={progress.completed}
              total={progress.required}
              label="Achieved"
              color={progress.pace === "achieved" ? "var(--chart-2)" : "var(--chart-1)"}
            />
            <div className="incentive-summary">
              <p className="incentive-headline">
                <strong className="num">{progress.completed}</strong> of <span className="num">{progress.required}</span> sessions completed
              </p>
              <p className="incentive-subline">
                {progress.remaining > 0 ? (
                  <>
                    <strong className="num">{progress.remaining}</strong> to go · {progress.range.daysLeft} day{progress.range.daysLeft === 1 ? "" : "s"} left
                  </>
                ) : (
                  "Target reached"
                )}
              </p>
              <dl className="incentive-stats">
                <div>
                  <dt>Required</dt>
                  <dd className="num">{progress.required}</dd>
                </div>
                <div>
                  <dt>Completed</dt>
                  <dd className="num">{progress.completed}</dd>
                </div>
                <div>
                  <dt>Remaining</dt>
                  <dd className="num">{progress.remaining}</dd>
                </div>
                <div>
                  <dt>Days left</dt>
                  <dd className="num">{progress.range.daysLeft}</dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
