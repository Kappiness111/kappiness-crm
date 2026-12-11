"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import ConfirmDialog from "../components/ConfirmDialog";
import Toast from "../components/Toast";
import OvertimeDialog from "../components/incentives/OvertimeDialog";
import PsychologistShell from "../components/psychologists/PsychologistShell";
import StaffAccessNotice from "../components/scheduling/StaffAccessNotice";
import useStaffContext from "../components/scheduling/useStaffContext";
import { describeAppointmentError, isMissingBackend } from "../lib/appointmentsApi";
import {
  adminMonthRows,
  canCloseMonth,
  clinicMonthKey,
  formatHours,
  formatRupees,
  formatSignedRupees,
  goalProgress,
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
        console.error("Failed to load incentives:", error);
        if (!cancelled) {
          setData({
            key,
            rows: [],
            overtime: {},
            closing: null,
            missing: isMissingBackend(error),
            error: isMissingBackend(error)
              ? "Incentive tracking isn't set up yet (migration 20261207120000)."
              : describeAppointmentError(error, "Could not load the incentives."),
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
  const table = loading || data.error ? [] : adminMonthRows(psychologists, data.rows, month);
  const totals = table.reduce(
    (sum, row) => ({
      sessions: sum.sessions + row.completed_sessions,
      base: sum.base + row.base_amount,
      f5: sum.f5 + row.f5_amount,
      f10: sum.f10 + row.f10_amount,
      overtime: sum.overtime + row.overtime_amount,
      adjustment: sum.adjustment + row.adjustment_amount,
      total: sum.total + row.total_amount,
    }),
    { sessions: 0, base: 0, f5: 0, f10: 0, overtime: 0, adjustment: 0, total: 0 }
  );
  const closable = canCloseMonth(month) && !closed && !loading && !data.error;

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
                  : closed
                    ? `Closed${data.closing.closed_by_name ? ` by ${data.closing.closed_by_name}` : ""} on ${new Date(data.closing.closed_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. These figures are final.`
                    : canCloseMonth(month)
                      ? "Open: figures are live and change with sessions and overtime until the month is closed. Months are closed in order."
                      : "Current month: figures are live. It can be closed after the month ends."}
              </p>
            </div>
            {!closed && (
              <button type="button" className="btn btn-primary" disabled={!closable} onClick={() => setConfirmClose(true)}>
                Close month
              </button>
            )}
          </div>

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
                    <th scope="col" className="right">F5</th>
                    <th scope="col" className="right">F10</th>
                    <th scope="col" className="right">Overtime</th>
                    <th scope="col" className="right" title="F5/F10 corrections to sessions in months already closed">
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
                      <td colSpan={9} className="muted">
                        {loading ? "Loading…" : data.error ? "—" : "No psychologists to show for this month."}
                      </td>
                    </tr>
                  )}
                  {table.map((row) => {
                    const progress = goalProgress(row.completed_sessions, row.goal_sessions);
                    return (
                      <tr key={row.psychologist_id}>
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
                        <td className="right num" title={`${row.f5_clients} clients reached a 5th session`}>
                          {formatRupees(row.f5_amount)} <span className="muted">({row.f5_clients})</span>
                        </td>
                        <td className="right num" title={`${row.f10_clients} clients reached a 10th session`}>
                          {formatRupees(row.f10_amount)} <span className="muted">({row.f10_clients})</span>
                        </td>
                        <td className="right num">
                          {formatRupees(row.overtime_amount)} <span className="muted">({formatHours(row.overtime_hours)})</span>
                        </td>
                        <td
                          className="right num"
                          title={`F5 ${row.f5_adjustment}, F10 ${row.f10_adjustment}: corrections to sessions in months already closed`}
                        >
                          {row.adjustment_amount === 0 ? <span className="muted">—</span> : formatSignedRupees(row.adjustment_amount)}
                        </td>
                        <td className="right num">
                          <b>{formatRupees(row.total_amount)}</b>
                        </td>
                        <td className="right">
                          {!closed && (
                            <button type="button" className="btn btn-sm" onClick={() => setEditing(row)} disabled={loading}>
                              Overtime
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {table.length > 1 && (
                  <tfoot>
                    <tr>
                      <th scope="row">All psychologists</th>
                      <td className="num">{totals.sessions} sessions</td>
                      <td className="right num">{formatRupees(totals.base)}</td>
                      <td className="right num">{formatRupees(totals.f5)}</td>
                      <td className="right num">{formatRupees(totals.f10)}</td>
                      <td className="right num">{formatRupees(totals.overtime)}</td>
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

      {confirmClose && (
        <ConfirmDialog title={`Close ${monthLabel(month)}?`} confirmLabel="Close month" onConfirm={closeMonth} onClose={() => setConfirmClose(false)}>
          <p>
            This saves the incentive breakdown and total of every psychologist for {monthLabel(month)} as final ({formatRupees(totals.total)} in
            total). Later session changes will not alter it: a later correction to a client&apos;s 5th or 10th session is settled as an
            adjustment in the next open month. Overtime for this month can no longer be changed. A month can only be closed once, and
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
