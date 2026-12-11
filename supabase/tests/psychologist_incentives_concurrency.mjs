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
//   R5 session moved into month, then close         -> close waits, then refuses Scheduled session
//   R6 close in progress, then move session in      -> move waits, then is refused as closed
//   R7 close in progress, then insert Scheduled     -> insert waits, then is refused as closed
//   R8 opposite cross-month moves                  -> both take month locks chronologically; no deadlock
//   R9 session write before the scheme start       -> takes no incentive month lock
//   R10 reschedule_appointment to an earlier month -> requests the earlier month first (via the replacement trigger)
//   R11 Scheduled insert in progress, then close   -> close waits, then refuses; closes once attendance is recorded
//   R12 session-type correction in progress, then close -> close waits; the snapshot counts the corrected follow-up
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
const LEADS = [
  "00000000-0000-4000-c000-000000000101",
  "00000000-0000-4000-c000-000000000102",
  "00000000-0000-4000-c000-000000000103",
  "00000000-0000-4000-c000-000000000104",
  "00000000-0000-4000-c000-000000000105",
];
const APPOINTMENTS = [
  "00000000-0000-4000-d000-000000000101",
  "00000000-0000-4000-d000-000000000102",
  "00000000-0000-4000-d000-000000000103",
  "00000000-0000-4000-d000-000000000104",
];
const SESSIONS = [
  "00000000-0000-4000-d100-000000000101",
  "00000000-0000-4000-d100-000000000102",
  "00000000-0000-4000-d100-000000000103",
  "00000000-0000-4000-d100-000000000104",
];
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

// Whether session `pid` already HOLDS the month lock of `month` (or any incentive month lock).
async function holdsMonthLock(monitor, pid, month) {
  const { rows } = await monitor.query(
    `SELECT 1 FROM pg_locks WHERE pid = $1 AND granted AND locktype = 'advisory' AND classid = $2 AND objid = $3`,
    [pid, MONTH_LOCK_CLASS, monthKey(month)],
  );
  return rows.length > 0;
}
async function holdsAnyMonthLock(monitor, pid) {
  const { rows } = await monitor.query(
    `SELECT 1 FROM pg_locks WHERE pid = $1 AND granted AND locktype = 'advisory' AND classid = $2`,
    [pid, MONTH_LOCK_CLASS],
  );
  return rows.length > 0;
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

  // Fixtures (committed): an admin, one psychologist, and session rows for write/close races.
  await setup.query(`
    CREATE OR REPLACE FUNCTION public.incentive_clinic_today() RETURNS date LANGUAGE sql STABLE SET search_path = ''
      AS $$ SELECT date '2027-06-15' $$;
    INSERT INTO auth.users (id, email, aud, role) VALUES
      ('${ADMIN}', 'race-admin@test.invalid', 'authenticated', 'authenticated'),
      ('${PSYCH_USER}', 'race-psych@test.invalid', 'authenticated', 'authenticated');
    INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES ('${ADMIN}', 'admin', true);
    INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES ('${PSYCH}', 'Race P', NULL, true, '${PSYCH_USER}');
    INSERT INTO public.leads (id, full_name, phone, status, assigned_psychologist_id) VALUES
      ('${LEADS[0]}', 'Race client A', '+910000000101', 'Confirmed', '${PSYCH}'),
      ('${LEADS[1]}', 'Race client B', '+910000000102', 'Confirmed', '${PSYCH}'),
      ('${LEADS[2]}', 'Race client C', '+910000000103', 'Confirmed', '${PSYCH}'),
      ('${LEADS[3]}', 'Race client D', '+910000000104', 'Confirmed', '${PSYCH}'),
      ('${LEADS[4]}', 'Race client E', '+910000000105', 'Confirmed', '${PSYCH}');
    INSERT INTO public.appointments
      (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
    SELECT fixture.appointment_id, c.id, '${PSYCH}', 'Race test',
           fixture.starts_at, fixture.starts_at + interval '50 minutes',
           fixture.starts_at + interval '50 minutes', fixture.status
    FROM (VALUES
      ('${APPOINTMENTS[0]}'::uuid, '${LEADS[0]}'::uuid, timestamptz '2026-11-15 10:00:00+05:30', 'Scheduled'),
      ('${APPOINTMENTS[1]}'::uuid, '${LEADS[1]}'::uuid, timestamptz '2026-11-20 10:00:00+05:30', 'Completed'),
      ('${APPOINTMENTS[2]}'::uuid, '${LEADS[2]}'::uuid, timestamptz '2027-07-10 10:00:00+05:30', 'Completed'),
      ('${APPOINTMENTS[3]}'::uuid, '${LEADS[3]}'::uuid, timestamptz '2027-08-10 10:00:00+05:30', 'Completed')
    ) AS fixture(appointment_id, lead_id, starts_at, status)
    JOIN public.clients AS c ON c.lead_id = fixture.lead_id;
    INSERT INTO public.sessions
      (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
    SELECT fixture.session_id, a.id, a.client_id, a.psychologist_id, a.starts_at, a.ends_at, a.status, 'Regular'
    FROM (VALUES
      ('${SESSIONS[0]}'::uuid, '${APPOINTMENTS[0]}'::uuid),
      ('${SESSIONS[1]}'::uuid, '${APPOINTMENTS[1]}'::uuid),
      ('${SESSIONS[2]}'::uuid, '${APPOINTMENTS[2]}'::uuid),
      ('${SESSIONS[3]}'::uuid, '${APPOINTMENTS[3]}'::uuid)
    ) AS fixture(session_id, appointment_id)
    JOIN public.appointments AS a ON a.id = fixture.appointment_id;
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

  // Session-specific race cases exercise the BEFORE INSERT/UPDATE trigger on public.sessions.
  await a.query("RESET ROLE");
  await b.query("RESET ROLE");
  await setup.query(`CREATE OR REPLACE FUNCTION public.incentive_clinic_today() RETURNS date LANGUAGE sql STABLE SET search_path = ''
    AS $$ SELECT date '2027-08-15' $$;`);

  // R5: update first. Closing waits for the month lock, then detects the newly moved Scheduled session.
  {
    const m = "2027-04-01";
    const movedStart = "2027-04-15 10:00:00+05:30";
    await a.query("BEGIN");
    await a.query("UPDATE public.appointments SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
      [movedStart, APPOINTMENTS[0]]);
    await a.query("UPDATE public.sessions SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
      [movedStart, SESSIONS[0]]);
    const closing = settle(b.query("SELECT public.close_incentive_month($1)", [m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R5");
    await a.query("COMMIT");
    const res = await closing;
    check(waited && !res.ok && /attendance must be recorded/.test(res.e.message),
      "R5 close waits for the session move, then refuses the Scheduled session", res.ok ? "(it succeeded)" : res.e.message);
    await a.query("BEGIN");
    await a.query("UPDATE public.sessions SET status = 'Missed' WHERE id = $1", [SESSIONS[0]]);
    await a.query("UPDATE public.appointments SET status = 'Missed' WHERE id = $1", [APPOINTMENTS[0]]);
    await a.query("COMMIT");
    const closed = await a.query("SELECT public.close_incentive_month($1) AS n", [m]);
    check(Number(closed.rows[0].n) > 0, "R5 April closes after attendance is recorded");
    const deletion = await settle(setup.query("DELETE FROM public.sessions WHERE id = $1", [SESSIONS[0]]));
    check(!deletion.ok && /month is closed/.test(deletion.e.message),
      "R5 deleting a session from the closed month is refused", deletion.ok ? "(it succeeded)" : deletion.e.message);
  }

  // R6: close first. Moving a completed session into that month waits, then is rejected.
  {
    const m = "2027-05-01";
    await a.query("BEGIN");
    await a.query("SELECT public.close_incentive_month($1)", [m]);
    const moving = settle((async () => {
      await b.query("BEGIN");
      await b.query("UPDATE public.appointments SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
        ["2027-05-15 10:00:00+05:30", APPOINTMENTS[1]]);
      return b.query("UPDATE public.sessions SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
        ["2027-05-15 10:00:00+05:30", SESSIONS[1]]);
    })());
    const waited = await waitUntilBlocked(monitor, bPid, m, "R6");
    await a.query("COMMIT");
    const res = await moving;
    check(waited && !res.ok && /month is closed/.test(res.e.message),
      "R6 session move waits for close, then is rejected in the closed month", res.ok ? "(it succeeded)" : res.e.message);
    await b.query("ROLLBACK");
    const unchanged = await setup.query("SELECT starts_at FROM public.sessions WHERE id = $1", [SESSIONS[1]]);
    check(unchanged.rows[0].starts_at.toISOString().startsWith("2026-11-20"),
      "R6 rejected movement leaves the session at its original time", unchanged.rows[0].starts_at.toISOString());
  }

  // R7: insertion first reaches the month trigger while June is closing; it waits and is rejected afterward.
  {
    const m = "2027-06-01";
    const appointmentId = "00000000-0000-4000-d000-000000000105";
    const sessionId = "00000000-0000-4000-d100-000000000105";
    await a.query("BEGIN");
    await a.query("SELECT public.close_incentive_month($1)", [m]);
    const inserting = settle((async () => {
      await b.query("BEGIN");
      await b.query(
        `INSERT INTO public.appointments (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
         SELECT $1, c.id, $2, 'Race test', $3, $3::timestamptz + interval '50 minutes',
                $3::timestamptz + interval '50 minutes', 'Scheduled'
         FROM public.clients AS c WHERE c.lead_id = $4`,
        [appointmentId, PSYCH, "2027-06-15 10:00:00+05:30", LEADS[4]],
      );
      return b.query(
        `INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
         SELECT $1, a.id, a.client_id, a.psychologist_id, a.starts_at, a.ends_at, 'Scheduled', 'Regular'
         FROM public.appointments AS a WHERE a.id = $2`,
        [sessionId, appointmentId],
      );
    })());
    const waited = await waitUntilBlocked(monitor, bPid, m, "R7");
    await a.query("COMMIT");
    const res = await inserting;
    check(waited && !res.ok && /month is closed/.test(res.e.message),
      "R7 Scheduled insert waits for close, then is rejected", res.ok ? "(it succeeded)" : res.e.message);
    await b.query("ROLLBACK");
    const count = (await setup.query("SELECT count(*)::int AS n FROM public.sessions WHERE id = $1", [sessionId])).rows[0].n;
    check(count === 0, "R7 rejected insert leaves no session", String(count));
  }

  // R8: opposite-direction moves serialize on the chronological first month, without a deadlock.
  {
    await a.query("BEGIN");
    await a.query("UPDATE public.appointments SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
      ["2027-08-20 10:00:00+05:30", APPOINTMENTS[2]]);
    await a.query("UPDATE public.sessions SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
      ["2027-08-20 10:00:00+05:30", SESSIONS[2]]);
    const moving = settle((async () => {
      await b.query("BEGIN");
      await b.query("UPDATE public.appointments SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
        ["2027-07-20 10:00:00+05:30", APPOINTMENTS[3]]);
      return b.query("UPDATE public.sessions SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
        ["2027-07-20 10:00:00+05:30", SESSIONS[3]]);
    })());
    const waited = await waitUntilBlocked(monitor, bPid, "2027-07-01", "R8");
    await a.query("COMMIT");
    const res = await moving;
    check(waited && res.ok, "R8 cross-month moves wait on the chronological first month, then both finish",
      res.ok ? "" : res.e.message);
    await b.query("COMMIT");
    const moved = await setup.query("SELECT starts_at FROM public.sessions WHERE id = ANY($1::uuid[]) ORDER BY id", [SESSIONS.slice(2)]);
    check(moved.rows.length === 2, "R8 both cross-month session rows remain present", String(moved.rows.length));
  }

  const aPid = (await a.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;

  // R9: a session write that stays before the scheme start takes no incentive month lock.
  {
    await a.query("BEGIN");
    await a.query("UPDATE public.sessions SET starts_at = $1, ends_at = $1::timestamptz + interval '50 minutes' WHERE id = $2",
      ["2026-11-21 10:00:00+05:30", SESSIONS[1]]);
    const locked = await holdsAnyMonthLock(monitor, aPid);
    await a.query("ROLLBACK");
    check(!locked, "R9 pre-scheme session move takes no incentive month lock");
  }

  // R10: the real reschedule_appointment RPC, moving a session to an EARLIER month. The replacement-appointment trigger
  // must request the earlier month first: with September held elsewhere, the reschedule waits on September and holds no
  // October lock meanwhile (taking October first is the order that could deadlock against an opposite move).
  {
    const appointmentId = "00000000-0000-4000-d000-000000000106";
    const sessionId = "00000000-0000-4000-d100-000000000106";
    const sourceAt = "2027-10-12 10:00:00+05:30";
    const targetAt = "2027-09-14T04:30:00.000Z"; // 10:00 clinic time
    const [earlier, later] = ["2027-09-01", "2027-10-01"];
    await setup.query(
      `INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
       SELECT $1, d, time '08:00', time '20:00', true FROM generate_series(1, 7) AS d`,
      [PSYCH],
    );
    await setup.query(
      `INSERT INTO public.appointments (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
       SELECT $1, c.id, $2, 'Race test', $3, $3::timestamptz + interval '50 minutes', $3::timestamptz + interval '50 minutes', 'Scheduled'
       FROM public.clients AS c WHERE c.lead_id = $4`,
      [appointmentId, PSYCH, sourceAt, LEADS[4]],
    );
    await setup.query(
      `INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
       SELECT $1, a.id, a.client_id, a.psychologist_id, a.starts_at, a.ends_at, 'Scheduled', 'Regular'
       FROM public.appointments AS a WHERE a.id = $2`,
      [sessionId, appointmentId],
    );
    await asAdmin(a);
    await setup.query("BEGIN");
    await setup.query("SELECT public._incentive_month_lock($1)", [earlier]);
    const rescheduling = settle(a.query("SELECT public.reschedule_appointment($1, $2, NULL, 'Concurrency test')", [appointmentId, targetAt]));
    const waited = await waitUntilBlocked(monitor, aPid, earlier, "R10");
    const heldLater = await holdsMonthLock(monitor, aPid, later);
    await setup.query("COMMIT");
    const res = await rescheduling;
    check(waited && !heldLater && res.ok, "R10 reschedule to an earlier month requests the earlier month first",
      `waited=${waited} heldLaterFirst=${heldLater} result=${res.ok ? "ok" : res.e.message}`);
    const rows = (await setup.query(
      `SELECT a.status AS appointment_status, s.status AS session_status, s.starts_at
       FROM public.appointments AS a JOIN public.sessions AS s ON s.appointment_id = a.id
       WHERE a.rescheduled_from_id = $1`,
      [appointmentId],
    )).rows;
    const old = (await setup.query("SELECT status FROM public.sessions WHERE id = $1", [sessionId])).rows[0];
    check(rows.length === 1 && rows[0].appointment_status === "Scheduled" && rows[0].session_status === "Scheduled"
        && new Date(rows[0].starts_at).toISOString() === targetAt && old.status === "Cancelled",
      "R10 one Scheduled replacement in September; the October session is Cancelled",
      JSON.stringify({ rows, old }));
    await a.query("RESET ROLE");
  }

  // R11: a Scheduled session insert starts first; closing July waits for it, then refuses; July closes once resolved.
  {
    const m = "2027-07-01";
    const appointmentId = "00000000-0000-4000-d000-000000000107";
    const sessionId = "00000000-0000-4000-d100-000000000107";
    await a.query("BEGIN");
    await a.query(
      `INSERT INTO public.appointments (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
       SELECT $1, c.id, $2, 'Race test', $3, $3::timestamptz + interval '50 minutes', $3::timestamptz + interval '50 minutes', 'Scheduled'
       FROM public.clients AS c WHERE c.lead_id = $4`,
      [appointmentId, PSYCH, "2027-07-25 10:00:00+05:30", LEADS[4]],
    );
    await a.query(
      `INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
       SELECT $1, a.id, a.client_id, a.psychologist_id, a.starts_at, a.ends_at, 'Scheduled', 'Regular'
       FROM public.appointments AS a WHERE a.id = $2`,
      [sessionId, appointmentId],
    );
    const closing = settle(b.query("SELECT public.close_incentive_month($1)", [m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R11");
    await a.query("COMMIT");
    const res = await closing;
    check(waited && !res.ok && res.e.code === "P0001" && /attendance must be recorded/.test(res.e.message),
      "R11 close waits for the Scheduled insert, then refuses", res.ok ? "(it succeeded)" : res.e.message);
    const closings = (await setup.query("SELECT count(*)::int AS n FROM public.incentive_month_closings WHERE month = $1", [m])).rows[0].n;
    check(closings === 0, "R11 refused close wrote no closing", String(closings));
    await setup.query("UPDATE public.sessions SET status = 'Missed' WHERE id = $1", [sessionId]);
    await setup.query("UPDATE public.appointments SET status = 'Missed' WHERE id = $1", [appointmentId]);
    const closed = await settle(b.query("SELECT public.close_incentive_month($1) AS n", [m]));
    check(closed.ok, "R11 July closes once attendance is recorded", closed.ok ? "" : closed.e.message);
  }

  // R12: a session-type correction (Regular -> Follow-up) changes follow-up pay, so it takes the month lock too:
  // closing August waits for it, and the snapshot counts the corrected follow-up.
  {
    const m = "2027-08-01";
    const appointmentId = "00000000-0000-4000-d000-000000000108";
    const sessionId = "00000000-0000-4000-d100-000000000108";
    await setup.query(`CREATE OR REPLACE FUNCTION public.incentive_clinic_today() RETURNS date LANGUAGE sql STABLE SET search_path = ''
      AS $$ SELECT date '2027-09-15' $$;`);
    await setup.query(
      `INSERT INTO public.appointments (id, client_id, psychologist_id, service_type, starts_at, ends_at, blocked_until, status)
       SELECT $1, c.id, $2, 'Race test', $3, $3::timestamptz + interval '50 minutes', $3::timestamptz + interval '50 minutes', 'Completed'
       FROM public.clients AS c WHERE c.lead_id = $4`,
      [appointmentId, PSYCH, "2027-08-20 10:00:00+05:30", LEADS[4]],
    );
    await setup.query(
      `INSERT INTO public.sessions (id, appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type)
       SELECT $1, a.id, a.client_id, a.psychologist_id, a.starts_at, a.ends_at, 'Completed', 'Regular'
       FROM public.appointments AS a WHERE a.id = $2`,
      [sessionId, appointmentId],
    );
    // Earlier scenarios may leave August sessions without attendance; record it so only the race decides the close.
    await setup.query(
      `UPDATE public.sessions SET status = 'Missed' WHERE status = 'Scheduled'
       AND starts_at >= timestamptz '2027-08-01 00:00:00+05:30' AND starts_at < timestamptz '2027-09-01 00:00:00+05:30'`,
    );
    await setup.query("BEGIN");
    await setup.query("UPDATE public.sessions SET session_type = 'Follow-up' WHERE id = $1", [sessionId]);
    const closing = settle(b.query("SELECT public.close_incentive_month($1) AS n", [m]));
    const waited = await waitUntilBlocked(monitor, bPid, m, "R12");
    await setup.query("COMMIT");
    const res = await closing;
    check(waited && res.ok, "R12 close waits for the session-type correction, then succeeds", res.ok ? "" : res.e.message);
    const snap = (await setup.query(
      "SELECT follow_up_sessions FROM public.psychologist_incentive_snapshots WHERE psychologist_id = $1 AND month = $2",
      [PSYCH, m],
    )).rows[0];
    check(snap && snap.follow_up_sessions === 1, "R12 August snapshot counts the corrected follow-up", JSON.stringify(snap));
  }
} catch (e) {
  failures += 1;
  console.log("FAIL unexpected:", e.message);
} finally {
  for (const c of [a, b, monitor, setup]) await c.end().catch(() => {});
}
console.log(failures ? `${failures} failure(s)` : "psychologist_incentives_concurrency: all checks passed");
process.exit(failures ? 1 : 0);
