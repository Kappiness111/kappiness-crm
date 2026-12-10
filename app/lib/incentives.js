/* Psychologist incentives and the monthly goal: pure helpers (no Supabase), shared by the psychologist dashboard card,
   My profile and the admin Incentives page. Unit-tested in tests/incentives.test.mjs.

   The amounts are calculated in the database (migration 20261207120000, public.incentive_rates() and
   public.psychologist_incentive_months): closed months come from the frozen snapshot, open months live. These helpers
   only shape, add up and label those rows; they never recalculate an amount. INCENTIVE_RULES mirrors the database
   rates for labels and for months without a row (no activity = nothing earned).

   The scheme starts on 1 December 2026 (INCENTIVE_START_MONTH, the database's incentive_rates().scheme_start): earlier
   months never count, so every helper ignores rows before it. F5/F10 corrections for closed months come back as
   adjustments (f5_adjustment / f10_adjustment, +1 paid late, -1 reversed) in the first open month. */

export const CLINIC_TIME_ZONE = "Asia/Kolkata"; // public.clinic_timezone()

// First clinic month of the incentive scheme (public.incentive_rates().scheme_start).
export const INCENTIVE_START_MONTH = "2026-12-01";

export const INCENTIVE_RULES = Object.freeze({
  schemeStart: INCENTIVE_START_MONTH,
  goalSessions: 110,
  baseAmount: 5000,
  f5Amount: 50,
  f10Amount: 100,
  overtimeHourlyAmount: 250,
  maxOvertimeHours: 300,
});

const MONTH_KEY = /^(\d{4})-(\d{2})-01$/;

// "YYYY-MM-01" of the clinic month that contains `date` (the database's month boundary).
export function clinicMonthKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_TIME_ZONE, year: "numeric", month: "2-digit" }).formatToParts(date);
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  return `${year}-${month}-01`;
}

export function isMonthKey(value) {
  const match = MONTH_KEY.exec(String(value || ""));
  return Boolean(match) && Number(match[2]) >= 1 && Number(match[2]) <= 12;
}

// Month key `offset` months away ("2026-12-01", 1 -> "2027-01-01").
export function shiftMonth(key, offset) {
  const match = MONTH_KEY.exec(key);
  if (!match) throw new Error(`Not a month key: ${key}`);
  const index = Number(match[1]) * 12 + Number(match[2]) - 1 + offset;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

// "<input type=month>" value <-> month key.
export const monthInputValue = (key) => (isMonthKey(key) ? key.slice(0, 7) : "");
export const monthFromInput = (value) => (/^\d{4}-\d{2}$/.test(value || "") && isMonthKey(`${value}-01`) ? `${value}-01` : null);

// True for a month key on or after the scheme start (earlier months earn nothing and are never shown as earned).
export const isIncentiveMonth = (key) => isMonthKey(key) && key >= INCENTIVE_START_MONTH;

// Only the rows of scheme months.
export const schemeRows = (rows) => (rows || []).filter((row) => row && isIncentiveMonth(row.month));

export function monthLabel(key) {
  const match = MONTH_KEY.exec(key || "");
  if (!match) return "—";
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

// "₹5,000", "₹312.50", "₹0".
export function formatRupees(value) {
  const amount = Number(value) || 0;
  const whole = Number.isInteger(amount);
  return `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

// "+₹50", "−₹50", "₹0" (adjustments).
export function formatSignedRupees(value) {
  const amount = Number(value) || 0;
  if (amount > 0) return `+${formatRupees(amount)}`;
  if (amount < 0) return `−${formatRupees(-amount)}`;
  return formatRupees(0);
}

export function formatHours(value) {
  const hours = Number(value) || 0;
  return `${hours.toLocaleString("en-IN", { maximumFractionDigits: 2 })} h`;
}

const NUMBER_FIELDS = [
  "completed_sessions",
  "goal_sessions",
  "base_amount",
  "f5_clients",
  "f5_amount",
  "f10_clients",
  "f10_amount",
  "f5_adjustment",
  "f10_adjustment",
  "adjustment_amount",
  "overtime_hours",
  "overtime_amount",
  "total_amount",
];

// A month with nothing recorded: nothing earned.
export function emptyIncentiveMonth(psychologistId, month) {
  return {
    psychologist_id: psychologistId,
    month,
    completed_sessions: 0,
    goal_sessions: INCENTIVE_RULES.goalSessions,
    goal_met: false,
    base_amount: 0,
    f5_clients: 0,
    f5_amount: 0,
    f10_clients: 0,
    f10_amount: 0,
    f5_adjustment: 0,
    f10_adjustment: 0,
    adjustment_amount: 0,
    overtime_hours: 0,
    overtime_amount: 0,
    total_amount: 0,
    is_closed: false,
    closed_at: null,
    closed_by_name: null,
  };
}

// A psychologist_incentive_months row with numbers as numbers (PostgREST may send numeric as text).
export function normalizeIncentiveRow(row) {
  const out = { ...row };
  NUMBER_FIELDS.forEach((field) => {
    out[field] = Number(row[field]) || 0;
  });
  out.goal_sessions = out.goal_sessions || INCENTIVE_RULES.goalSessions;
  out.goal_met = row.goal_met === true;
  out.is_closed = row.is_closed === true;
  return out;
}

// Progress towards the monthly goal. percent is capped at 100; remaining never goes below 0.
export function goalProgress(completed, goal = INCENTIVE_RULES.goalSessions) {
  const done = Math.max(0, Number(completed) || 0);
  const target = Number(goal) > 0 ? Number(goal) : INCENTIVE_RULES.goalSessions;
  return {
    completed: done,
    goal: target,
    remaining: Math.max(0, target - done),
    percent: Math.min(100, Math.floor((done / target) * 100)),
    met: done >= target,
  };
}

const signed = (n) => (n > 0 ? `+${n}` : String(n));

/* The parts of a month's incentive, each shown separately, in display order: base, F5, F10, overtime, and an
   adjustment line only when the month settles F5/F10 corrections of earlier (closed) months. */
export function incentiveBreakdown(row) {
  const r = normalizeIncentiveRow(row);
  const lines = [
    {
      key: "base",
      label: "Base incentive",
      detail: r.goal_met ? `${r.goal_sessions}-session target reached` : `Reach ${r.goal_sessions} sessions to earn ${formatRupees(INCENTIVE_RULES.baseAmount)}`,
      amount: r.base_amount,
    },
    {
      key: "f5",
      label: "F5 incentive",
      detail: `${r.f5_clients} ${r.f5_clients === 1 ? "client" : "clients"} reached a 5th session × ${formatRupees(INCENTIVE_RULES.f5Amount)}`,
      amount: r.f5_amount,
    },
    {
      key: "f10",
      label: "F10 incentive",
      detail: `${r.f10_clients} ${r.f10_clients === 1 ? "client" : "clients"} reached a 10th session × ${formatRupees(INCENTIVE_RULES.f10Amount)}`,
      amount: r.f10_amount,
    },
    {
      key: "overtime",
      label: "Overtime incentive",
      detail: `${formatHours(r.overtime_hours)} × ${formatRupees(INCENTIVE_RULES.overtimeHourlyAmount)}`,
      amount: r.overtime_amount,
    },
  ];
  if (r.f5_adjustment !== 0 || r.f10_adjustment !== 0 || r.adjustment_amount !== 0) {
    const parts = [];
    if (r.f5_adjustment !== 0) parts.push(`F5 ${signed(r.f5_adjustment)}`);
    if (r.f10_adjustment !== 0) parts.push(`F10 ${signed(r.f10_adjustment)}`);
    lines.push({
      key: "adjustment",
      label: "Earlier-month adjustment",
      detail: `${parts.join(", ")}: corrections to sessions in months already closed`,
      amount: r.adjustment_amount,
    });
  }
  return lines;
}

// The row for `month` among a psychologist's rows, or an empty month (always empty before the scheme start).
export function monthRow(rows, psychologistId, month) {
  const found = schemeRows(rows).find((row) => row.month === month && (!psychologistId || row.psychologist_id === psychologistId));
  return found ? normalizeIncentiveRow(found) : emptyIncentiveMonth(psychologistId, month);
}

// Totals over a psychologist's months: finalised (closed months), pending (open months) and both together.
export function summarizeIncentives(rows) {
  return schemeRows(rows).map(normalizeIncentiveRow).reduce(
    (sum, row) => {
      if (row.is_closed) sum.finalised += row.total_amount;
      else sum.pending += row.total_amount;
      sum.total += row.total_amount;
      sum.base += row.base_amount;
      sum.f5 += row.f5_amount;
      sum.f10 += row.f10_amount;
      sum.overtime += row.overtime_amount;
      sum.adjustment += row.adjustment_amount;
      return sum;
    },
    { finalised: 0, pending: 0, total: 0, base: 0, f5: 0, f10: 0, overtime: 0, adjustment: 0 }
  );
}

/* Achievements, generated from a psychologist's monthly rows (closed months use their frozen snapshot). Each has a
   stable key, so the same achievement can never be listed twice:
     first-target        first month the 110-session target was reached
     target:<month>      every month the target was reached
     (only scheme months, from INCENTIVE_START_MONTH, count)
     f5-milestone        clients who reached a 5th session (first month, running count incl. adjustments)
     f10-milestone       clients who reached a 10th session (first month, running count)
     best-month          highest monthly completed-session count (earliest month on a tie) */
export function deriveAchievements(rows) {
  // One row per month (a closed snapshot wins over any other row for the same month).
  const byMonth = new Map();
  schemeRows(rows)
    .map(normalizeIncentiveRow)
    .forEach((row) => {
      const seen = byMonth.get(row.month);
      if (!seen || (row.is_closed && !seen.is_closed)) byMonth.set(row.month, row);
    });
  const months = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  const found = new Map();
  const add = (achievement) => {
    if (!found.has(achievement.key)) found.set(achievement.key, achievement);
  };

  const targetMonths = months.filter((row) => row.goal_met);
  if (targetMonths.length) {
    add({
      key: "first-target",
      title: `First ${targetMonths[0].goal_sessions}-session month`,
      detail: `Reached the monthly target for the first time in ${monthLabel(targetMonths[0].month)}.`,
      month: targetMonths[0].month,
    });
  }
  targetMonths.forEach((row) =>
    add({
      key: `target:${row.month}`,
      title: "Monthly target achieved",
      detail: `${row.completed_sessions} completed sessions in ${monthLabel(row.month)}.`,
      month: row.month,
    })
  );

  [
    ["f5", "f5_clients", "f5_adjustment", "F5 milestone", "a 5th session"],
    ["f10", "f10_clients", "f10_adjustment", "F10 milestone", "a 10th session"],
  ].forEach(([key, field, adjustmentField, title, what]) => {
    const earned = months.filter((row) => row[field] + Math.max(0, row[adjustmentField]) > 0);
    // Net clients paid (late payments add, reversals subtract); never shown below zero.
    const count = months.reduce((sum, row) => sum + row[field] + row[adjustmentField], 0);
    if (!earned.length || count <= 0) return;
    add({
      key: `${key}-milestone`,
      title,
      detail: `${count} ${count === 1 ? "client has" : "clients have"} reached ${what} with you, first in ${monthLabel(earned[0].month)}.`,
      month: earned[0].month,
      count,
    });
  });

  const best = months.reduce((top, row) => (row.completed_sessions > (top ? top.completed_sessions : 0) ? row : top), null);
  if (best) {
    add({
      key: "best-month",
      title: "Highest monthly session count",
      detail: `${best.completed_sessions} completed sessions in ${monthLabel(best.month)}.`,
      month: best.month,
      count: best.completed_sessions,
    });
  }
  return [...found.values()];
}

// Short indicators for one month on the dashboard card.
export function monthIndicators(row, allRows = []) {
  const r = normalizeIncentiveRow(row);
  if (!isIncentiveMonth(r.month)) return [];
  const others = schemeRows(allRows).map(normalizeIncentiveRow).filter((other) => other.month !== r.month);
  const previousBest = others.reduce((max, other) => Math.max(max, other.completed_sessions), 0);
  const out = [];
  if (r.goal_met) out.push({ key: "target", label: "Target reached", tone: "success" });
  if (r.f5_clients > 0) out.push({ key: "f5", label: `F5 × ${r.f5_clients}`, tone: "info" });
  if (r.f10_clients > 0) out.push({ key: "f10", label: `F10 × ${r.f10_clients}`, tone: "info" });
  if (r.completed_sessions > 0 && r.completed_sessions > previousBest && others.length > 0) {
    out.push({ key: "best", label: "Personal best", tone: "success" });
  }
  return out;
}

// Validates admin-entered overtime hours the way set_psychologist_overtime does. 0 removes the entry.
export function validateOvertimeHours(input) {
  const text = String(input ?? "").trim();
  if (text === "") return { ok: false, message: "Enter the overtime hours (0 removes them)." };
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { ok: false, message: "Enter hours as a number with up to two decimals, for example 2.5." };
  const hours = Number(text);
  if (hours > INCENTIVE_RULES.maxOvertimeHours) return { ok: false, message: `Overtime cannot be more than ${INCENTIVE_RULES.maxOvertimeHours} hours in a month.` };
  return { ok: true, hours };
}

/* Admin table for one month: every active psychologist plus anyone with a row (an inactive psychologist with
   activity), zero-filled, sorted by name. psychologists: [{ id, name, active }]. */
export function adminMonthRows(psychologists, rows, month) {
  const byId = new Map(
    schemeRows(rows).filter((row) => row.month === month).map((row) => [row.psychologist_id, normalizeIncentiveRow(row)])
  );
  const names = new Map((psychologists || []).map((p) => [p.id, p]));
  const ids = new Set([...(psychologists || []).filter((p) => p.active).map((p) => p.id), ...byId.keys()]);
  return [...ids]
    .map((id) => ({
      ...(byId.get(id) || emptyIncentiveMonth(id, month)),
      name: (names.get(id) && names.get(id).name) || "Psychologist",
      active: names.get(id) ? names.get(id).active !== false : false,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// A scheme month can be closed once it has ended (the database refuses otherwise; it also requires the order).
export function canCloseMonth(month, now = new Date()) {
  return isIncentiveMonth(month) && month < clinicMonthKey(now);
}
