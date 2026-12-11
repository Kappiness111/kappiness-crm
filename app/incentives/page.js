"use client";

import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import ConfirmDialog from "../components/ConfirmDialog";
import Icon from "../components/Icon";
import Toast from "../components/Toast";
import FollowUpBreakdown from "../components/incentives/FollowUpBreakdown";
import OvertimeDialog from "../components/incentives/OvertimeDialog";
import PsychologistShell from "../components/psychologists/PsychologistShell";
import StaffAccessNotice from "../components/scheduling/StaffAccessNotice";
import useStaffContext from "../components/scheduling/useStaffContext";
import { describeAppointmentError } from "../lib/appointmentsApi";
import { classifyLoadError } from "../lib/backendErrors";
import {
  adminMonthRows,
  canCloseMonth,
  closeMonthButton,
  clinicMonthKey,
  formatHours,
  formatRupees,
  formatSignedRupees,
  goalProgress,
  INCENTIVE_RULES,
  INCENTIVE_START_MONTH,
  isIncentiveMonth,
  monthFromInput,
  monthInputValue,
  monthLabel,
} from "../lib/incentives";
import { closeIncentiveMonth, getMonthClosing, listIncentiveMonths, listOvertime, setOvertime } from "../lib/incentivesApi";

/* Admin: every psychologist's sessions, goal progress and incentive breakdown for a clinic month; overtime entry;
   closing (finalising) a month. Reads and writes are limited to administrators by the database (RLS and
   admin-only functions); this page only hides what the database would refuse anyway. Months start at the scheme start
   (INCENTIVE_START_MONTH, 1 December 2026); earlier months cannot be picked. */

function IncentivesView() {
  const { viewer, psychologists, notify, toast } = useStaffContext();
  const [month, setMonth] = useState(() => {
    const current = clinicMonthKey(new Date());
    return isIncentiveMonth(current) ? current : INCENTIVE_START_MONTH;
  });
  const [data, setData] = useState({ key: "", rows: [], overtime: {}, closing: null, error: "", missing: false });
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [detailsFor, setDetailsFor] = useState(null); // psychologist whose follow-ups per client are open
  const isAdmin = viewer.isAdmin;
  const key = isAdmin ? `${month}|${tick}` : "";

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    Promise.all([listIncentiveMonths({ month }), listOvertime(month), getMonthClosing(month)])
      .then(([rows, overtime, closing]) => {
        if (!cancelled) setData({ key, rows, overtime, closing, error: "", missing: false });
      })
      .catch((error) => {
        // Not set up yet (migration not applied) is expected and not logged; anything else is a real failure.
        const missing = classifyLoadError(error, "Failed to load incentives:") === "missing";
        if (!cancelled) {
          setData({
            key,
            rows: [],
            overtime: {},
            closing: null,
            missing,
            error: missing ? "" : describeAppointmentError(error, "Could not load the incentives."),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, month]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  const loading = Boolean(key) && data.key !== key;
  const closed = Boolean(data.closing);
  const unavailable = Boolean(data.error) || data.missing; // no data to show or act on
  const table = loading || unavailable ? [] : adminMonthRows(psychologists, data.rows, month);
  const totals = table.reduce(
    (sum, row) => ({
      sessions: sum.sessions + row.completed_sessions,
      base: sum.base + row.base_amount,
      followUp: sum.followUp + row.follow_up_amount,
      overtimeHours: sum.overtimeHours + row.overtime_hours,
      overtime: sum.overtime + row.overtime_amount,
      adjustment: sum.adjustment + row.adjustment_amount,
      total: sum.total + row.total_amount,
    }),
    { sessions: 0, base: 0, followUp: 0, overtimeHours: 0, overtime: 0, adjustment: 0, total: 0 }
  );
  const closeButton = closeMonthButton({ month, closed, loading, missing: data.missing, failed: Boolean(data.error) });
  const closable = closeButton === "enabled";

  async function saveOvertime(row, values) {
    try {
      await setOvertime({ psychologistId: row.psychologist_id, month, hours: values.hours, note: values.note });
      notify(values.hours === 0 ? `Overtime removed for ${row.name}.` : `Overtime saved for ${row.name}.`);
      reload();
      return { ok: true };
    } catch (error) {
      console.error("Failed to save overtime:", error);
      return { ok: false, message: describeAppointmentError(error, "Could not save the overtime. Please try again.") };
    }
  }

  async function closeMonth() {
    if (!closable) return { ok: false, message: "This month can't be closed right now." }; // e.g. tracking not set up
    try {
      const count = await closeIncentiveMonth(month);
      notify(`${monthLabel(month)} closed: incentives finalised for ${count} ${count === 1 ? "psychologist" : "psychologists"}.`);
      reload();
      return { ok: true };
    } catch (error) {
      console.error("Failed to close the month:", error);
      reload();
      return { ok: false, message: describeAppointmentError(error, "Could not close the month. Please try again.") };
    }
  }

  return (
    <PsychologistShell activeId="Incentives" crumbs={[{ label: "Incentives" }]}>
      <StaffAccessNotice viewer={viewer} />
      <header className="page-head">
        <div>
          <h1>Incentives</h1>
          <p>
            Completed sessions, goal progress and incentives per psychologist for a month. Open months are calculated live; once a month is
            closed its figures are final.
          </p>
        </div>
        {isAdmin && (
          <label className="field" style={{ minWidth: 170 }}>
            <span className="field-label">Month</span>
            <input
              type="month"
              value={monthInputValue(month)}
              min={monthInputValue(INCENTIVE_START_MONTH)}
              max={monthInputValue(clinicMonthKey(new Date()))}
              onChange={(event) => {
                const next = monthFromInput(event.target.value);
                if (next && isIncentiveMonth(next)) setMonth(next);
              }}
            />
          </label>
        )}
      </header>

      {viewer.membershipChecked && !isAdmin && (
        <div className="notice" role="status">
          <div>
            <strong>Administrators only</strong>
            Incentives are visible to clinic administrators. Psychologists see their own on their dashboard and profile.
          </div>
        </div>
      )}

      {isAdmin && (
        <section className="section" aria-labelledby="incentive-month-title" aria-busy={loading}>
          <div className="section-head">
            <div>
              <h2 id="incentive-month-title">{monthLabel(month)}</h2>
              <p>
                {loading
                  ? "Loading…"
                  : data.missing
                    ? "Incentive tracking isn't set up yet, so there is nothing to show or close."
                    : closed
                    ? `Closed${data.closing.closed_by_name ? ` by ${data.closing.closed_by_name}` : ""} on ${new Date(data.closing.closed_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. These figures are final.`
                    : canCloseMonth(month)
                      ? "Open: figures are live and change with sessions and overtime until the month is closed. Months are closed in order."
                      : "Current month: figures are live. It can be closed after the month ends."}
              </p>
            </div>
            {closeButton !== "hidden" && (
              <button type="button" className="btn btn-primary" disabled={!closable} onClick={() => setConfirmClose(true)}>
                Close month
              </button>
            )}
          </div>

          {data.missing && !loading && (
            <div className="notice" role="status">
              <Icon name="info" />
              <div>
                <strong>Incentive tracking isn&apos;t set up yet</strong>
                The incentive tables are added by migration 20261207120000, which hasn&apos;t been applied to this database.
              </div>
            </div>
          )}
          {data.error && !loading && (
            <p className="field-error" role="alert">
              {data.error}
            </p>
          )}

          <div className="panel">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Psychologist</th>
                    <th scope="col">Goal progress</th>
                    <th scope="col" className="right">Base</th>
                    <th
                      scope="col"
                      className="right"
                      title={`Per client: follow-ups ${INCENTIVE_RULES.followUpPaidFrom}-${INCENTIVE_RULES.followUpHigherFrom - 1} ${formatRupees(INCENTIVE_RULES.followUpAmount)} each, ${INCENTIVE_RULES.followUpHigherFrom}+ ${formatRupees(INCENTIVE_RULES.followUpHigherAmount)} each`}
                    >
                      Follow-ups
                    </th>
                    <th scope="col" className="right">Overtime</th>
                    <th scope="col" className="right" title="Corrections to follow-ups in months already closed">
                      Adjustment
                    </th>
                    <th scope="col" className="right">Total</th>
                    <th scope="col" className="right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {table.length === 0 && (
                    <tr>
                      <td colSpan={8} className="muted">
                        {loading ? "Loading…" : unavailable ? "—" : "No psychologists to show for this month."}
                      </td>
                    </tr>
                  )}
                  {table.map((row) => {
                    const progress = goalProgress(row.completed_sessions, row.goal_sessions);
                    const open = detailsFor === row.psychologist_id;
                    return (
                      <Fragment key={row.psychologist_id}>
                      <tr>
                        <td>
                          {row.name}
                          {!row.active ? <span className="muted"> (inactive)</span> : null}
                        </td>
                        <td>
                          <div className="incentive-progress">
                            <div
                              className="meter-track"
                              role="progressbar"
                              aria-label={`${row.name}: progress towards the monthly goal`}
                              aria-valuemin={0}
                              aria-valuemax={progress.goal}
                              aria-valuenow={progress.completed}
                            >
                              <span style={{ width: `${progress.percent}%` }} />
                            </div>
                            <span className="num">
                              {progress.completed} / {progress.goal}
                            </span>
                          </div>
                        </td>
                        <td className="right num">{formatRupees(row.base_amount)}</td>
                        <td
                          className="right num"
                          title={`${row.follow_up_sessions} completed follow-ups: ${row.follow_up_paid_lower} at ${formatRupees(INCENTIVE_RULES.followUpAmount)}, ${row.follow_up_paid_higher} at ${formatRupees(INCENTIVE_RULES.followUpHigherAmount)}`}
                        >
                          {formatRupees(row.follow_up_amount)}{" "}
                          <span className="muted">
                            ({row.follow_up_paid_lower} × {formatRupees(INCENTIVE_RULES.followUpAmount)}, {row.follow_up_paid_higher} ×{" "}
                            {formatRupees(INCENTIVE_RULES.followUpHigherAmount)})
                          </span>
                        </td>
                        <td className="right num">
                          {formatRupees(row.overtime_amount)} <span className="muted">({formatHours(row.overtime_hours)})</span>
                        </td>
                        <td
                          className="right num"
                          title={`${row.adjustment_items} corrections to follow-ups in months already closed`}
                        >
                          {row.adjustment_amount === 0 ? <span className="muted">—</span> : formatSignedRupees(row.adjustment_amount)}
                        </td>
                        <td className="right num">
                          <b>{formatRupees(row.total_amount)}</b>
                        </td>
                        <td className="right">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            aria-expanded={open}
                            onClick={() => setDetailsFor(open ? null : row.psychologist_id)}
                            disabled={loading}
                          >
                            Follow-ups
                          </button>{" "}
                          {!closed && (
                            <button type="button" className="btn btn-sm" onClick={() => setEditing(row)} disabled={loading}>
                              Overtime
                            </button>
                          )}
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={8}>
                            <FollowUpBreakdown psychologistId={row.psychologist_id} month={month} reloadKey={tick} />
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    );
                  })}
                </tbody>
                {table.length > 1 && (
                  <tfoot>
                    <tr>
                      <th scope="row">All psychologists</th>
                      <td className="num">{totals.sessions} sessions</td>
                      <td className="right num">{formatRupees(totals.base)}</td>
                      <td className="right num">{formatRupees(totals.followUp)}</td>
                      <td className="right num">
                        {formatRupees(totals.overtime)} <span className="muted">({formatHours(totals.overtimeHours)})</span>
                      </td>
                      <td className="right num">
                        {/* "—" only when no row has an adjustment: +50 and −50 net to ₹0, which is still an adjustment */}
                        {table.some((row) => row.adjustment_amount !== 0) ? formatSignedRupees(totals.adjustment) : "—"}
                      </td>
                      <td className="right num">
                        <b>{formatRupees(totals.total)}</b>
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </section>
      )}

      {editing && (
        <OvertimeDialog
          psychologistName={editing.name}
          month={month}
          entry={data.overtime[editing.psychologist_id] || null}
          onSave={(values) => saveOvertime(editing, values)}
          onClose={() => setEditing(null)}
        />
      )}

      {confirmClose && closable && (
        <ConfirmDialog title={`Close ${monthLabel(month)}?`} confirmLabel="Close month" onConfirm={closeMonth} onClose={() => setConfirmClose(false)}>
          <p>
            This saves the incentive breakdown and total of every psychologist for {monthLabel(month)} as final ({formatRupees(totals.total)} in
            total). Later session changes will not alter it: a later correction to a follow-up session is settled as an adjustment in the
            next open month. Overtime for this month can no longer be changed. A month can only be closed once, and
            months are closed in order.
          </p>
          <p>All sessions for this month must have their attendance recorded before the month can be closed. Months with Scheduled sessions cannot be finalized.</p>
        </ConfirmDialog>
      )}

      <Toast toast={toast} />
    </PsychologistShell>
  );
}

// Suspense: the month defaults to today's clinic month, which must be read at request time, not prerendered.
export default function IncentivesPage() {
  return (
    <Suspense fallback={null}>
      <IncentivesView />
    </Suspense>
  );
}
