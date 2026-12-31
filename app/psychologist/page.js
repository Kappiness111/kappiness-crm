"use client";

import { useRouter } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "../../utils/supabase/client";
import SessionWorkspace from "../components/psychologist-dashboard/SessionWorkspace";
import IncentiveChip from "../components/incentives/IncentiveChip";
import IncentiveProgressCard from "../components/incentives/IncentiveProgressCard";
import { HelpButton, PSYCHOLOGIST_STEP_SECTION, PSYCHOLOGIST_TOPICS } from "../components/help/CrmGuide";
import PsychologistCalendar from "../components/psychologist-dashboard/PsychologistCalendar";
import PsychologistOverview from "../components/psychologist-dashboard/PsychologistOverview";
import NotificationCenter from "../components/notifications/NotificationCenter";
import styles from "../components/psychologist-dashboard/dashboard.module.css";
import followUpStyles from "../components/followups/followups.module.css";
import useIsNarrow from "../components/psychologist-dashboard/useIsNarrow";
import AppShell from "../components/AppShell";
import Icon from "../components/Icon";
import Toast from "../components/Toast";
import ClientDetails from "../components/clients/ClientDetails";
import ClientList from "../components/clients/ClientList";
import AvailabilityManager from "../components/scheduling/AvailabilityManager";
import FollowUpSessionsPanel from "../components/followups/FollowUpSessionsPanel";
import FollowUpsList from "../components/followups/FollowUpsList";
import SessionDecisionQueue from "../components/followups/SessionDecisionQueue";
import SessionsPanel from "../components/sessions/SessionsPanel";
import MyIncentives from "../components/incentives/MyIncentives";
import SessionsToolbar, { DEFAULT_SESSION_FILTERS } from "../components/sessions/SessionsToolbar";
import { PSYCHOLOGIST_NAV } from "../lib/navigation";
import { addDays, addMonthsClamped, dateKey, followUpHoldItem, getVisibleRange, startOfDay } from "../lib/calendar";
import useAppointmentChanges from "../lib/useAppointmentChanges";
import { listFollowUpCalendarEntries } from "../lib/followUpsApi";
import { describeError } from "../lib/psychologists";
import { getPsychologist, getPsychologistByAuthUser, listAvailability } from "../lib/psychologistsApi";
import { fetchAppointments, normalizeAppointment } from "../lib/psychologistAppointments";
import { getStaffName } from "../lib/staff";

// Preview mode exists only in `npm run dev` (never in a production build). It lets staff or admins review
// this screen without being a psychologist. It does not bypass any permission: data still loads through
// the signed-in user's normal access rules, so writes are refused by the database.
//   /psychologist?preview=1        empty preview (no psychologist data)
//   /psychologist?as=<profile id>  preview as an existing psychologist profile the user is allowed to read
const PREVIEW_ENABLED = process.env.NODE_ENV !== "production";

const SECTION_TITLES = Object.fromEntries(PSYCHOLOGIST_NAV.map((item) => [item.id, item.label]));
const SECTIONS = PSYCHOLOGIST_NAV.map((item) => item.id);

function PsychologistDashboard() {
  const router = useRouter();
  const narrow = useIsNarrow();

  const [now, setNow] = useState(() => new Date());
  const [section, setSection] = useState("dashboard");
  const [clientId, setClientId] = useState(null); // client profile open in "My clients"
  const [followUpFocus, setFollowUpFocus] = useState(null); // follow-up to open in "Follow-ups"
  const [recordFocus, setRecordFocus] = useState(null); // follow-up record (follow_ups.id) to open in "Follow-ups"
  const [followUpRecordsView, setFollowUpRecordsView] = useState("today");
  const [followUpRecordsDate, setFollowUpRecordsDate] = useState("");
  const [followUpDecisionsView, setFollowUpDecisionsView] = useState("today");
  const [showAllRecommendations, setShowAllRecommendations] = useState(false);
  // Sessions section filters (day heading, range, kind). The My day cards open it on today with a kind.
  const [sessionFilters, setSessionFilters] = useState(() => ({ ...DEFAULT_SESSION_FILTERS, day: dateKey(new Date()) }));
  const [sessionStatusCounts, setSessionStatusCounts] = useState({});
  const [decisionFocus, setDecisionFocus] = useState(null); // session whose follow-up decision opens in "Follow-ups"
  const [loggingOut, setLoggingOut] = useState(false);

  // auth + profile: { status: "loading" | "ready" | "no-profile" | "error", user, psychologist, message }
  const [auth, setAuth] = useState({ status: "loading", user: null, psychologist: null, message: "", preview: false });

  // availability (calendar shading)
  const [periodsState, setPeriodsState] = useState({ key: "", items: [], error: "" });
  const [periodsTick, setPeriodsTick] = useState(0);

  // calendar
  const [view, setView] = useState("week");
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [selected, setSelected] = useState(() => startOfDay(new Date()));
  const [apptState, setApptState] = useState({ key: "", items: [], supported: true, error: "" });
  const [apptTick, setApptTick] = useState(0);

  const [openAppointment, setOpenAppointment] = useState(null);
  const [toast, setToast] = useState(null);

  const psychologist = auth.psychologist;
  const psychologistId = psychologist ? psychologist.id : null;
  // Refresh the calendar when an appointment changes (for example a time moved after a late arrival).
  // A separate counter, so the dashboard (keyed by apptTick) is not remounted; it refreshes itself.
  const [liveTick, setLiveTick] = useState(0);
  useAppointmentChanges(() => setLiveTick((value) => value + 1), Boolean(psychologistId));
  const localToday = dateKey(now);
  const selectedFollowUpDateLabel = followUpRecordsDate
    ? new Date(`${followUpRecordsDate}T00:00:00`).toLocaleDateString(undefined, {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
      })
    : "";
  const notify = useCallback((message, tone = "success") => setToast({ message, tone }), []);
  const selectDecisionView = (nextView) => {
    setFollowUpRecordsDate("");
    setFollowUpRecordsView("today");
    setFollowUpDecisionsView(nextView);
  };
  const selectRecordView = (nextView) => {
    setFollowUpRecordsDate("");
    setFollowUpDecisionsView("today");
    setFollowUpRecordsView(nextView);
  };

  // Keeps "today" and the current-time line fresh.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), toast.tone === "error" ? 6000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Deep links: /psychologist?section=clients&client=<id>
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("section");
    // One-time sync from the address bar after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (fromUrl && SECTIONS.includes(fromUrl)) setSection(fromUrl);
    if (params.get("client")) setClientId(params.get("client"));
    const requestedDay = params.get("day");
    if (fromUrl === "calendar" && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay || "")) {
      const requestedDate = startOfDay(new Date(`${requestedDay}T00:00:00`));
      if (!Number.isNaN(requestedDate.getTime())) { setAnchor(requestedDate); setSelected(requestedDate); }
    }
  }, []);

  // Identify the psychologist from the signed-in user (existing auth_user_id mapping).
  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getUser();
        const user = data && data.user;
        if (!user) {
          router.replace("/login");
          return;
        }
        let profile = await getPsychologistByAuthUser(user.id);
        let preview = false;

        if (!profile && PREVIEW_ENABLED) {
          const params = new URLSearchParams(window.location.search);
          const asId = params.get("as");
          if (asId) profile = await getPsychologist(asId);
          if (!profile && (asId || params.has("preview"))) {
            profile = { id: null, name: "Preview", phone: "", active: true, hasLogin: false, createdAt: "" };
          }
          preview = Boolean(profile);
        }

        if (cancelled) return;
        setAuth(
          profile
            ? { status: "ready", user, psychologist: profile, message: "", preview }
            : { status: "no-profile", user, psychologist: null, message: "", preview: false }
        );
      } catch (error) {
        console.error("Failed to load psychologist profile:", error);
        if (!cancelled) {
          setAuth({
            status: "error",
            user: null,
            psychologist: null,
            message: describeError(error, "Could not load your profile. Please try again."),
            preview: false,
          });
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [router]);

  // Recurring availability (calendar shading).
  const periodsKey = psychologistId ? `${psychologistId}|${periodsTick}` : "";
  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    listAvailability(psychologistId)
      .then((items) => {
        if (!cancelled) setPeriodsState({ key: periodsKey, items, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load availability:", error);
        if (!cancelled) {
          setPeriodsState({ key: periodsKey, items: [], error: describeError(error, "Could not load your availability.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId, periodsKey]);

  const periodsLoading = Boolean(psychologistId) && periodsState.key !== periodsKey;

  // Appointments for what the calendar shows.
  const effectiveView = view; // Day, Week and Month on every screen width
  const fetchRange = useMemo(() => {
    const visible = getVisibleRange(effectiveView, anchor);
    return { start: visible.start, end: visible.end };
  }, [effectiveView, anchor]);

  const apptKey = psychologistId ? `${psychologistId}|${+fetchRange.start}|${+fetchRange.end}|${apptTick}|${liveTick}` : "";

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    fetchAppointments(psychologistId, fetchRange.start, fetchRange.end)
      .then((result) => {
        if (!cancelled) setApptState({ key: apptKey, items: result.items, supported: result.supported, error: "" });
      })
      .catch((error) => {
        console.error("Failed to load appointments:", error);
        if (!cancelled) {
          setApptState({ key: apptKey, items: [], supported: true, error: describeError(error, "Could not load appointments. Please try again.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId, apptKey, fetchRange]);

  const apptLoading = Boolean(psychologistId) && apptState.key !== apptKey;

  // Assigned follow-ups that are not booked yet (at the held time, or all day "Follow-up - time to be set"), shown as
  // marked entries (never duplicates:
  // a booked follow-up is already in the appointments above). Optional: a failure only hides these entries.
  const [holdState, setHoldState] = useState({ key: "", items: [] });
  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    listFollowUpCalendarEntries({ psychologistId, from: fetchRange.start, to: fetchRange.end })
      .then((entries) => {
        if (!cancelled) setHoldState({ key: apptKey, items: entries.map(followUpHoldItem) });
      })
      .catch((error) => {
        console.error("Failed to load follow-ups for the calendar:", error);
        if (!cancelled) setHoldState({ key: apptKey, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId, apptKey, fetchRange]);
  const calendarItems = useMemo(
    () => (holdState.key === apptKey ? [...apptState.items, ...holdState.items] : apptState.items),
    [apptState.items, holdState, apptKey]
  );

  const viewer = useMemo(
    () => ({ isStaff: false, isAdmin: false, ownPsychologist: psychologist && psychologist.id ? psychologist : null }),
    [psychologist]
  );
  const refreshAppointments = useCallback(() => setApptTick((tick) => tick + 1), []);

  /* ----- calendar navigation ----- */

  function shift(direction) {
    const move = (date) => {
      if (effectiveView === "month") return addMonthsClamped(date, direction);
      return addDays(date, (effectiveView === "week" ? 7 : 1) * direction);
    };
    setAnchor((current) => move(current));
    setSelected((current) => move(current));
  }

  function goToday() {
    const today = startOfDay(new Date());
    setAnchor(today);
    setSelected(today);
  }

  function selectDate(date) {
    const day = startOfDay(date);
    setSelected(day);
    const visible = getVisibleRange(effectiveView, anchor);
    const outsideWeek = effectiveView === "week" && (day < visible.start || day >= visible.end);
    if (effectiveView === "day" || outsideWeek || day.getMonth() !== anchor.getMonth()) setAnchor(day);
  }

  function changeView(next) {
    setView(next);
    setAnchor(selected);
  }

  /* ----- appointment actions ----- */



  async function handleLogout() {
    setLoggingOut(true);
    try {
      await createClient().auth.signOut();
    } catch (error) {
      console.error("Sign out failed:", error);
    }
    router.replace("/login");
    router.refresh();
  }

  const navigate = useCallback((id, options = {}) => {
    setSection(id);
    setClientId(options.clientId || null);
    setFollowUpFocus(options.focusId || null);
    setRecordFocus(options.recordId || null);
    setDecisionFocus(options.sessionId || null);
    if (options.sessionsKind) {
      setSessionFilters((current) => ({
        ...current,
        range: "daily",
        kind: options.sessionsKind,
        day: options.day || dateKey(new Date()),
      }));
    }
    if (id === "calendar" && options.day) {
      const selectedDate = startOfDay(new Date(`${options.day}T00:00`));
      setAnchor(selectedDate);
      setSelected(selectedDate);
    }
    setOpenAppointment(null);
    const params = new URLSearchParams();
    if (id !== "dashboard") params.set("section", id);
    if (options.clientId) params.set("client", options.clientId);
    if (id === "calendar" && options.day) params.set("day", options.day);
    const query = params.toString();
    window.history.replaceState(null, "", query ? `/psychologist?${query}` : "/psychologist");
    window.scrollTo({ top: 0 });
  }, []);

  const openClient = useCallback((id) => navigate("clients", { clientId: id }), [navigate]);

  /* ----- states before the dashboard ----- */

  if (auth.status === "loading") {
    return (
      <div className={`${styles.scope} ${styles.fullCenter}`} aria-busy="true">
        <div className={styles.fullCard}>
          <div className={styles.skeleton} style={{ width: 160 }} />
          <p>Opening your workspace...</p>
        </div>
      </div>
    );
  }

  if (auth.status === "error" || auth.status === "no-profile") {
    const missing = auth.status === "no-profile";
    return (
      <div className={`${styles.scope} ${styles.fullCenter}`}>
        <div className={styles.fullCard} role={missing ? "status" : "alert"}>
          <h1>{missing ? "Your account isn't set up yet" : "We couldn't open your workspace"}</h1>
          <p>
            {missing
              ? "This login isn't linked to a psychologist profile yet. Please ask your clinic administrator to link your account."
              : auth.message}
          </p>
          {missing && PREVIEW_ENABLED && (
            <p>
              Developer preview: add <strong>?preview=1</strong> to the address to review this dashboard without a psychologist account.
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
            {!missing && (
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                Try again
              </button>
            )}
            <button type="button" className="btn" onClick={() => router.push("/")}>
              Go to CRM dashboard
            </button>
            <button type="button" className="btn btn-primary" onClick={handleLogout} disabled={loggingOut}>
              {loggingOut ? "Signing out…" : "Log out"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const name = psychologist.name || getStaffName(auth.user);
  const hasProfile = Boolean(psychologistId);
  const crumbs = [
    { label: "My workspace", onClick: section === "dashboard" ? undefined : () => navigate("dashboard") },
    { label: SECTION_TITLES[section], onClick: section === "clients" && clientId ? () => navigate("clients") : undefined },
    ...(section === "clients" && clientId ? [{ label: "Client profile" }] : []),
  ];

  return (
    <AppShell
      nav={PSYCHOLOGIST_NAV}
      activeId={section}
      onNavigate={(id) => navigate(id)}
      workspaceLabel="Psychologist"
      crumbs={crumbs}
      user={{ name, email: auth.user.email || "", roleLabel: "Psychologist" }}
      headerActions={
        <>
          {hasProfile ? <IncentiveChip psychologistId={psychologistId} now={now} /> : null}
          {hasProfile ? <NotificationCenter mode="psychologist" onNavigate={(href) => router.push(href)} /> : null}
          <HelpButton
            topics={PSYCHOLOGIST_TOPICS}
            title="How your workspace works"
            subtitle="You look after the sessions; the clinic team looks after the appointments."
            onStep={(id) => navigate(PSYCHOLOGIST_STEP_SECTION[id] || "dashboard")}
          />
        </>
      }
    >
      <div className={styles.scope} style={{ display: "contents" }}>
        {auth.preview && (
          <div className="notice" role="status">
            <Icon name="info" />
            <div>
              <strong>Preview mode (development only)</strong>
              You are reviewing this dashboard as {psychologist.id ? psychologist.name : "an empty profile"}, not as a psychologist. The database
              will refuse any change.
            </div>
          </div>
        )}

        {section === "dashboard" && hasProfile && (
          <PsychologistOverview
            key={apptTick}
            psychologistId={psychologistId}
            name={name}
            now={now}
            onNavigate={navigate}
            onOpenClient={openClient}
            onOpenAppointment={(row) => setOpenAppointment(normalizeAppointment(row))}
          />
        )}

        {section === "clients" && hasProfile && !clientId && (
          <>
            <header className="page-head">
              <div>
                <h1>My clients</h1>
                <p>Your clients</p>
              </div>
            </header>
            <ClientList psychologistId={psychologistId} showPsychologist={false} psychologistView onOpen={(client) => openClient(client.id)} />
          </>
        )}

        {section === "clients" && hasProfile && clientId && (
          <ClientDetails key={clientId} clientId={clientId} viewer={viewer} psychologists={[psychologist]} notify={notify} onBack={() => navigate("clients")} />
        )}

        {section === "calendar" && (
          <>
            <header className="page-head">
              <div>
                <h1>Calendar</h1>
                <p>Tap an appointment to open the session.</p>
              </div>
            </header>

            {!apptLoading && !apptState.error && !apptState.supported && (
              <div className="notice" role="status">
                <Icon name="info" />
                <div>
                  <strong>Your appointments aren&apos;t available yet</strong>
                  The calendar shows your working hours. Appointments will appear once the clinic has finished setting up scheduling.
                </div>
              </div>
            )}

            <PsychologistCalendar
              psychologistId={psychologistId}
              view={view}
              anchor={anchor}
              selected={selected}
              now={now}
              narrow={narrow}
              appointments={calendarItems}
              supported={apptState.supported}
              loading={apptLoading}
              error={apptState.error}
              periods={periodsState.items}
              periodsLoading={periodsLoading}
              periodsError={periodsState.error}
              onView={changeView}
              onPrev={() => shift(-1)}
              onNext={() => shift(1)}
              onToday={goToday}
              onSelectDate={selectDate}
              onSelectAppointment={(item) => (item.type === "follow_up_hold" ? navigate("recommendations", { recordId: item.followUpId }) : setOpenAppointment(item))}
              onRetry={refreshAppointments}
              onRetryPeriods={() => setPeriodsTick((tick) => tick + 1)}
            />
          </>
        )}

        {section === "sessions" && hasProfile && (
          <>
            <header className="page-head">
              <div>
                <h1>Sessions</h1>
                <p>
                  An appointment becomes a session once it takes place. After each one, mark it as completed and add your notes.
                  Record each client&apos;s follow-up decision in Follow-ups.
                </p>
              </div>
            </header>
            <SessionsToolbar
              day={sessionFilters.day}
              range={sessionFilters.range}
              kind={sessionFilters.kind}
              onDayChange={(day) => setSessionFilters((current) => ({ ...current, day }))}
              onRangeChange={(range) => setSessionFilters((current) => ({ ...current, range }))}
              onKindChange={(kind) => setSessionFilters((current) => ({ ...current, kind }))}
              status={sessionFilters.status}
              statusCounts={sessionStatusCounts}
              onStatusChange={(status) => setSessionFilters((current) => ({ ...current, status }))}
              showCounts
              psychologistId={psychologistId}
            />
            <SessionsPanel
              viewer={viewer}
              psychologistId={psychologistId}
              notify={notify}
              onOpenClient={openClient}
              onOpenFollowUps={openFollowUps}
              day={sessionFilters.day}
              range={sessionFilters.range}
              kind={sessionFilters.kind}
              statusFilter={sessionFilters.status}
              onStatusCountsChange={setSessionStatusCounts}
            />
          </>
        )}

        {section === "availability" && hasProfile && (
          <>
            <header className="page-head">
              <div>
                <h1>My availability</h1>
                <p>Edit your weekly hours, or request leave for specific days or times.</p>
              </div>
            </header>
            <AvailabilityManager psychologistId={psychologistId} notify={notify} onChanged={() => setPeriodsTick((tick) => tick + 1)} />
          </>
        )}

        {section === "recommendations" && hasProfile && (
          <>
            <header className="page-head">
              <div>
                <h1>Follow-ups</h1>
                <p>Record follow-ups after each session.</p>
              </div>
            </header>
            <div className={followUpStyles.recordViewRow} role="group" aria-label="Filter all follow-up sections by date">
              <button
                type="button"
                className={followUpStyles.recordViewButton}
                aria-pressed={!followUpRecordsDate}
                onClick={() => {
                  setFollowUpRecordsDate("");
                  setFollowUpRecordsView("today");
                  setFollowUpDecisionsView("today");
                }}
              >
                Today
              </button>
              <label className={`${followUpStyles.recordCalendar} ${followUpRecordsDate ? followUpStyles.recordCalendarSelected : ""}`} title="Choose a specific date">
                <Icon name="calendar" />
                <input
                  type="date"
                  value={followUpRecordsDate}
                  aria-label="Choose a date for all follow-up sections"
                  onChange={(event) => {
                    const date = event.target.value;
                    setFollowUpRecordsDate(date);
                    setFollowUpRecordsView(date ? "date" : "today");
                    setFollowUpDecisionsView(date ? "date" : "today");
                  }}
                />
              </label>
              {followUpRecordsDate && (
                <span className={followUpStyles.recordDateLabel} role="status">
                  {showAllRecommendations
                    ? `Showing decisions and records for ${selectedFollowUpDateLabel}; recommendations show all dates.`
                    : `Showing all sections for ${selectedFollowUpDateLabel}`}
                </span>
              )}
            </div>
            <SessionDecisionQueue
              key={decisionFocus || "decisions"}
              psychologistId={psychologistId}
              notify={notify}
              initialSessionId={decisionFocus}
              onSaved={refreshAppointments}
              view={followUpDecisionsView}
              onViewChange={selectDecisionView}
              localToday={localToday}
              selectedDate={followUpRecordsDate}
            />
            <header className="page-head" style={{ marginTop: 24 }}>
              <div>
                <h2>Recommendations</h2>
                <p>Follow-ups you recommended</p>
                <p className="muted" role="status">
                  {showAllRecommendations
                    ? "Showing recommendations from all dates."
                    : followUpRecordsDate
                      ? `Showing recommendations from sessions on ${selectedFollowUpDateLabel}.`
                      : "Showing recommendations from sessions today."}
                </p>
              </div>
              <div className="page-head-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={showAllRecommendations}
                  onClick={() => setShowAllRecommendations((current) => !current)}
                >
                  {showAllRecommendations ? "Show selected-date recommendations" : "Show all recommendations"}
                </button>
              </div>
            </header>
            <FollowUpSessionsPanel
              key={followUpFocus || "all"}
              viewer={viewer}
              psychologistId={psychologistId}
              notify={notify}
              onOpenClient={openClient}
              initialFocusId={followUpFocus}
              dateFilter={showAllRecommendations ? "" : followUpRecordsDate || localToday}
            />
            <header className="page-head" style={{ marginTop: 24 }}>
              <div>
                <h2>Follow-up records</h2>
                <p>Upcoming follow-ups for your clients</p>
              </div>
            </header>
            <FollowUpsList
              key={recordFocus || "all-records"}
              viewer={viewer}
              psychologistId={psychologistId}
              recordView={followUpRecordsView}
              onRecordViewChange={selectRecordView}
              localToday={localToday}
              selectedDate={followUpRecordsDate}
              initialFocusId={recordFocus}
              psychologistNames={psychologist && psychologist.id ? { [psychologist.id]: psychologist.name } : {}}
              notify={notify}
              onOpenClient={openClient}
            />
          </>
        )}

        {section !== "profile" && section !== "calendar" && !hasProfile && (
          <div className="notice" role="status">
            <Icon name="info" />
            <div>
              <strong>Empty preview</strong>
              Open the preview with ?as=&lt;psychologist id&gt; to see a profile&apos;s data.
            </div>
          </div>
        )}

        {section === "profile" && (
          <>
            <header className="page-head">
              <div>
                <h1>My profile</h1>
                <p>To change your details, contact the clinic admin.</p>
              </div>
            </header>
            <section className="panel panel-pad">
              <dl className="kv">
                <dt>Full name</dt>
                <dd>{psychologist.name || "—"}</dd>
                <dt>Phone number</dt>
                <dd>{psychologist.phone || "—"}</dd>
                <dt>Status</dt>
                <dd>{psychologist.active ? "Active: clients can be booked with you" : "Inactive: no new bookings"}</dd>
                <dt>Sign-in email</dt>
                <dd>{auth.user.email || "—"}</dd>
                <dt>Password</dt>
                <dd>
                  <button type="button" className="btn btn-sm" onClick={() => router.push("/reset-password")}>
                    Change password
                  </button>
                </dd>
              </dl>
            </section>
            {hasProfile && <MyIncentives psychologistId={psychologistId} />}
            {hasProfile && (
              <div className="section">
                <IncentiveProgressCard psychologistId={psychologistId} now={now} />
              </div>
            )}
          </>
        )}
      </div>

      {openAppointment && (
        <SessionWorkspace
          appointment={openAppointment}
          now={now}
          viewer={viewer}
          notify={notify}
          onClose={() => setOpenAppointment(null)}
          onOpenClient={(id) => {
            setOpenAppointment(null);
            openClient(id);
          }}
          onChanged={refreshAppointments}
        />
      )}

      <Toast toast={toast} />
    </AppShell>
  );
}

export default function PsychologistDashboardPage() {
  // The dashboard reads the current time on the client, so it renders behind Suspense.
  return (
    <Suspense
      fallback={
        <div className={`${styles.scope} ${styles.fullCenter}`} aria-busy="true">
          <div className={styles.fullCard}>
            <div className={styles.skeleton} style={{ width: 160 }} />
            <p>Opening your workspace...</p>
          </div>
        </div>
      }
    >
      <PsychologistDashboard />
    </Suspense>
  );
}
