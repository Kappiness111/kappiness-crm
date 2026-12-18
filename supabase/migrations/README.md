# Kappiness CRM database migrations

## Keep migration history in step with this folder

Verified 7 Dec 2026: every file in this folder is recorded in production's `supabase_migrations.schema_migrations`
under the same version, and production has no other versions. The Supabase GitHub check fails with
"Remote migration versions not found in local migrations directory" when the two differ.

- A migration run by hand in the SQL Editor is **not** recorded. Record it afterwards with its file's version:
  `supabase migration repair --status applied <version>`.
- A migration applied through a tool that stamps its own version (for example the Supabase MCP `apply_migration`)
  is recorded under the time it ran. Change that row's version to the file's version.

**Exceptions (18 Dec 2026), until the lead-status PR merges into `main`:**
- `20261216110000_lead_previous_client_follow_up_number.sql` (Task 1) is applied to production but not recorded
  there. Record it (without running it) just before that merge.
- `20261218140000_lead_follow_up_number_allow_zero.sql` is not applied yet. The merge applies and records it.

See "Lead statuses and follow-up number" at the end.

The older status table below is kept for history; it predates the 7 Dec repair.

## Migration status on the MAIN (production) project

Verified 13 Nov 2026 against production (read-only): schema objects and function fingerprints for every row.
"Recorded in history" means a row in `supabase_migrations.schema_migrations`.

| # | File | What it does | Applied to production | Recorded in history |
|---|------|--------------|-----------------------|---------------------|
| 1 | `202610240001_safe_lead_status_updates.sql` | `update_lead_with_history` RPC (first version; later replaced by `202611030002`) | Applied | **Yes** (already recorded) |
| 2 | `202611030001_crm_staff_membership_rls.sql` | `crm_staff_members` and the restrictive membership policies on leads / lead activities | Applied (by hand) | Not yet (pending repair) |
| 3 | `202611030002_lead_status_lost_and_psychologist.sql` | Lead statuses incl. Lost, Lost reason, `leads.assigned_psychologist_id`, current `update_lead_with_history` | Applied (by hand) | Not yet (pending repair) |
| 4 | `202611040001_clients_appointments_sessions.sql` | Clients, services, appointments, sessions, recommendations, blocked periods, RLS, workflow functions | Applied (by hand) | Not yet (pending repair) |
| 5 | `202611130001_remediate_role_helpers_and_availability.sql` | Membership-based `is_crm_staff()` / `is_crm_admin()`, `is_own_psychologist()`, availability lockdown, anon/TRUNCATE revokes | Applied (deployment `202611130003`) | Not yet (pending repair) |
| 6 | `202611130002_appointment_reminders.sql` | Phase 3 reminder tracking (see below) | Applied (deployment `202611130003`) | Not yet (pending repair) |
| — | `202611040002` … `202611040005` | Archived in `supabase/migrations_superseded/` (see its README) | **Never applied**: superseded / redundant; `040004` must never be applied | **No, never record them** |

`supabase/migrations/` contains exactly rows 1–6, the migrations that are live on production. The four
superseded files were moved out, unchanged, so the Supabase CLI cannot see them as pending. Recording rows 2–6 in
migration history (`supabase migration repair --status applied …`) is a separate step that needs review and
approval. Until it is done, **do not run `supabase db push`** against production: it would replay `202611030001`,
`202611030002` and `202611040001` (and re-create the insecure helper from `202611040001`).

The old atomic bundle is retired in `supabase/deploy/retired/` (it aborts if run), and
`scripts/build-deploy-bundle.mjs` no longer builds it.

History, for context: before deployment `202611130003`, live `is_crm_staff()` was the insecure version from
`202611040001`, because `202611040003`-`202611040005` and the bundle were never applied.

## What exists vs what was added (historical snapshot, 3–4 Nov 2026)

> Historical: this records the state of the live project on 3–4 Nov 2026, before `202611040001` was applied.
> All the tables listed below exist on production now; see the status table above for what is applied.

Verified in the live project at that time: `psychologists`, `psychologist_availability`, `leads`, `lead_activities`.
Missing at that time (PGRST205), and created by `202611040001_clients_appointments_sessions.sql`: `clients`,
`services`, `appointments`, `appointment_status_history`, `sessions`, `session_notes`, `session_status_history`,
`follow_up_recommendations`, `psychologist_availability_exceptions`.

```
leads 1───1 clients ───* appointments 1───1 sessions 1───1 session_notes
  │            │             │   │                │
  │            │             │   └─* appointment_status_history
  │            │             └─ rescheduled_from_id → appointments (old → new)
  │            └─* follow_up_recommendations ─→ sessions, appointments (when booked)
  └─ assigned_psychologist_id ─→ psychologists ←─ clients.primary_psychologist_id
                                      │            appointments.psychologist_id
                                      ├─* psychologist_availability (weekly, several per day)
                                      └─* psychologist_availability_exceptions (blocked periods)
services ─* appointments (duration + buffer copied at booking time)
```

## Rules enforced in the database

- **Lead workflow** (trigger `enforce_lead_workflow`):
  - Enquiry → Yet to Confirm / Lost
  - Yet to Confirm → Enquiry / Will Inform / Lost
  - Will Inform → Yet to Confirm / Confirmed / Lost
  - Confirmed and Lost are final.
  - Lost needs a reason.
  - Confirmed needs an active psychologist.
  - Only staff can change a status or an assignment.
- **Client conversion** (trigger `sync_client_from_lead`): a Confirmed lead with a psychologist gets exactly one client (`clients.lead_id` is UNIQUE). The lead and its history are untouched.
- **No overlapping bookings**: an `EXCLUDE` constraint on `(psychologist_id, [starts_at, ends_at + buffer))` for Scheduled and Confirmed rows. Concurrent bookings cannot both succeed. Cancelled and rescheduled rows no longer hold the time.
- **Booking** (`book_appointment`): the time must be in the future, inside an active weekly period (clinic timezone `Asia/Kolkata`, set in `clinic_timezone()`) and outside blocked periods. The length comes from the service. Staff can book any active psychologist. A psychologist can book only themselves and only their own clients.
- **Status changes** only happen through functions:
  - `confirm_appointment` (staff only)
  - `cancel_appointment` (reason required; the record and its time are kept)
  - `reschedule_appointment` (the original becomes Rescheduled and a new Scheduled appointment links back)
  - `record_attendance` (only after the start time; Completed or Missed, recording who and when; the session follows)

  Every change is written to `appointment_status_history`.
- **Blocked periods** (`add_availability_block`): refused while active appointments fall inside them. `availability_block_conflicts` lists them for the warning. Existing appointments are never changed.

## RLS summary

| Table | Staff | Psychologist | Anonymous |
|---|---|---|---|
| clients | read all, edit contact fields | read own and those booked with them | none |
| appointments | read all, edit notes | read own, edit notes | none |
| sessions, histories | read all | read own | none |
| session_notes | admins only | own sessions | none |
| follow_up_recommendations | read all | read own | none |
| availability, blocked periods | manage all | manage own | none |
| leads, lead_activities | read, create, update (no delete) | **no access** | none |

Leads and lead activities are protected by the RESTRICTIVE "Require active CRM staff membership" policies from
`202611030001_crm_staff_membership_rls.sql` and the RESTRICTIVE "block psychologist accounts" policies present on
production (both confirmed with read-only catalog queries on 13 Nov 2026).

**Who counts as staff and admin (production since deployment `202611130003`, i.e. `202611130001`):**

- **Staff** (`is_crm_staff()`): a signed-in user with an **active** row in `public.crm_staff_members`
  (`is_active = true`). Deactivating the row removes staff access immediately.
- **Admin** (`is_crm_admin()`): an active `crm_staff_members` row with `access_level = 'admin'`.
- **JWT role claims alone never grant CRM staff or admin access.** `app_metadata.role` (read by `crm_role()`) is
  ignored for authorization, and so is the absence of a psychologist profile; only the membership table counts.
- Psychologists are identified by `psychologists.auth_user_id` (`current_psychologist_id()`,
  `is_own_psychologist()`) and get only their own data.

Before `202611130001` the helpers from `202611040001` treated a JWT `admin`/`staff` role, or any signed-in user
without a psychologist profile, as staff. That is no longer the case.

## Phase 3: appointment reminder tracking (`202611130002_appointment_reminders.sql`)

Database tracking only. Nothing here sends email, SMS or WhatsApp.

### What it adds

| Object | Purpose |
|---|---|
| `appointment_reminder_settings` | Two rows: how long before the appointment reminder 1 and reminder 2 are due. Seeded with 24 hours and 2 hours (initial configuration, changeable). |
| `appointment_reminders` | Exactly two slots (`reminder_number` 1, 2; `UNIQUE (appointment_id, reminder_number)`) per follow-up appointment. Delivery status `Pending / Sent / Delivered / Failed / Cancelled`, client response `Confirmed / Wants to Reschedule / No Response`, who/when columns. |
| `appointment_reminder_events` | Append-only history of every reminder change (creation, delivery status, response, due time), with actor and note. |
| Triggers on `appointments` | `appointments_create_reminders` (after insert of an active follow-up) and `appointments_cancel_pending_reminders` (after a status change out of Scheduled/Confirmed). |
| RPCs | `record_reminder_delivery`, `record_reminder_response`, `update_reminder_due_at` (active staff), `set_reminder_offsets` (active admins). |

A **follow-up appointment** is an appointment with `recommendation_id` set. That is how `book_appointment` records a booking made from a follow-up recommendation, and `reschedule_appointment` copies it to the replacement.

### How it plugs into the existing workflow

`book_appointment`, `reschedule_appointment` and `cancel_appointment` are **not modified**. The triggers fire inside their transactions:

| Event | Reminders |
|---|---|
| Follow-up booked | Reminders 1 and 2 created, `Pending`, `due_at = starts_at - offset` (or `now()` if that moment has passed; reminder 2 never before reminder 1). |
| Rescheduled | Old appointment kept (`Rescheduled`). Its **Pending** reminders become `Cancelled`; Sent/Delivered/Failed ones and all history are untouched. The replacement gets exactly two new Pending reminders timed from its new start. The recommendation already points to the replacement (`reschedule_appointment`). |
| Cancelled | Pending reminders become `Cancelled` (the cancellation reason is in the event note). Everything else is kept. |
| Completed / Missed | Pending reminders become `Cancelled` (they can no longer be useful). |
| Any failure | Booking, reschedule and reminder creation share one transaction: no orphan appointment or reminder. If reminder timing is not configured, the follow-up booking itself fails. |

Delivery status rules, enforced by a trigger for every writer (service_role and the table owner included):
`Pending → Sent | Delivered | Failed | Cancelled`, `Sent → Delivered | Failed`, `Failed → Sent (retry) | Delivered | Cancelled`; `Delivered` and `Cancelled` are final. A client response needs a `Sent` or `Delivered` reminder. Reminder rows and events cannot be deleted; events cannot be edited.

### Access

| | Active staff | Active admin | Psychologist, non-member, inactive staff, JWT-only "admin" | anon |
|---|---|---|---|---|
| Read reminders, events, settings | yes | yes | no (0 rows) | no privileges |
| Record delivery / response, move a pending reminder | via RPC | via RPC | refused (42501) | refused |
| Change offsets | no | via RPC | refused | refused |
| Direct INSERT/UPDATE/DELETE | no | no | no | no |

Access is decided **directly from an active `crm_staff_members` row** (admin: `access_level = 'admin'`). It does not use `is_crm_staff()` / `is_crm_admin()`. Reminder tracking does not depend on the state of is_crm_staff() (insecure before deployment 202611130003, membership-based since).

### Dependencies and application order

1. Requires `202611030001` (crm_staff_members) and `202611040001` (appointments, recommendations, workflow functions, `current_actor_name`). Both are live.
2. Independent of the superseded `202611040002`-`202611040005` and of the `is_crm_staff()` remediation (`202611130001`). The remediation still goes first: it closes the hole that lets any signed-in non-psychologist book, cancel and reschedule appointments, and those actions drive the reminder triggers. The production package below runs them in that order, in one transaction.
3. The migration checks its assumptions before changing anything: tables and columns, the exact appointment status vocabulary, the three workflow functions, that `book_appointment` stores `p_recommendation_id`, that `reschedule_appointment` copies `old_appt.recommendation_id`, and no FORCE RLS. Any mismatch aborts it.
4. On production, apply **only** through the package in "Production deployment 202611130003" below, **not** with `supabase db push` (see the status note above). On its own, the file is safe to re-run. A backfill creates reminders for active, future follow-up appointments that already exist; the audit found 0 recommendations on live, so the expected result is 0.

### Rollback considerations

- **Stop the behaviour, keep the history (preferred):** `DROP TRIGGER appointments_create_reminders ON public.appointments; DROP TRIGGER appointments_cancel_pending_reminders ON public.appointments;`. Booking, rescheduling and cancelling then work exactly as before.
- **Remove everything:** the full statement list is in the header of the migration. It drops `appointment_reminders` and `appointment_reminder_events`, so **reminder history is lost**. Only do this before the data matters, or export it first.
- Nothing in the existing schema is altered, so no rollback step touches appointments, sessions or recommendations.

### Tests

`supabase/tests/appointment_reminders_test.sql`: one transaction ending in ROLLBACK. It needs `SET kappiness.test_env = 'disposable'` and an empty `crm_staff_members`, like the other suites.

It covers: two reminders per follow-up (and none for regular bookings), duplicate prevention, delivery status updates (including retry, final states and validation), client responses with history, moving a pending reminder, reschedule (old pending cancelled, exactly two new, old history byte-for-byte unchanged, recommendation repointed, a refused second reschedule changes nothing), cancellation (pending only), completion, unauthorised users (anon, non-member, spoofed JWT admin, inactive staff, psychologist; direct writes refused; even the owner cannot delete history), no orphans after failed bookings or reschedules (overlap, outside hours, missing timing configuration), and configurable timing.

Run it on a **disposable** database only (the hosted test project was retired on 13 Nov 2026), as part of the production path in `supabase/test-bootstrap/README.md` (steps 1-12; it runs all four suites). Minimal reminder-only variant (without `202611130001`, so no temporary staff login is needed):

```sh
psql "$TEST_DB_URL" --no-psqlrc -v ON_ERROR_STOP=1 \
  -c "SET kappiness.test_env = 'disposable'" \
  -f supabase/test-bootstrap/01_baseline_from_snapshot.sql \
  -f supabase/migrations/202611030001_crm_staff_membership_rls.sql \
  -f supabase/test-bootstrap/03_live_state_delta.sql \
  -f supabase/test-bootstrap/04_verify_bootstrap.sql \
  -f supabase/migrations/202611030002_lead_status_lost_and_psychologist.sql \
  -f supabase/migrations/202611040001_clients_appointments_sessions.sql \
  -f supabase/migrations/202611130002_appointment_reminders.sql \
  -f supabase/tests/appointment_reminders_test.sql
```

## Production deployment 202611130003 (security remediation + reminder tracking)

Direct deployment to the MAIN project, without `kappiness-crm-test`, as decided on 13 Nov 2026 (the hosted test project was retired on 13 Nov 2026).

**Status: executed on the MAIN project on 13 Nov 2026.** Do not run it again; its preflight refuses a second run.

Reported by the operator who ran it in the SQL Editor:
- preflight report: 32/32 rows `ok = true`;
- deployment: completed successfully;
- post-deployment report: 41 checks verified;
- behaviour check: "Success. No rows returned";
- all four active staff accounts have admin access;
- psychologist and non-staff login tests passed.

Independently confirmed afterwards with read-only catalog queries on production (13 Nov 2026):
- function fingerprints `is_crm_staff()` `118729f2…`, `is_crm_admin()` `ffeeb94c…` and `is_own_psychologist(uuid)`
  `09629c62…` (the `202611130001` versions), and `update_lead_with_history` still `2dc29d7e…` (unchanged);
- the restrictive `availability_require_staff_or_owner` policy is present;
- the three reminder tables exist with RLS enabled and `authenticated` SELECT only, and the triggers
  `appointments_create_reminders` / `appointments_cancel_pending_reminders` are present on `appointments`;
- migration history still contains only `202610240001` (recording `202611030001`-`202611130002` is a separate,
  pending step).

Not independently re-checked: the four admin memberships (they come from the operator's report and post-deployment
check E1).

The sections below are kept as the record of how the package was built, rehearsed and run.

### Package (`supabase/deploy/`)

| Step | File | Effect |
|---|---|---|
| 1 | `202611130003_01_preflight_report.sql` | Read-only `SELECT`. 32 checks as a table. Every row must be `ok = true`. |
| 2 | `202611130003_02_production_deploy.sql` | **The deployment.** One transaction: strict preflight → content fingerprint of the 15 existing tables → `202611130001` → **admin access for the 4 active staff members** (`parts/202611130003_admin_assignment.sql`) → `202611130002` → behaviour checks → strict post-checks and unchanged content → `COMMIT`. Any failure rolls everything back. |
| 3 | `202611130003_03_postdeploy_report.sql` | Read-only `SELECT`. 41 checks as a table. Also safe over the read-only MCP connection. |
| 4 | `202611130003_04_behaviour_check.sql` | Simulated logins (anon, stranger, staff, psychologist); ends in `ROLLBACK`. Only meaningful on the fully deployed state. |
| — | `202611130003_ROLLBACK_reference.sql` | Handwritten rollback options. Everything is commented out, so running it unedited does nothing. |

Files 1–4 are **generated** from `supabase/migrations/202611130001_*.sql`, `202611130002_*.sql` and `supabase/deploy/parts/202611130003_*.sql` by `node scripts/build-production-deploy.mjs`. `--check` confirms they are current. Never edit them by hand. The old atomic bundle is retired (`deploy/retired/202611040005_atomic_bundle.sql`, aborts if run): it would replay `202611030002` and `202611040001`.

### What the preflight pins (aborts on any difference)

- md5 fingerprints of 15 functions. Four were read from production in the audit (`is_crm_staff`, `is_crm_admin`, `update_lead_with_history`, `enforce_lead_workflow`), and those four match the repository exactly. The other eleven come from the repository: the booking, reschedule, cancel, confirm and attendance functions plus their helpers and triggers.
- The exact sets of public tables, triggers and `psychologist_availability` policies; the appointment status vocabulary; the appointment columns the reminders use.
- No FORCE RLS; `postgres` owns the tables read by definer functions; running as `postgres`.
- **Exactly 4** active staff memberships (all of them become admin), and **0** accounts that would lose staff access.
- `crm_staff_members` has exactly the columns `access_level, created_at, created_by, is_active, user_id`, and its CHECK allows only `staff`/`admin`. Row 18 shows the current access levels (expected `active staff=4`).
- Nothing from this deployment exists yet, and migration history does not contain `202611130001`/`2`. A second run is therefore refused.

### Run it in the Supabase SQL Editor (MAIN project)

1. Dashboard → the MAIN Kappiness CRM project (confirm the project ref in the URL) → **SQL Editor** → **New query**.
2. Paste the whole of `202611130003_01_preflight_report.sql` → **Run**. Every row must show `ok = true` (failing rows sort first). If any row fails, **stop** and review.
3. Choose a quiet time. Open a **new query**, paste the **whole** of `202611130003_02_production_deploy.sql`, make sure nothing is selected, and press **Run**. Confirm the prompt about destructive operations (`DROP POLICY IF EXISTS`, `REVOKE`).
   - Success: "Success. No rows returned".
   - Any red error (`PREFLIGHT FAILED`, `POST-DEPLOYMENT CHECK FAILED`, `BEHAVIOUR FAIL`, lock timeout, ...): **nothing was committed**. Re-run step 2 to confirm, then investigate. A `lock_timeout` only means app traffic held a lock; retry at a quieter moment.
4. New query: `202611130003_03_postdeploy_report.sql` → Run → all 41 rows `ok = true` (E1: `active=4 admin=4 not_admin=0`).
5. New query: `202611130003_04_behaviour_check.sql` → Run → "Success. No rows returned".
6. App smoke test with real logins:
   - Staff: leads, clients, booking, reschedule, cancel, confirm, attendance.
   - Psychologist: own availability (add/edit/delete), own clients, session update.
   - An account with no membership sees nothing.
7. Only after this succeeds, decide on migration history. Record the hand-applied and new versions **without running them**: `supabase migration repair --status applied 202611030001 202611030002 202611040001 202611130001 202611130002`. `202611040002`-`202611040005` are **not** recorded: they were moved to `supabase/migrations_superseded/` instead, so `db push` can never see them. Until the repair is done and reviewed, never use `supabase db push`.

### Rehearsal (local, 13 Nov 2026)

Done in a disposable in-memory PostgreSQL 17 (PGlite), with a stand-in for Supabase's `auth` schema and API roles. The schema was rebuilt as production is today: bootstrap, then `202611030002` and `202611040001` stand-alone, availability policy names aligned to the audited live names, and production-shaped data (4 active staff, 2 psychologists). Results:

- The unaligned bootstrap was rejected by the preflight (policy names): drift detection works.
- Aligned: preflight 32/32, deploy committed, post-deploy 41/41, behaviour check passed (X5: 4 active admins pass; inactive members, psychologist and JWT-only admin refused), content of the 15 existing tables unchanged apart from the 4 access levels.
- A second deploy was refused by the preflight; nothing changed.
- A failure injected just before `COMMIT` (after every part had run) left the state identical to before (preflight 32/32 again; all 4 memberships back to `staff`).
- A pre-existing future follow-up got its 2 reminders from the backfill.
- On the deployed state: `role_helpers_test`, `scheduling_access_test` and `appointment_reminders_test` pass. `lead_workflow_test` failed at T0 at the time because it still asserted the `202611040004` lead function. It was rewritten on 13 Nov 2026 to pin the production behaviour (`202611030002` function, five-event limit) and now passes on the production path.
- Rollback options A, B, C and D each ran cleanly against a deployed copy. Option F (reverse the admin assignment) fails safely unedited, demotes exactly the listed ids, and refuses if any listed id does not match.
- Admin assignment negative tests: 3 or 5 active memberships → preflight row 11 fails and nothing changes. The admin step's own guard also aborts when run without the preflight. An unrelated change to a psychologist or to an inactive membership during the deployment → content check fails → everything rolled back. An inactive membership stays inactive and `staff`.

Not rehearsed: the real Supabase SQL Editor and the real `auth` implementation. Steps 2 and 4–5 are the checks for those on production.

### Admin access decision (13 Nov 2026)

All **4 active staff members** become admins (`crm_staff_members.access_level = 'admin'`) inside the deployment transaction (PART 2). Only that column of active rows changes. The deployment proves it before `COMMIT`: it compares a before/after content fingerprint of all 15 existing tables, masking only active `access_level`.

What admin allows, given the membership-based `is_crm_admin()`:
- Reading **and writing** the clinical session notes of **every** session (`session_notes_read`, `update_session`).
- Changing reminder timing (`set_reminder_offsets`).

To reverse it for some or all members, use option F in `deploy/202611130003_ROLLBACK_reference.sql`.

## 20261204120000_session_records_and_case_sheets.sql (Aavani, 4 Dec 2026): APPLIED to production 2026-12-06 (SQL Editor; postdeploy checks ok)

Session records: keeps the reason when a psychologist records "no follow-up required", makes **Mark as missed**
staff-only in `record_attendance`, and adds PDF case sheets on client profiles (`client_case_sheets`, private
Storage bucket `case-sheets`, PDF only, 10 MB). Reviewers: Sariga (follow-up decision, attendance), Aswathy (case
sheets, Storage policies).

Apply by hand in the SQL Editor, in this order (do **not** use `supabase db push`, see above):

1. `supabase/deploy/20261204120000_01_preflight_report.sql`: read-only; every row must be `ok = true`.
2. `supabase/migrations/20261204120000_session_records_and_case_sheets.sql`: one transaction. It stops and changes
   nothing if either replaced function or the CHECK differs from the version it was written against.
3. `supabase/deploy/20261204120000_03_postdeploy_report.sql`: read-only; every row must be `ok = true`.

Rollback: `supabase/deploy/20261204120000_ROLLBACK_reference.sql` (read its notes first).

Tested on a disposable pglite database with Supabase auth/storage stubs: the full production path replayed, then
this migration, then `supabase/tests/session_records_test.sql` (passes; it fails when any of the three rules is
removed) and the five existing suites (all still pass). Not tested against real Supabase Storage: the bucket
settings and `storage.objects` policies follow the documented Supabase schema.

## 20261204130000_incentive_targets.sql (APPLIED to production 2026-12-06, SQL Editor; postdeploy checks ok)

Adds `public.incentive_targets`, one row per psychologist with `period` (week | month | quarter, default month),
`sessions_target` (1–1000), an optional note, and who changed it and when (set by a trigger). No existing objects change.

- RLS: admins (`is_crm_admin()`) read and write all targets. A psychologist reads only their own
  (`current_psychologist_id()`). Other staff see nothing.
- Completed sessions are not stored. The app counts `Completed` appointments in the current period.
- Apply after 20261204120000 (it does not depend on it). The guard refuses to run if the table already exists.
- Test: `supabase/tests/incentive_targets_test.sql` (disposable DB only; ends in ROLLBACK).
- Rollback: `DROP TABLE public.incentive_targets; DROP FUNCTION public._touch_incentive_target();`

## 20261204140000_lead_direct_confirm.sql (APPLIED to production 2026-12-04, SQL Editor; postcheck md5 6825deee… ok)

Lets a **New Lead** or **Contacted** lead move straight to **Confirmed** (the clinic asked to confirm and book in one
step from the lead drawer). Only the two `allowed` lists in `public.enforce_lead_workflow()` change. Confirmed still needs
an active psychologist, the closed statuses stay final, and only CRM staff can change a status.

- Guard: refuses to run unless the function's source md5 (line endings ignored) is `7c9f820ac5dd11e57e6b4a11b2785a6b`.
  New md5: `6825deee78111b9c4536dfa9cea23ce6`.
- Tests updated to the new rule: `lead_status_workflow_test.sql` (28 allowed / 28 forbidden transitions) and
  `client_management_day24_test.sql` (T0 fingerprint; T3i now uses a Lost Lead).
- Ship together with the app change in `app/lib/leads.js` (STATUS_TRANSITIONS). Until this is applied, confirming a
  New Lead or Contacted lead from the app is refused by the database.
- Rollback: re-create the function from `20261123161850_lead_status_workflow_eight_statuses.sql`.

## 20261204150000_reminders_for_every_appointment.sql (APPLIED to production 2026-12-06, SQL Editor; postdeploy checks ok)

Every booked (Scheduled / Confirmed) appointment gets two reminders: **1 day before** and **1 hour before**. Before this,
only follow-up appointments got them, and the second one was 2 hours before.
- `_create_appointment_reminders(uuid)` covers every active appointment. A non follow-up appointment that has already
  started gets none instead of an error.
- The `appointments_create_reminders` trigger no longer requires `recommendation_id`.
- Reminder 2 offset changes from 2 hours to 1 hour. Existing reminders keep their times.
- Backfill: upcoming active appointments without reminders get them.
- Guard: function md5 `3ec357e3761af94026e65c33b7b37472` (line endings ignored) and the old trigger condition.
- Test updated: `appointment_reminders_test.sql` T1 (a regular booking now gets reminders 1 and 2).

## 20261206120000_follow_up_decision_reason_via_no_further_session.sql (APPLIED to production 2026-12-06; postcheck ok)

Fixes a clash between 20261204120000 (Aavani) and 202612040006 (Sariga). 20261204120000 made
`record_session_follow_up_decision` require a reason for "No follow-up required". Sariga's
`record_session_no_further_session` calls that function without details, so it was refused. This puts the "No" branch
back to how it was (details cleared). The reason now lives only in `no_follow_up_reason`, and the app saves it through
`record_session_no_further_session`.
- Guard: function md5 `bf711daeb8425667b6849354b9029079` (line endings ignored).
- Test updated: `session_records_test.sql` T2.
- Apply order on production was: Sariga's 202612040001–0006 and 20261205120000, then Aavani's 20261204120000–150000,
  then this. A fresh database replayed strictly by file name trips the `record_attendance` guard in 20261205120000;
  replay in the order above.

## 20261211184322_psychologist_incentives.sql (Aswathy): APPLIED to production 2026-12-11 18:43 UTC

Production migration history: version `20261211184322`, name `20261212100000_psychologist_incentives` (the file's
earlier proposed name; its header and database comments still say `20261212100000`). The file is exactly what production
ran (checked against `supabase migration fetch --remote`); do not edit it, fix forward with a new migration.
- Rules (one place: `incentive_rates()`): from 1 Dec 2026, 110 completed sessions in a clinic month earn Rs 5,000 once;
  per client-psychologist pair, completed follow-ups 6-10 earn Rs 50 each and from the 11th Rs 100 each (replacing the
  Rs 50); overtime Rs 250/hour, entered by an admin (`set_psychologist_overtime`).
- Month closing (`close_incentive_month`, admin only, in order, refused while Scheduled sessions remain) freezes
  snapshots. A per-session follow-up ledger stops double payment; corrections to closed months are settled as adjustments
  in the next open month. Views are security_invoker: admins see all, a psychologist only their own.
- Adds two triggers: `sessions_incentive_month_guard` and `zzz_appointments_incentive_reschedule_guard` (month locks,
  closed-month rules). No appointment or attendance permission changes: psychologists still mark their own sessions
  attended.
- Tests (disposable Postgres only): `psychologist_incentives_test.sql`, `psychologist_incentives_concurrency.mjs` (R1-R12),
  `psychologist_attendance_permissions_test.sql`.
- `proposed/20261206120000_follow_up_lifecycle_m2_part1.sql` pins the exact `sessions` / `appointments` trigger lists in
  its self-check, so it must be updated for the two triggers above before it can be applied.

## Lead statuses and follow-up number: 20261216110000, 20261216120000, 20261218140000

Three migrations, run in this order on production and on a fresh database (here file-name order is production
order):

| Version | File | Author | Production |
|---------|------|--------|------------|
| `20261216110000` | `lead_previous_client_follow_up_number.sql` (Task 1) | Aswathy | Applied by hand in the SQL Editor on 18 Dec 2026. **Not in migration history yet** |
| `20261216120000` | `lead_statuses_will_inform_previous_client.sql` | Aavani | Applied on 18 Dec 2026 when PR #47 merged; recorded as `20261216120000` |
| `20261218140000` | `lead_follow_up_number_allow_zero.sql` | Aswathy | Not applied: runs once, through the normal pipeline (Supabase GitHub integration), when the PR merges into `main` |

- **Task 1** adds the `Previous Client` status, `leads.follow_up_number` (`leads_follow_up_number_range` 0–999 and
  `leads_previous_client_follow_up_number`: required while Previous Client), the `leads_follow_up_fields` trigger (the
  number is set or changed only in Previous Client and kept when the lead moves on; a New Lead created by a signed-in
  user needs its next follow-up date), `list_leads_by_date` and an index on `created_at`. It was written as
  `20261216120000` (texts inside its SQL still say so) and filed as `20261216110000` so that it runs before Aavani's
  file, as on production; only its header comments changed. **Never run it on production again** (its guard refuses
  anyway). Its header's ROLLBACK is for the database before `20261216120000` and must not be used on production.
- **Aavani's file** (unchanged from `main`) sets the eight statuses used by the app: New Lead, Will Inform, Interested,
  Yet to Confirm, Previous Client, Confirmed, Not Interested, Lost Lead (Contacted renamed Will Inform, Awaiting
  Confirmation renamed Yet to Confirm, Follow-up Required removed; existing leads are moved). It replaces
  `enforce_lead_workflow` (the transition table the app copies in `app/lib/leads.js`) and `update_lead_with_history`,
  adds a second follow-up number check `leads_follow_up_number_check` (1–999), puts `appointments` in the realtime
  publication and sets Individual counselling to 60 minutes (gap stays 10). With Task 1 already in place it keeps Task
  1's column, checks, trigger and RPC. Its version of `update_lead_with_history` does not give Task 1's own message for
  a Previous Client without a number; the CHECK refuses it (23514) and the app checks first ("Enter how many follow-ups
  this previous client has taken.").
- **20261218140000** drops only `leads_follow_up_number_check`, so 0 is allowed again (0–999 from Task 1's check). It
  is one guarded statement: it refuses to run unless the 0–999 check and the Previous Client check exist with their
  exact definitions, no other constraint mentions `follow_up_number`, and the 1–999 check has its exact definition;
  if the 1–999 check is already gone it changes nothing. Afterwards it checks that every other constraint and trigger
  on `leads` is unchanged. Rollback (only while no lead has 0) is in its header.

Production before `20261218140000` (checked read-only on 18 Dec 2026): all three follow-up number checks present
exactly as the guard expects; every `follow_up_number` NULL; no lead in an old status.

**Just before the PR merges into `main`**, record Task 1 in production's history without running it. This is a
separate, approved step, run from a checkout of the PR branch with the Supabase CLI linked to the production project:

1. Check the link: `supabase/.temp/project-ref` and `npx supabase@latest projects list` show the production project.
2. `npx supabase@latest migration list`: `20261216110000` and `20261218140000` are local only; nothing is remote only.
3. `npx supabase@latest migration repair --status applied 20261216110000` (writes the history row; runs no SQL).
4. `migration list` again: only `20261218140000` is local only. Undo, if needed:
   `npx supabase@latest migration repair --status reverted 20261216110000`.
5. Merge the PR. The integration applies `20261218140000` only. Check read-only afterwards that
   `leads_follow_up_number_check` is gone and that both `20261216110000` and `20261218140000` are in the history.

If the PR merged without step 3, the integration would try to run Task 1: its guard refuses (nothing changes) and the
deployment fails until the repair is done. Never use `supabase db push` or `--include-all` for any of this.

Tests (disposable Postgres only): `supabase/tests/lead_management_task1_test.sql`,
`supabase/tests/lead_follow_up_number_allow_zero_test.sql`, `supabase/tests/lead_status_workflow_test.sql`;
frontend `tests/lead-follow-up-number.test.mjs`, `tests/lead-status-rules.test.mjs`, `tests/lead-closed-reasons.test.mjs`.

## Late arrival: 20261218150000

`20261218150000_late_arrival_shift.sql` (Task 3, Aswathy) moved here from `supabase/proposed/` on 19 Dec 2026,
unchanged byte for byte (its header still says "PROPOSED, NOT APPLIED"; that line predates the move). **Not applied
yet**: the Supabase GitHub integration applies it on the next deployment from `main`, after `20261218140000`.

It adds two columns to `session_checklists` (`late_shift_minutes`, `late_shift_applied_at`, with the pair check
`session_checklists_late_shift_pair`) and the function `apply_late_arrival_shift(uuid)` (SECURITY DEFINER, execute
for `authenticated` only). No existing function, trigger, policy or appointment column changes, and no row changes
until staff use the "Arrived" button. It needs only objects from earlier migrations: `_assert_slot_available`,
`_can_manage_psychologist`, `_log_client_activity`, `clinic_timezone`, `current_actor_name` (202611040001),
`_follow_up_slot_lock` (202611210003), `follow_ups` (202611210002), `session_checklists` (202611210004) and
`appointment_reminders` (202611130002). Until it is applied the app records arrivals as before and moves nothing.

Check read-only afterwards: both versions are in the history, `apply_late_arrival_shift(uuid)` exists and the two
columns are on `session_checklists`. Rollback (only before any shift was applied) is in the file's header.

Tests (disposable Postgres only): `supabase/tests/late_arrival_shift_test.sql`; frontend `tests/late-arrival.test.mjs`.
