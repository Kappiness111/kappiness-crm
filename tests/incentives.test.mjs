// Psychologist incentives (app/lib/incentives.js): clinic month boundaries, goal progress, breakdown, totals,
// achievements, overtime validation and the admin month table. The amounts themselves are calculated in the
// database and tested in supabase/tests/psychologist_incentives_test.sql.
// Run: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INCENTIVE_RULES,
  INCENTIVE_START_MONTH,
  adminMonthRows,
  canCloseMonth,
  closeMonthButton,
  clinicMonthKey,
  clinicMonthRange,
  deriveAchievements,
  emptyIncentiveMonth,
  followUpAmountFor,
  formatRupees,
  formatSignedRupees,
  goalProgress,
  groupFollowUpItems,
  incentiveBreakdown,
  isIncentiveMonth,
  monthFromInput,
  monthIndicators,
  monthLabel,
  monthRow,
  normalizeIncentiveRow,
  schemeRows,
  shiftMonth,
  summarizeIncentives,
  validateOvertimeHours,
} from "../app/lib/incentives.js";

const row = (month, fields = {}) => ({ ...emptyIncentiveMonth("p1", month), ...fields });

test("rules match the agreed incentive structure", () => {
  assert.deepEqual(
    { ...INCENTIVE_RULES },
    {
      schemeStart: "2026-12-01",
      goalSessions: 110,
      baseAmount: 5000,
      followUpPaidFrom: 6,
      followUpAmount: 50,
      followUpHigherFrom: 11,
      followUpHigherAmount: 100,
      overtimeHourlyAmount: 250,
      maxOvertimeHours: 300,
    }
  );
});

test("follow-up rates per client: 1-5 nothing, 6-10 Rs 50, 11 onward Rs 100 (replacing the Rs 50)", () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(followUpAmountFor), [0, 0, 0, 0, 0]);
  assert.deepEqual([6, 7, 8, 9, 10].map(followUpAmountFor), [50, 50, 50, 50, 50]);
  assert.deepEqual([11, 12, 25].map(followUpAmountFor), [100, 100, 100]);
  for (const bad of [0, -1, null, undefined, "x", 5.5]) assert.equal(followUpAmountFor(bad), 0, String(bad));
  // 12 follow-ups with one psychologist: 5 x 50 + 2 x 100 = 450 (the confirmed example).
  const twelve = Array.from({ length: 12 }, (_, i) => followUpAmountFor(i + 1)).reduce((a, b) => a + b, 0);
  assert.equal(twelve, 450);
});

test("clinic month follows Asia/Kolkata, not UTC or the browser", () => {
  // 31 Oct 23:30 IST = 18:00 UTC -> October; 1 Nov 00:15 IST = 31 Oct 18:45 UTC -> November.
  assert.equal(clinicMonthKey(new Date("2026-10-31T18:00:00Z")), "2026-10-01");
  assert.equal(clinicMonthKey(new Date("2026-10-31T18:45:00Z")), "2026-11-01");
  assert.equal(clinicMonthKey(new Date("2026-12-31T18:29:59Z")), "2026-12-01");
  assert.equal(clinicMonthKey(new Date("2026-12-31T18:30:00Z")), "2027-01-01");
});

test("clinic month range (the 110-session goal's month on every progress screen) uses IST boundaries", () => {
  // 1 Jan 2027 00:10 IST, still 31 Dec in UTC: January, 31 days, all of them left.
  const jan = clinicMonthRange(new Date("2026-12-31T18:40:00Z"));
  assert.equal(jan.key, "2027-01-01");
  assert.equal(jan.label, "January 2027");
  assert.equal(jan.start.toISOString(), "2026-12-31T18:30:00.000Z");
  assert.equal(jan.end.toISOString(), "2027-01-31T18:30:00.000Z");
  assert.deepEqual([jan.totalDays, jan.daysLeft], [31, 31]);
  // 28 Feb 23:00 IST: the last day of February, 1 day left.
  const feb = clinicMonthRange(new Date("2027-02-28T17:30:00Z"));
  assert.deepEqual([feb.key, feb.totalDays, feb.daysLeft], ["2027-02-01", 28, 1]);
});

test("month keys shift across years and parse from <input type=month>", () => {
  assert.equal(shiftMonth("2026-12-01", 1), "2027-01-01");
  assert.equal(shiftMonth("2027-01-01", -1), "2026-12-01");
  assert.equal(shiftMonth("2026-03-01", -15), "2024-12-01");
  assert.equal(monthFromInput("2026-11"), "2026-11-01");
  assert.equal(monthFromInput("2026-13"), null);
  assert.equal(monthFromInput(""), null);
  assert.equal(monthLabel("2026-11-01"), "November 2026");
});

test("goal progress: 109 short, 110 met, more stays capped at 100%", () => {
  assert.deepEqual(goalProgress(109), { completed: 109, goal: 110, remaining: 1, percent: 99, met: false });
  assert.deepEqual(goalProgress(110), { completed: 110, goal: 110, remaining: 0, percent: 100, met: true });
  assert.deepEqual(goalProgress(140), { completed: 140, goal: 110, remaining: 0, percent: 100, met: true });
  assert.equal(goalProgress(0).percent, 0);
  assert.equal(goalProgress(null).remaining, 110);
});

test("breakdown lists base, follow-ups and overtime separately from the database amounts", () => {
  const lines = incentiveBreakdown(
    row("2027-03-01", {
      completed_sessions: "112",
      goal_met: true,
      base_amount: "5000.00",
      follow_up_sessions: 14,
      follow_up_paid_lower: 5,
      follow_up_paid_higher: 2,
      follow_up_amount: "450.00",
      overtime_hours: "2.50",
      overtime_amount: "625.00",
      total_amount: "6075.00",
    })
  );
  assert.deepEqual(lines.map((l) => [l.key, l.amount]), [["base", 5000], ["follow-up", 450], ["overtime", 625]]);
  assert.match(lines[0].detail, /110-session target reached/);
  assert.equal(lines[1].detail, "5 × ₹50 + 2 × ₹100 (14 completed follow-ups)");
  assert.match(lines[2].detail, /2\.5 h × ₹250/);
  // Nothing paid yet: says from which follow-up payment starts.
  const none = incentiveBreakdown(row("2027-03-01", { follow_up_sessions: 1 }));
  assert.match(none[1].detail, /^1 completed follow-up; paid from each client's 6th follow-up with you$/);
  assert.match(none[0].detail, /Reach 110 sessions to earn ₹5,000/);
});

test("formatRupees uses Indian grouping and shows paise only when needed", () => {
  assert.equal(formatRupees(5000), "₹5,000");
  assert.equal(formatRupees("312.5"), "₹312.50");
  assert.equal(formatRupees(150000), "₹1,50,000");
  assert.equal(formatRupees(null), "₹0");
});

test("summaries separate finalised (closed) and pending (open) months", () => {
  const rows = [
    row("2027-01-01", { is_closed: true, base_amount: 5000, overtime_amount: 625, total_amount: 5625 }),
    row("2027-02-01", { is_closed: true, follow_up_amount: 50, total_amount: 50 }),
    row("2027-03-01", { follow_up_amount: 150, total_amount: 150 }),
  ];
  assert.deepEqual(summarizeIncentives(rows), { finalised: 5675, pending: 150, total: 5825, base: 5000, followUp: 200, overtime: 625, adjustment: 0 });
  assert.deepEqual(summarizeIncentives([]), { finalised: 0, pending: 0, total: 0, base: 0, followUp: 0, overtime: 0, adjustment: 0 });
});

test("monthRow returns the matching month or an empty one", () => {
  const rows = [row("2027-03-01", { completed_sessions: 7 })];
  assert.equal(monthRow(rows, "p1", "2027-03-01").completed_sessions, 7);
  assert.deepEqual(monthRow(rows, "p1", "2027-04-01"), emptyIncentiveMonth("p1", "2027-04-01"));
  assert.equal(monthRow(rows, "p2", "2027-03-01").completed_sessions, 0);
});

test("achievements: first target, each target month, follow-up incentives and best month, never duplicated", () => {
  const rows = [
    row("2027-03-01", { completed_sessions: 115, goal_met: true, follow_up_paid_lower: 1, follow_up_paid_higher: 1 }),
    row("2026-12-01", { completed_sessions: 40, follow_up_paid_lower: 2 }),
    row("2027-01-01", { completed_sessions: 110, goal_met: true, follow_up_paid_lower: 1 }),
    row("2027-02-01", { completed_sessions: 115 }),
    // The same month twice (e.g. a snapshot and a stale live row) must not double anything.
    row("2027-01-01", { completed_sessions: 110, goal_met: true, follow_up_paid_lower: 1 }),
  ];
  const list = deriveAchievements(rows);
  const keys = list.map((a) => a.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(keys, ["first-target", "target:2027-01-01", "target:2027-03-01", "follow-up-incentive", "follow-up-higher", "best-month"]);
  assert.equal(list[0].month, "2027-01-01");
  assert.equal(list.find((a) => a.key === "follow-up-incentive").month, "2026-12-01");
  assert.equal(list.find((a) => a.key === "follow-up-incentive").count, 5);
  assert.equal(list.find((a) => a.key === "follow-up-higher").month, "2027-03-01");
  assert.equal(list.find((a) => a.key === "follow-up-higher").count, 1);
  // Tie on the highest count: the earliest month keeps it.
  assert.equal(list.find((a) => a.key === "best-month").month, "2027-02-01");
  assert.deepEqual(deriveAchievements([]), []);
  assert.deepEqual(deriveAchievements([row("2027-03-01")]), []);
});

test("month indicators show target, paid follow-ups and a new personal best", () => {
  const all = [
    row("2027-02-01", { completed_sessions: 90 }),
    row("2027-03-01", { completed_sessions: 111, goal_met: true, follow_up_paid_lower: 2, follow_up_paid_higher: 1 }),
  ];
  assert.deepEqual(monthIndicators(all[1], all).map((i) => i.key), ["target", "follow-ups", "best"]);
  assert.equal(monthIndicators(all[1], all)[1].label, "Paid follow-ups × 3");
  assert.deepEqual(monthIndicators(row("2027-04-01", { completed_sessions: 5 }), all).map((i) => i.key), []);
  // A first month of activity is not called a personal best.
  assert.deepEqual(monthIndicators(row("2027-04-01", { completed_sessions: 5 }), []).map((i) => i.key), []);
});

test("overtime hours are validated like the database (0 removes, max 300, two decimals)", () => {
  assert.deepEqual(validateOvertimeHours("2.5"), { ok: true, hours: 2.5 });
  assert.deepEqual(validateOvertimeHours(" 0 "), { ok: true, hours: 0 });
  assert.deepEqual(validateOvertimeHours("300"), { ok: true, hours: 300 });
  for (const bad of ["", "-1", "abc", "1.255", "300.01", "1e2"]) {
    assert.equal(validateOvertimeHours(bad).ok, false, bad);
  }
  // Overtime amount at Rs 250/hour (computed in the database; the rate here is the same).
  assert.equal(2.5 * INCENTIVE_RULES.overtimeHourlyAmount, 625);
});

test("admin month table: active psychologists zero-filled, inactive ones only with activity", () => {
  const psychologists = [
    { id: "p2", name: "Bina", active: true },
    { id: "p1", name: "Asha", active: true },
    { id: "p3", name: "Chitra", active: false },
    { id: "p4", name: "Devi", active: false },
  ];
  const rows = [
    { ...row("2027-03-01", { completed_sessions: 12, total_amount: "50.00" }), psychologist_id: "p2" },
    { ...row("2027-03-01", { completed_sessions: 3 }), psychologist_id: "p3" },
    { ...row("2027-02-01", { completed_sessions: 99 }), psychologist_id: "p1" },
  ];
  const table = adminMonthRows(psychologists, rows, "2027-03-01");
  assert.deepEqual(table.map((r) => [r.name, r.completed_sessions, r.total_amount]), [["Asha", 0, 0], ["Bina", 12, 50], ["Chitra", 3, 0]]);
});

test("a scheme month can be closed only after it has ended (clinic time)", () => {
  const now = new Date("2027-02-07T06:00:00Z");
  assert.equal(canCloseMonth("2027-01-01", now), true);
  assert.equal(canCloseMonth("2027-02-01", now), false);
  assert.equal(canCloseMonth("2027-03-01", now), false);
  // 1 Jan 00:10 IST: December has just ended in the clinic, although it is still 31 Dec in UTC.
  assert.equal(canCloseMonth("2026-12-01", new Date("2026-12-31T18:40:00Z")), true);
  assert.equal(canCloseMonth("2026-12-01", new Date("2026-12-31T18:20:00Z")), false);
  // Before the scheme start nothing can be closed, however long ago it ended.
  assert.equal(canCloseMonth("2026-11-01", new Date("2026-12-07T06:00:00Z")), false);
  assert.equal(canCloseMonth("bad", now), false);
});


test("Close month button: hidden when tracking isn't set up or the month is closed, enabled only when closable", () => {
  const now = new Date("2027-02-07T06:00:00Z"); // February in the clinic: January has ended
  assert.equal(closeMonthButton({ month: "2027-01-01", now }), "enabled");
  // Incentive backend missing (migration not applied): never offered, even for an ended month.
  assert.equal(closeMonthButton({ month: "2027-01-01", missing: true, now }), "hidden");
  assert.equal(closeMonthButton({ month: "2027-01-01", missing: true, failed: true, now }), "hidden");
  assert.equal(closeMonthButton({ month: "2027-01-01", closed: true, now }), "hidden");
  // Shown but disabled: loading, a real load failure, the current month, a future month, a pre-scheme month.
  assert.equal(closeMonthButton({ month: "2027-01-01", loading: true, now }), "disabled");
  assert.equal(closeMonthButton({ month: "2027-01-01", failed: true, now }), "disabled");
  assert.equal(closeMonthButton({ month: "2027-02-01", now }), "disabled");
  assert.equal(closeMonthButton({ month: "2027-03-01", now }), "disabled");
  assert.equal(closeMonthButton({ month: "2026-11-01", now }), "disabled");
});

test("scheme start 1 December 2026: earlier months never count or show as earned", () => {
  assert.equal(INCENTIVE_START_MONTH, "2026-12-01");
  assert.equal(isIncentiveMonth("2026-11-01"), false);
  assert.equal(isIncentiveMonth("2026-12-01"), true);
  assert.equal(isIncentiveMonth("2027-01-01"), true);
  assert.equal(isIncentiveMonth("bad"), false);
  const rows = [
    row("2026-10-01", { is_closed: true, completed_sessions: 120, goal_met: true, base_amount: 5000, follow_up_paid_lower: 4, follow_up_amount: 200, total_amount: 5200 }),
    row("2026-11-01", { completed_sessions: 130, goal_met: true, base_amount: 5000, follow_up_paid_higher: 1, follow_up_amount: 100, total_amount: 5100 }),
    row("2026-12-01", { completed_sessions: 20, follow_up_paid_lower: 1, follow_up_amount: 50, total_amount: 50 }),
  ];
  assert.deepEqual(schemeRows(rows).map((r) => r.month), ["2026-12-01"]);
  // Totals: only December.
  assert.equal(summarizeIncentives(rows).total, 50);
  assert.equal(summarizeIncentives(rows).base, 0);
  // Achievements: no target month, 1 paid follow-up (December only), no Rs 100 one, best month = December with 20.
  const list = deriveAchievements(rows);
  assert.deepEqual(list.map((a) => a.key), ["follow-up-incentive", "best-month"]);
  assert.equal(list[0].count, 1);
  assert.equal(list[1].count, 20);
  // monthRow / indicators / admin table ignore pre-scheme rows.
  assert.deepEqual(monthRow(rows, "p1", "2026-11-01"), emptyIncentiveMonth("p1", "2026-11-01"));
  assert.deepEqual(monthIndicators(rows[1], rows), []);
  assert.deepEqual(monthIndicators(rows[2], rows).map((i) => i.key), ["follow-ups"]);
  assert.deepEqual(adminMonthRows([{ id: "p1", name: "Asha", active: true }], rows, "2026-11-01").map((r) => r.total_amount), [0]);
});

test("corrections to closed months appear as their own signed adjustment line and in the totals", () => {
  const plain = incentiveBreakdown(row("2027-01-01", { follow_up_paid_lower: 1, follow_up_amount: 50, total_amount: 50 }));
  assert.equal(plain.some((l) => l.key === "adjustment"), false);
  const lines = incentiveBreakdown(
    row("2027-01-01", { follow_up_paid_lower: 1, follow_up_amount: "50.00", adjustment_items: 2, adjustment_amount: "-50.00", total_amount: "0.00" })
  );
  const adj = lines.find((l) => l.key === "adjustment");
  assert.equal(adj.amount, -50);
  assert.equal(adj.detail, "2 corrections to follow-ups in months already closed");
  // +50 and -50 net to Rs 0, which is still shown (there were corrections).
  assert.equal(incentiveBreakdown(row("2027-01-01", { adjustment_items: 2 })).some((l) => l.key === "adjustment"), true);
  assert.equal(formatSignedRupees(50), "+₹50");
  assert.equal(formatSignedRupees("-50.00"), "−₹50");
  assert.equal(formatSignedRupees(0), "₹0");
  const totals = summarizeIncentives([
    row("2026-12-01", { is_closed: true, follow_up_amount: 100, total_amount: 100 }),
    row("2027-01-01", { adjustment_items: 1, adjustment_amount: -50, overtime_amount: 250, total_amount: 200 }),
  ]);
  assert.deepEqual([totals.total, totals.followUp, totals.adjustment, totals.pending], [300, 100, -50, 200]);
});

test("follow-up detail per client: rates, corrections and latest number; highest amount first", () => {
  const items = [
    { client_id: "c1", client_name: "Asha", follow_up_number: 6, amount: "50.00", is_adjustment: false },
    { client_id: "c1", client_name: "Asha", follow_up_number: 11, amount: "100.00", is_adjustment: false },
    { client_id: "c2", client_name: "Bina", follow_up_number: 7, amount: "50.00", is_adjustment: false },
    { client_id: "c2", client_name: "Bina", follow_up_number: 5, amount: "-50.00", is_adjustment: true },
    { client_id: "c3", client_name: null, follow_up_number: 12, amount: "50.00", is_adjustment: true },
  ];
  assert.deepEqual(
    groupFollowUpItems(items).map((c) => [c.name, c.lower, c.higher, c.amount, c.adjustment, c.adjustmentItems, c.lastNumber]),
    [
      ["Asha", 1, 1, 150, 0, 0, 11],
      ["Client", 0, 0, 0, 50, 1, 12],
      ["Bina", 1, 0, 50, -50, 1, 7],
    ]
  );
  assert.deepEqual(groupFollowUpItems([]), []);
  assert.deepEqual(groupFollowUpItems(null), []);
});

test("normalizeIncentiveRow turns numeric text into numbers and keeps flags strict", () => {
  const r = normalizeIncentiveRow({ month: "2027-03-01", total_amount: "12.50", goal_met: "true", is_closed: true });
  assert.equal(r.total_amount, 12.5);
  assert.equal(r.goal_met, false);
  assert.equal(r.is_closed, true);
  assert.equal(r.goal_sessions, 110);
});
