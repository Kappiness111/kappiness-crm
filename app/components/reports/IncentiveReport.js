"use client";

import { useEffect, useMemo, useState } from "react";
import Icon from "../Icon";
import { Badge } from "../ui/StatusBadges";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import { classifyLoadError } from "../../lib/backendErrors";
import { MONTHLY_GOAL_TARGET, PACE_LABELS, computeProgress, listCompletedSince, periodRange } from "../../lib/incentivesApi";

const PACE_TONE = { achieved: "success", "on-track": "info", behind: "warning", none: "neutral" };

/* Incentives report (admins). For every active psychologist: Completed sessions this clinic month against the incentive
   scheme's 110-session monthly goal (the same goal for everyone), remaining and pace. The money (base, follow-ups,
   overtime) is on the Incentives page. Only admins see this report. */
export default function IncentiveReport({ psychologists = [], isAdmin = false, now }) {
  const [data, setData] = useState({ status: "loading", completed: [], message: "" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const completed = await listCompletedSince(periodRange(MONTHLY_GOAL_TARGET.period).start);
        if (!cancelled) setData({ status: "ready", completed, message: "" });
      } catch (error) {
        const status = classifyLoadError(error, "Failed to load incentives:"); // "missing" is expected: not logged
        const message = status === "missing" ? "" : describeAppointmentError(error, "We couldn't load the incentives report.");
        if (!cancelled) setData({ status, completed: [], message });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const rows = useMemo(
    () =>
      psychologists
        .filter((person) => person.active)
        .map((person) => ({
          person,
          progress: computeProgress(MONTHLY_GOAL_TARGET, data.completed.filter((item) => item.psychologist_id === person.id), now),
        }))
        .sort((a, b) => b.progress.percent - a.progress.percent || a.person.name.localeCompare(b.person.name)),
    [psychologists, data.completed, now]
  );

  const totals = useMemo(
    () => ({
      people: rows.length,
      required: rows.reduce((sum, row) => sum + row.progress.required, 0),
      completed: rows.reduce((sum, row) => sum + row.progress.completed, 0),
      remaining: rows.reduce((sum, row) => sum + row.progress.remaining, 0),
      achieved: rows.filter((row) => row.progress.pace === "achieved").length,
      behind: rows.filter((row) => row.progress.pace === "behind").length,
    }),
    [rows]
  );

  if (data.status === "missing") {
    return (
      <div className="notice" role="status">
        <Icon name="info" />
        <div>
          <strong>The incentives report isn&apos;t available yet</strong>
          Session tracking isn&apos;t set up on this database, so there is nothing to report.
        </div>
      </div>
    );
  }
  if (data.status === "error") {
    return (
      <div className="notice" role="alert">
        <Icon name="alert" />
        <div>
          <strong>We couldn&apos;t load the incentives report</strong>
          {data.message}{" "}
          <button type="button" className="text-button" onClick={() => setReload((key) => key + 1)}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!isAdmin) {
    return (
      <div className="notice" role="status">
        <Icon name="info" />
        <div>
          <strong>Admins only</strong>
          Incentive progress for every psychologist is visible to clinic admins. Psychologists see their own on their dashboard.
        </div>
      </div>
    );
  }

  const loading = data.status === "loading";
  const range = periodRange(MONTHLY_GOAL_TARGET.period, now);

  return (
    <>
      <section className="kpis" aria-label="Incentive totals">
        <div className="kpi">
          <span className="kpi-label">Sessions required</span>
          <span className="kpi-value">{loading ? "—" : totals.required}</span>
          <span className="kpi-meta">
            {MONTHLY_GOAL_TARGET.sessions_target} each for {totals.people} psychologist{totals.people === 1 ? "" : "s"}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Completed</span>
          <span className="kpi-value">{loading ? "—" : totals.completed}</span>
          <span className="kpi-meta">Completed sessions in {range.label}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Remaining</span>
          <span className="kpi-value">{loading ? "—" : totals.remaining}</span>
          <span className="kpi-meta">Still needed to reach every goal</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Goals reached</span>
          <span className="kpi-value">{loading ? "—" : totals.achieved}</span>
          <span className="kpi-meta">{totals.behind} behind pace</span>
        </div>
      </section>
      <p className="subtle-text report-note">
        Every psychologist&apos;s goal is {MONTHLY_GOAL_TARGET.sessions_target} Completed sessions in the clinic month, new and
        follow-up alike; reaching it earns the monthly base incentive. &quot;Behind pace&quot; means fewer sessions than an even
        spread across the month would give by today. Amounts, follow-up incentives and overtime are on the Incentives page.
      </p>

      <section className="section">
        <div className="section-head">
          <div>
            <h2>Progress per psychologist</h2>
            <p>{range.label} · psychologists see only their own progress.</p>
          </div>
        </div>
        <div className="panel">
          {loading ? (
            <p className="appt-empty">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="appt-empty">No active psychologists.</p>
          ) : (
            <ul className="incentive-list">
              {rows.map(({ person, progress }) => (
                <li key={person.id}>
                  <div className="incentive-row">
                    <div className="incentive-who">
                      <strong>{person.name || "Psychologist"}</strong>
                      <small className="muted">
                        {progress.required} per month · {progress.range.label}
                      </small>
                    </div>
                    <div className="incentive-meter">
                      <div
                        className={`meter-track tone-${progress.pace === "achieved" ? "success" : progress.pace === "behind" ? "warning" : "accent"}`}
                        role="progressbar"
                        aria-label={`${person.name}: completed sessions`}
                        aria-valuemin={0}
                        aria-valuemax={progress.required}
                        aria-valuenow={progress.completed}
                      >
                        <span style={{ width: `${progress.percent}%` }} />
                      </div>
                      <small>
                        <b className="num">{progress.completed}</b> of {progress.required} · {progress.remaining} remaining ·{" "}
                        {progress.followUps} follow-up
                      </small>
                    </div>
                    <Badge tone={PACE_TONE[progress.pace]}>
                      {PACE_LABELS[progress.pace]} · {progress.percent}%
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
