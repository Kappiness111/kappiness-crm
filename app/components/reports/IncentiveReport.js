"use client";

import { useEffect, useMemo, useState } from "react";
import Icon from "../Icon";
import { Badge } from "../ui/StatusBadges";
import { describeAppointmentError } from "../../lib/appointmentsApi";
import {
  DEFAULT_INCENTIVE_PERIOD,
  INCENTIVE_PERIODS,
  PACE_LABELS,
  computeProgress,
  earliestStart,
  listCompletedSince,
  listIncentiveTargets,
  periodNoun,
  removeIncentiveTarget,
  saveIncentiveTarget,
} from "../../lib/incentivesApi";

const PACE_TONE = { achieved: "success", "on-track": "info", behind: "warning", none: "neutral" };

/* Incentives report (admins). For every active psychologist: target, Completed sessions this period, remaining
   and progress, with the target set inline. Only Completed sessions count. Row-level security keeps this to admins:
   anyone else gets no targets back and cannot save. */
export default function IncentiveReport({ psychologists = [], isAdmin = false, now, notify }) {
  const [data, setData] = useState({ status: "loading", targets: [], completed: [], message: "" });
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(null); // psychologist id
  const [form, setForm] = useState({ sessionsTarget: "", period: DEFAULT_INCENTIVE_PERIOD, notes: "" });
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const targets = await listIncentiveTargets();
        if (cancelled) return;
        if (!targets.supported) {
          setData({ status: "unsupported", targets: [], completed: [], message: "" });
          return;
        }
        const completed = await listCompletedSince(earliestStart(targets.rows));
        if (!cancelled) setData({ status: "ready", targets: targets.rows, completed, message: "" });
      } catch (error) {
        console.error("Failed to load incentives:", error);
        if (!cancelled) setData({ status: "error", targets: [], completed: [], message: describeAppointmentError(error, "We couldn't load the incentives report.") });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const rows = useMemo(() => {
    const byTarget = new Map(data.targets.map((t) => [t.psychologist_id, t]));
    const people = psychologists.filter((p) => p.active || byTarget.has(p.id));
    return people
      .map((person) => {
        const target = byTarget.get(person.id) || null;
        const own = data.completed.filter((item) => item.psychologist_id === person.id);
        return { person, target, progress: target ? computeProgress(target, own, now) : null };
      })
      .sort((a, b) => {
        if (!a.progress !== !b.progress) return a.progress ? -1 : 1;
        if (a.progress && b.progress && a.progress.percent !== b.progress.percent) return b.progress.percent - a.progress.percent;
        return a.person.name.localeCompare(b.person.name);
      });
  }, [psychologists, data.targets, data.completed, now]);

  const totals = useMemo(() => {
    const withTarget = rows.filter((row) => row.progress);
    return {
      withTarget: withTarget.length,
      required: withTarget.reduce((sum, row) => sum + row.progress.required, 0),
      completed: withTarget.reduce((sum, row) => sum + row.progress.completed, 0),
      remaining: withTarget.reduce((sum, row) => sum + row.progress.remaining, 0),
      achieved: withTarget.filter((row) => row.progress.pace === "achieved").length,
      behind: withTarget.filter((row) => row.progress.pace === "behind").length,
    };
  }, [rows]);

  function startEdit(row) {
    setEditing(row.person.id);
    setFormError("");
    setForm({
      sessionsTarget: row.target ? String(row.target.sessions_target) : "",
      period: row.target ? row.target.period : DEFAULT_INCENTIVE_PERIOD,
      notes: (row.target && row.target.notes) || "",
    });
  }

  async function save(event, person) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError("");
    try {
      const saved = await saveIncentiveTarget(person.id, form);
      setData((current) => ({ ...current, targets: [...current.targets.filter((t) => t.psychologist_id !== person.id), saved] }));
      setEditing(null);
      if (notify) notify(`Target saved for ${person.name}`);
      // A longer period may need older completed sessions.
      setReload((key) => key + 1);
    } catch (error) {
      setFormError((error && error.message) || "Could not save the target.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(person) {
    if (saving) return;
    setSaving(true);
    setFormError("");
    try {
      await removeIncentiveTarget(person.id);
      setData((current) => ({ ...current, targets: current.targets.filter((t) => t.psychologist_id !== person.id) }));
      setEditing(null);
      if (notify) notify(`Target removed for ${person.name}`);
    } catch (error) {
      setFormError((error && error.message) || "Could not remove the target.");
    } finally {
      setSaving(false);
    }
  }

  if (data.status === "unsupported") {
    return (
      <div className="notice" role="status">
        <Icon name="info" />
        <div>
          <strong>Incentive targets aren&apos;t set up yet</strong>
          The database update (20261204130000_incentive_targets.sql) has not been applied.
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

  return (
    <>
      <section className="kpis" aria-label="Incentive totals">
        <div className="kpi">
          <span className="kpi-label">Sessions required</span>
          <span className="kpi-value">{loading ? "—" : totals.required}</span>
          <span className="kpi-meta">
            Across {totals.withTarget} psychologist{totals.withTarget === 1 ? "" : "s"} with a target
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Completed</span>
          <span className="kpi-value">{loading ? "—" : totals.completed}</span>
          <span className="kpi-meta">Completed sessions in each current period</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Remaining</span>
          <span className="kpi-value">{loading ? "—" : totals.remaining}</span>
          <span className="kpi-meta">Still needed to reach every target</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Targets reached</span>
          <span className="kpi-value">{loading ? "—" : totals.achieved}</span>
          <span className="kpi-meta">{totals.behind} behind pace</span>
        </div>
      </section>
      <p className="subtle-text report-note">
        Only Completed sessions count, new and follow-up alike. Each target has its own period (weekly, monthly or
        quarterly) until management confirms one for everyone. &quot;Behind pace&quot; means fewer sessions than an even
        spread across the period would give by today.
      </p>

      <section className="section">
        <div className="section-head">
          <div>
            <h2>Progress per psychologist</h2>
            <p>Set or change a target with Edit. Psychologists see only their own progress.</p>
          </div>
        </div>
        <div className="panel">
          {loading ? (
            <p className="appt-empty">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="appt-empty">No active psychologists.</p>
          ) : (
            <ul className="incentive-list">
              {rows.map((row) => {
                const { person, progress, target } = row;
                const open = editing === person.id;
                return (
                  <li key={person.id} className={open ? "is-editing" : ""}>
                    <div className="incentive-row">
                      <div className="incentive-who">
                        <strong>{person.name || "Psychologist"}</strong>
                        <small className="muted">
                          {progress
                            ? `${progress.required} per ${periodNoun(progress.period)} · ${progress.range.label}`
                            : "No target set"}
                          {target && target.notes ? ` · ${target.notes}` : ""}
                        </small>
                      </div>
                      {progress ? (
                        <>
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
                        </>
                      ) : (
                        <span className="incentive-meter muted">—</span>
                      )}
                      <button type="button" className="btn btn-sm" onClick={() => (open ? setEditing(null) : startEdit(row))} aria-expanded={open}>
                        {open ? "Close" : target ? "Edit" : "Set target"}
                      </button>
                    </div>
                    {open && (
                      <form className="incentive-form" onSubmit={(event) => save(event, person)} noValidate>
                        <label>
                          <span>Sessions required</span>
                          <input
                            type="number"
                            min={1}
                            max={1000}
                            step={1}
                            inputMode="numeric"
                            required
                            value={form.sessionsTarget}
                            onChange={(event) => setForm((f) => ({ ...f, sessionsTarget: event.target.value }))}
                          />
                        </label>
                        <label>
                          <span>Period</span>
                          <select value={form.period} onChange={(event) => setForm((f) => ({ ...f, period: event.target.value }))}>
                            {INCENTIVE_PERIODS.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="grow">
                          <span>Note (optional)</span>
                          <input
                            type="text"
                            maxLength={300}
                            placeholder="For example: agreed with management on 4 Dec"
                            value={form.notes}
                            onChange={(event) => setForm((f) => ({ ...f, notes: event.target.value }))}
                          />
                        </label>
                        <div className="incentive-form-actions">
                          {target && (
                            <button type="button" className="btn btn-sm btn-ghost" disabled={saving} onClick={() => void remove(person)}>
                              Remove target
                            </button>
                          )}
                          <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                            {saving ? "Saving…" : "Save target"}
                          </button>
                        </div>
                        {formError && (
                          <p className="field-error" role="alert">
                            {formError}
                          </p>
                        )}
                        {target && target.updated_by_name && (
                          <p className="subtle-text">
                            Last changed by {target.updated_by_name} on {new Date(target.updated_at).toLocaleDateString("en-GB")}.
                          </p>
                        )}
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
