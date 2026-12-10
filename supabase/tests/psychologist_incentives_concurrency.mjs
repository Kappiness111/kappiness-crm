// Kappiness CRM: two-session race tests for psychologist incentives (migration 20261207120000).
// Owner: Aswathy.
//
// RUN ONLY ON A DISPOSABLE POSTGRES DATABASE that already has the production path + 20261207120000 applied
// (a fresh local stack, a throwaway Supabase branch or a scratch server). NEVER ON THE LIVE PROJECT.
// It COMMITS fixtures (two sessions must see each other's committed rows) and redefines
// public.incentive_clinic_today() so 2027 months can be closed. Throw the database away afterwards.
//
// Refuses to start unless the database setting kappiness.test_env = 'disposable'
// (ALTER DATABASE ... SET kappiness.test_env = 'disposable') AND crm_staff_members is empty.
//
//   npm install --no-save pg
//   INCENTIVE_RACE_DB_URL=postgres://... node supabase/tests/psychologist_incentives_concurrency.mjs
//
// Each scenario holds one transaction open (session A) while session B starts a conflicting call, checks from a
// third session that B is WAITING on the month's advisory lock, then commits A and checks B's outcome:
//   R1 overtime save in progress, then close        -> close waits; the snapshot includes the overtime
//   R2 close in progress, then overtime save (RPC)  -> save waits, then is refused (closed); snapshot unaffected
//   R3 close in progress, then direct owner insert  -> the trigger waits, then refuses
//   R4 two closes of the same month                 -> the second waits (clinic-wide close lock), then "already closed"
// With INCENTIVE_RACE_NO_LOCK=1 the month lock is replaced by a no-op first (negative control): R2 must then FAIL,
// showing the test detects the race the lock prevents.

const url = process.env.INCENTIVE_RACE_DB_URL;
if (!url) {
  console.error("Set INCENTIVE_RACE_DB_URL to a DISPOSABLE database.");
  process.exit(2);
}
const { default: pg } = await import("pg");

const ADMIN = "00000000-0000-4000-b000-0000000000c1";
const PSYCH_USER = "00000000-0000-4000-b000-0000000000c2";
const PSYCH = "00000000-0000-4000-b100-0000000000c1";
const MONTH_LOCK_CLASS = 726001;
const CLOSE_LOCK = [726002, 0]; // clinic-wide: one close at a time, taken before the month lock

const connect = async (name) => {
  const c = new pg.Client({ connectionString: url, application_name: `incentive-race-${name}` });
  await c.connect();
  return c;
};
const asAdmin = async (c) => {
  await c.query("SET ROLE authenticated");
  await c.query("SELECT set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: ADMIN, role: "authenticated", email: "race-admin@test.invalid" }),
  ]);
};
const monthKey = (m) => {
  const [y, mo] = m.split("-").map(Number);
  return y * 12 + mo - 1;
};

let failures = 0;
const check = (ok, label, detail = "") => {
  if (ok) console.log(`ok   ${label}`);
  else {
    failures += 1;
    console.log(`FAIL ${label} ${detail}`);
  }
};

// True once session `pid` is waiting for the given advisory lock (default: the month lock of `month`).
async function waitUntilBlocked(monitor, pid, month, label, lock = [MONTH_LOCK_CLASS, monthKey(month)]) {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await monitor.query(
      `SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted AND locktype = 'advisory' AND classid = $2 AND objid = $3`,
      [pid, lock[0], lock[1]],
    );
    if (rows.length) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  check(false, `${label}: session B waits for advisory lock ${lock.join("/")} (${month})`, "(it never waited)");
  return false;
}

const settle = (promise) => promise.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));

const setup = await connect("setup");
const monitor = await connect("monitor");
const a = await connect("A");
const b = await connect("B");
try {
  const guard = await setup.query(
    "SELECT current_setting('kappiness.test_env', true) AS env, (SELECT count(*) FROM public.crm_staff_members)::int AS staff",
  );
  if (guard.rows[0].env !== "disposable" || guard.rows[0].staff !== 0) {
    throw new Error("Refusing to run: not a disposable database (kappiness.test_env / crm_staff_members).");
  }

  // Fixtures (committed): an admin, one psychologist, a fixed clinic "today" in June 2027.
  await setup.query(`
    CREATE OR REPLACE FUNCTION public.incentive_clinic_today() RETURNS date LANGUAGE sql STABLE SET search_path = ''
      AS $$ SELECT date '2027-06-15' $$;
    INSERT INTO auth.users (id, email, aud, role) VALUES
      ('${ADMIN}', 'race-admin@test.invalid', 'authenticated', 'authenticated'),
      ('${PSYCH_USER}', 'race-psych@test.invalid', 'authenticated', 'authenticated');
    INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES ('${ADMIN}', 'admin', true);
    INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES ('${PSYCH}', 'Race P', NULL, true, '${PSYCH_USER}');
  `);
  if (process.env.INCENTIVE_RACE_NO_LOCK === "1") {
    console.log("NEGATIVE CONTROL: month lock disabled");
    await setup.query(`CREATE OR REPLACE FUNCTION public._incentive_month_lock(p_month date) RETURNS void
      LANGUAGE sql VOLATILE SET search_path = '' AS $$ SELECT $$`);
  }
  await asAdmin(a);
  await asAdmin(b);
  const bPid = (await b.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const overtimeOf = async (month) =>
    (await setup.query("SELECT hours FROM public.psychologist_overtime_entries WHERE psychologist_id = $1 AND month = $2", [PSYCH, month])).rows[0]?.hours ?? null;
  const snapshotOvertime = async (month) =>
    (await setup.query("SELECT overtime_hours FROM public.psychologist_incentive_snapshots WHERE psychologist_id = $1 AND month = $2", [PSYCH, month])).rows[0]?.overtime_hours ?? null;

  // R1: overtime (A, uncommitted) then close (B).
  {
    const m = "2026-12-01";
    await a.query("BEGIN");
    await a.query("SELECT public.set_psychologist_overtime($1, $2, 3, 'race')", [PSYCH, m]);
    const closing = settle(b.query("SELECT public.close_incentive_month($1) AS n", [m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R1");
    await a.query("COMMIT");
    const res = await closing;
    check(waited && res.ok, "R1 close waits for the overtime save, then succeeds", res.ok ? "" : res.e.message);
    check(Number(await snapshotOvertime(m)) === 3, "R1 December snapshot includes the 3 h saved during the close", String(await snapshotOvertime(m)));
  }

  // R2: close (A, uncommitted) then overtime save via the RPC (B).
  {
    const m = "2027-01-01";
    await a.query("BEGIN");
    await a.query("SELECT public.close_incentive_month($1)", [m]);
    const saving = settle(b.query("SELECT public.set_psychologist_overtime($1, $2, 5, 'race')", [PSYCH, m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R2");
    await a.query("COMMIT");
    const res = await saving;
    check(waited && !res.ok && /month is closed/.test(res.e.message), "R2 overtime save waits for the close, then is refused",
      res.ok ? "(it succeeded)" : res.e.message);
    const stored = await overtimeOf(m);
    const snap = await snapshotOvertime(m);
    check(stored === null && Number(snap) === 0, "R2 no overtime row in closed January; snapshot 0 h", `row=${stored} snapshot=${snap}`);
  }

  // R3: close (A, uncommitted) then a direct insert by the owner (B as table owner, trigger path).
  {
    const m = "2027-02-01";
    await b.query("RESET ROLE");
    await a.query("BEGIN");
    await a.query("SELECT public.close_incentive_month($1)", [m]);
    const inserting = settle(b.query("INSERT INTO public.psychologist_overtime_entries (psychologist_id, month, hours) VALUES ($1, $2, 7)", [PSYCH, m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R3");
    await a.query("COMMIT");
    const res = await inserting;
    check(waited && !res.ok && /month is closed/.test(res.e.message), "R3 direct insert waits for the close, then the trigger refuses",
      res.ok ? "(it succeeded)" : res.e.message);
    await asAdmin(b);
  }

  // R4: two closes of the same month.
  {
    const m = "2027-03-01";
    await a.query("BEGIN");
    await a.query("SELECT public.close_incentive_month($1)", [m]);
    const second = settle(b.query("SELECT public.close_incentive_month($1)", [m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R4", CLOSE_LOCK);
    await a.query("COMMIT");
    const res = await second;
    check(waited && !res.ok && /already closed/.test(res.e.message), "R4 second close waits, then is refused as already closed",
      res.ok ? "(it succeeded)" : res.e.message);
    const n = (await setup.query("SELECT count(*)::int AS n FROM public.psychologist_incentive_snapshots WHERE month = $1", [m])).rows[0].n;
    check(n === 1, "R4 one snapshot row for March", String(n));
  }
} catch (e) {
  failures += 1;
  console.log("FAIL unexpected:", e.message);
} finally {
  for (const c of [a, b, monitor, setup]) await c.end().catch(() => {});
}
console.log(failures ? `${failures} failure(s)` : "psychologist_incentives_concurrency: all checks passed");
process.exit(failures ? 1 : 0);
