"use client";

import { useEffect, useMemo, useState } from "react";
import { RingGauge } from "../dashboard/Charts";
import { Badge } from "../ui/StatusBadges";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { PACE_LABELS, computeProgress, listCompletedSince, listIncentiveTargets, periodNoun, periodRange } from "../../lib/incentivesApi";

const PACE_TONE = { achieved: "success", "on-track": "info", behind: "warning", none: "neutral" };

/* Incentive progress for one psychologist: Completed sessions this period against their target.
   Row-level security returns a psychologist only their own target and appointments; admins see everyone's.
   forAdmin: the admin's view of another psychologist (different wording). */
export default function IncentiveProgressCard({ psychologistId, now, forAdmin = false }) {
  const [state, setState] = useState({ status: "loading", target: null, completed: [], message: "" });

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    async function load() {
      try {
        const targets = await listIncentiveTargets();
        if (cancelled) return;
        if (!targets.supported) {
          setState({ status: "unsupported", target: null, completed: [], message: "" });
          return;
        }
        const target = targets.rows.find((row) => row.psychologist_id === psychologistId) || null;
        const completed = target ? await listCompletedSince(periodRange(target.period).start, psychologistId) : [];
        if (!cancelled) setState({ status: "ready", target, completed, message: "" });
      } catch (error) {
        console.error("Failed to load incentive progress:", error);
        if (!cancelled) setState({ status: "error", target: null, completed: [], message: describeAppointmentError(error, "Could not load your incentive progress.") });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId]);

  const progress = useMemo(() => (state.target ? computeProgress(state.target, state.completed, now) : null), [state.target, state.completed, now]);

  // Nothing to show until the database update is applied.
  if (state.status === "unsupported") return null;

  return (
    <section className="dash-card incentive-card" aria-labelledby="incentive-title">
      <header className="dash-card-head">
        <div>
          <h2 id="incentive-title">Incentive progress</h2>
          <p>
            {progress
              ? `Completed sessions this ${periodNoun(progress.period)} · ${progress.range.label}`
              : `Completed sessions against ${forAdmin ? "their" : "your"} incentive target.`}
          </p>
        </div>
        {progress && <Badge tone={PACE_TONE[progress.pace]}>{PACE_LABELS[progress.pace]}</Badge>}
      </header>
      <div className="dash-card-body">
        {state.status === "loading" && <p className="subtle-text">Loading…</p>}
        {state.status === "error" && (
          <p className="field-error" role="alert">
            {state.message}
          </p>
        )}
        {state.status === "ready" && !progress && (
          <p className="appt-empty">
            {forAdmin
              ? "No incentive target set for this psychologist. Set one in Reports > Incentives."
              : "No incentive target has been set for you yet. The clinic admin sets it."}
          </p>
        )}
        {progress && (
          <div className="incentive-body">
            <RingGauge
              size={132}
              stroke={10}
              value={progress.completed}
              total={progress.required}
              label="Achieved"
              color={progress.pace === "achieved" ? "var(--chart-2)" : "var(--chart-1)"}
            />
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
        )}
        {progress && (
          <p className="subtle-text incentive-note">
            {progress.completed} completed: {progress.newSessions} new, {progress.followUps} follow-up.{" "}
            {progress.remaining > 0
              ? progress.range.daysLeft
                ? `About ${progress.perDayNeeded} a day needed to reach the target.`
                : "The period ends today."
              : "Target reached for this period."}
          </p>
        )}
      </div>
    </section>
  );
}
