"use client";

import "./globals.css";
import { useEffect, useMemo, useRef, useState } from "react";
import AddLeadModal from "./components/AddLeadModal";
import AppShell from "./components/AppShell";
import Dialog from "./components/Dialog";
import Icon from "./components/Icon";
import LeadDetailsModal from "./components/LeadDetailsModal";
import StatusBadge from "./components/StatusBadge";
import { OverdueBadge } from "./components/ui/StatusBadges";
import { CRM_NAV, CRM_VIEWS, crmSectionOf, roleLabel } from "./lib/navigation";
import PageTabs from "./components/PageTabs";
import NotificationCenter from "./components/notifications/NotificationCenter";
import FollowUpReport from "./components/reports/FollowUpReport";
import { isCrmAdmin } from "./lib/incentivesApi";
import ClinicDashboard from "./components/dashboard/ClinicDashboard";
import { daySummary, scheduleForDay } from "./lib/scheduleCapacity";
import { HelpButton } from "./components/help/CrmGuide";
import { createClient } from "../utils/supabase/client";
import { canUpdateStatuses, getStaffName, getStaffRole } from "./lib/staff";
import {
  ACTIVE_APPOINTMENT_STATUSES,
  APPOINTMENT_STATUSES,
  PSYCHOLOGIST_CAN_SCHEDULE,
  appointmentActions,
  bookAppointment,
  cancelAppointment,
  confirmAppointment,
  convertLeadToAppointment,
  convertLeadToExistingClient,
  describeAppointmentError,
  getAppointment,
  isMissingBackend,
  listAppointments,
  recordAttendance,
  rescheduleAppointment,
} from "./lib/appointmentsApi";
import { clientIdLabel, findPhoneMatches, linkLeadToClient, listClients, listLeadClientLinks, mapClient, unlinkLeadFromClient } from "./lib/clientsApi";
import { matchKey } from "./lib/newLead";
import { createEntryStore, createLeadSaver } from "./lib/leadSaver";
import { listBlocks, listServices } from "./lib/schedulingApi";
import ReasonDialog from "./components/ReasonDialog";
import { useRouter } from "next/navigation";
import { dayHasFreeSlot, periodsFor, slotServiceFor } from "./lib/appointmentSlots";
import { dateKey, isSameDay, startOfDay } from "./lib/calendar";
import useAppointmentChanges from "./lib/useAppointmentChanges";
import { getPsychologistByAuthUser, listAllAvailability, listPsychologists } from "./lib/psychologistsApi";
import BookingModal from "./components/BookingModal";
import MonthGrid from "./components/MonthGrid";
import AppointmentReminders from "./components/appointments/AppointmentReminders";
import { APPOINTMENT_STATUS_LABEL } from "./lib/statusLabels";
import { applyLateArrivalShift, listChecklists, updateChecklist } from "./lib/checklistApi";
import { lateArrivalMessage } from "./lib/lateArrival";
import { listSessions } from "./lib/sessionsApi";
import AppointmentTable, { Avatar, initialsOf } from "./components/AppointmentTable";
import { ArcGauge, BarList, GroupedBars, Legend, LineChart, ProgressMeter, RangeTabs, RingGauge, StatusColumns } from "./components/dashboard/Charts";
import { DEFAULT_RANGE, RANGE_OPTIONS, bucketIndexOf, buildBuckets } from "./lib/dashboardStats";
import {
  CLOSED_STATUSES,
  CONFIRMED_STATUS,
  CONFIRM_NEEDS_PSYCHOLOGIST,
  DEFAULT_STATUS,
  LOST_STATUS,
  PSYCHOLOGIST_COLUMN,
  SOURCES,
  STATUSES,
  canConvertLead,
  confirmPathHint,
  describeLeadError,
  dueLabel,
  formatDate,
  formatDateTime,
  formatShort,
  formatTime,
  getFollowUpState,
  getGreeting,
  missingFollowUpNumberMessage,
  missingReasonMessage,
  parseDate,
  parseFollowUpNumber,
  parseLostReason,
  relativeTime,
  toInputValue,
  buildLostReason,
  isReasonRequired,
} from "./lib/leads";

function mapLeadRecord(record) {
  return {
    ...record,
    id: record.id,
    lead_code: record.lead_code || String(record.id),
    full_name: record.full_name || "",
    phone: record.phone || "",
    email: record.email || "",
    source: record.source || "Other",
    contact_method: record.contact_method || "",
    assigned_staff: record.assigned_staff || "",
    status: record.status || DEFAULT_STATUS,
    next_follow_up_at: record.next_follow_up_at || "",
    service_interest: record.service_interest || "",
    not_converted_reason: record.not_converted_reason || "",
    // null when unassigned, or when the column has not been added yet (see the migration in supabase/migrations).
    assigned_psychologist_id: record.assigned_psychologist_id ?? null,
    notes: record.notes || "",
    activity: Array.isArray(record.activity) ? record.activity : [],
  };
}

// Search used by the Leads list and the Follow Ups view: name, email, lead ID, source, staff, service, and the
// phone number with spaces ignored.
function leadMatchesSearch(lead, query) {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  const normalizedTerm = term.replace(/\s+/g, "");
  const normalizedPhone = (lead.phone || "").replace(/\s+/g, "").toLowerCase();
  return (
    [lead.full_name, lead.email, lead.lead_code, lead.source, lead.assigned_staff, lead.service_interest].some((field) =>
      (field || "").toLowerCase().includes(term)
    ) || normalizedPhone.includes(normalizedTerm)
  );
}

// Columns we read from public.lead_activities (no invented columns).
const ACTIVITY_COLUMNS = "id, lead_id, activity_type, staff_member, occurred_at, notes, outcome, created_at";

// Maps a lead_activities database row to the shape the activity timeline renders.
function mapActivityRecord(record) {
  return {
    id: record.id, // React key
    type: record.activity_type || "Note", // displayed activity type
    staff: record.staff_member || "", // displayed staff member
    at: record.occurred_at, // activity date and time
    text: record.notes || "", // displayed notes
    outcome: record.outcome || "", // displayed outcome
    source: "database",
  };
}

// System-generated history events are stored in lead_activities (the same table as staff-logged activities)
// using these activity_type values. The modal maps the old local entry types to them.
const SYSTEM_EVENT_TYPES = {
  created: "Lead created",
  status: "Status change",
  followup: "Follow-up",
  update: "Lead update",
};

function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    return (char === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}

// Saves new leads (app/lib/leadSaver.js). Outside the component, so leaving this page doesn't interrupt a save;
// storage is only read when staff open or save the form.
const leadSaver = createLeadSaver({ store: createEntryStore(() => window.localStorage), newId });

// Converts a value from the UI into what the leads table stores.
function toDbValue(key, value) {
  if (key === "next_follow_up_at") return value ? parseDate(value)?.toISOString() || null : null;
  if (key === "follow_up_number") return parseFollowUpNumber(value);
  if (["assigned_staff", "not_converted_reason", "notes", "contact_method", PSYCHOLOGIST_COLUMN].includes(key)) {
    return value ? value : null;
  }
  return value;
}

// True when the lead's current value already equals the new UI value (so there is nothing to send).
function sameLeadValue(key, current, next) {
  if (key === "next_follow_up_at") {
    const a = current ? parseDate(current) : null;
    const b = next ? parseDate(next) : null;
    return (a ? a.getTime() : null) === (b ? b.getTime() : null);
  }
  return String(current ?? "") === String(next ?? "");
}

// Turns a Supabase error into a short message for staff. Full details go to the console.
function describeSaveError(error) {
  return describeLeadError(error, "Could not save your changes. Nothing was lost on screen, so please try again.");
}

// Leads shown per status, in pipeline order, with the colour tone used by their badge.

const monthStartOf = (date) => new Date(date.getFullYear(), date.getMonth(), 1);

export default function DashboardPage() {
  const [activePage, setActivePage] = useState("Dashboard");
  const [leads, setLeads] = useState([]);
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [leadsError, setLeadsError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [sourceFilter, setSourceFilter] = useState("All");
  // Leads page date filter: which date to look at, the chosen day, and whether the month calendar is open.
  const [leadDateField, setLeadDateField] = useState("created_at"); // created_at | next_follow_up_at
  const [leadDay, setLeadDay] = useState(null);
  const [leadCalOpen, setLeadCalOpen] = useState(false);
  const [leadCalAnchor, setLeadCalAnchor] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [selectedLeadId, setSelectedLeadId] = useState(null);
  const [selectedLeadRecord, setSelectedLeadRecord] = useState(null);
  const [selectedLeadLoading, setSelectedLeadLoading] = useState(false);
  const [selectedLeadError, setSelectedLeadError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState("success");
  const [activityRevisions, setActivityRevisions] = useState({});
  // Which tab the lead drawer opens on, and which leads have a follow up action saving right now.
  const [selectedLeadTab, setSelectedLeadTab] = useState("overview");
  const [followUpBusyIds, setFollowUpBusyIds] = useState([]);
  const followUpBusyRef = useRef(new Set());
  // What the Add Lead form shows: "checking" while it opens, then a state from app/lib/leadSaver.js.
  const [createLeadState, setCreateLeadState] = useState({ stage: "form" });
  // Clients the database found for the number in the Add Lead form: { normalized, clients }. Only that form uses it.
  const [createLeadMatches, setCreateLeadMatches] = useState(null);
  // Column names seen on the leads table, so we only write columns that really exist.
  const leadColumnsRef = useRef(null);
  // Columns seen on a real leads row; null until known. Used to tell whether psychologist assignment is available.
  const [leadColumns, setLeadColumns] = useState(null);
  // Lead ids with an update in flight, to block double clicks.
  const busyLeadIdsRef = useRef(new Set());
  const leadDetailRequestRef = useRef(0);
  // The clock is set after mount so server and browser markup always match.
  const [now, setNow] = useState(null);
  // Logged-in staff member, and the staff names saved on lead_activities rows.
  const [currentStaff, setCurrentStaff] = useState({ id: "", name: "", email: "", role: "" });
  const [psychologists, setPsychologists] = useState([]);
  const [psychologistsState, setPsychologistsState] = useState("loading"); // loading | ready | error
  const [psychologistsReload, setPsychologistsReload] = useState(0);
  const [availability, setAvailability] = useState([]);
  const [ownPsychologist, setOwnPsychologist] = useState(null);
  const [bookingDialog, setBookingDialog] = useState(null); // { mode, lead?, appointment? }
  // null until the user navigates months; until then the calendar shows the current month (from `now`, set after
  // mount). Reading the clock in a state initializer breaks prerendering with Cache Components.
  const [calAnchor, setCalAnchor] = useState(null);
  const [calDay, setCalDay] = useState(null);
  // Session type of the selected day's appointments, for the New / Follow-up tag (session_type 'Follow-up').
  const [calDayTypes, setCalDayTypes] = useState({ key: "", map: {} });
  // The day shown on the Appointments page: the picked day, otherwise today.
  const shownDay = calDay || (now ? startOfDay(now) : null);
  const calDayKey = shownDay ? String(+shownDay) : "";
  useEffect(() => {
    if (!calDayKey) return undefined;
    let cancelled = false;
    const from = new Date(Number(calDayKey));
    listSessions({ from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1) })
      .then((rows) => {
        if (!cancelled) setCalDayTypes({ key: calDayKey, map: Object.fromEntries(rows.map((row) => [row.appointment_id, row.session_type])) });
      })
      .catch((error) => console.error("Could not load session types for the day:", error));
    return () => {
      cancelled = true;
    };
  }, [calDayKey]);
  const [calPsychologist, setCalPsychologist] = useState("all");
  // Appointment list filters.
  const [listRange, setListRange] = useState("upcoming"); // upcoming | today | tomorrow | week | date | past | all
  const [listDate, setListDate] = useState("");
  const [listStatus, setListStatus] = useState("all");
  const [listPsychologist, setListPsychologist] = useState("all");
  const [listSearch, setListSearch] = useState("");
  const [notifications, setNotifications] = useState([]);
  const router = useRouter();
  const [appointments, setAppointments] = useState([]);
  // Scheduling data from Supabase: loading | ready | missing (migration not applied) | error
  const [schedulingState, setSchedulingState] = useState("loading");
  const [clients, setClients] = useState([]);
  // Day 24: enquiries linked to an existing client (public.lead_client_links).
  const [leadClientLinks, setLeadClientLinks] = useState([]);
  const [linksReload, setLinksReload] = useState(0);
  const [services, setServices] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [apptBusyId, setApptBusyId] = useState(null);
  const canEditStatuses = canUpdateStatuses(currentStaff.role);
  const [activityLog, setActivityLog] = useState([]);
  const [onlyMine, setOnlyMine] = useState(false);
  // Dashboard analytics filters: date window and whose leads to count.
  const [dashRange, setDashRange] = useState(DEFAULT_RANGE);
  const [dashScope, setDashScope] = useState("all"); // all | mine
  const [dashTab, setDashTab] = useState("appointments"); // schedule card tab
  const [reportTab, setReportTab] = useState("leads"); // leads | followups | incentives
  const [isAdmin, setIsAdmin] = useState(false); // from is_crm_admin(): only admins see the Incentives tab
  const [dashSearch, setDashSearch] = useState("");
  // Follow Ups view filters (Day 22). They narrow the grouped lists only; the summary cards keep the totals.
  const [followUpSearch, setFollowUpSearch] = useState("");
  const [followUpStatus, setFollowUpStatus] = useState("All");
  const [followUpStaff, setFollowUpStaff] = useState("All"); // "All" | "" (unassigned) | staff name

  useEffect(() => {
    let cancelled = false;

    async function loadStaffAndActivity() {
      try {
        const supabase = createClient();
        const { data: userData } = await supabase.auth.getUser();
        if (!cancelled && userData && userData.user) {
          setCurrentStaff({
            id: userData.user.id,
            name: getStaffName(userData.user),
            email: userData.user.email || "",
            role: getStaffRole(userData.user),
          });
        }

        const { data, error } = await supabase
          .from("lead_activities")
          .select("lead_id, staff_member, occurred_at, activity_type, notes")
          .order("occurred_at", { ascending: false })
          .limit(3000);
        if (!error && Array.isArray(data) && !cancelled) setActivityLog(data);
        else if (error) console.error("Failed to load recent activity:", error);
      } catch (error) {
        console.error("Failed to load staff or activity info:", error);
      }
    }

    loadStaffAndActivity();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadScheduling() {
      setPsychologistsState("loading");
      try {
        const [list, periods] = await Promise.all([listPsychologists(), listAllAvailability()]);
        if (cancelled) return;
        setPsychologists(list);
        setAvailability(periods);
        setPsychologistsState("ready");
      } catch (error) {
        console.error("Failed to load psychologists or availability:", error);
        if (!cancelled) setPsychologistsState("error");
      }
    }

    loadScheduling();
    return () => {
      cancelled = true;
    };
  }, [psychologistsReload]);

  useEffect(() => {
    if (!currentStaff.id || currentStaff.role === "psychologist") return undefined;
    let cancelled = false;
    isCrmAdmin().then((admin) => {
      if (!cancelled) setIsAdmin(admin);
    });
    return () => {
      cancelled = true;
    };
  }, [currentStaff.id, currentStaff.role]);

  useEffect(() => {
    if (currentStaff.role !== "psychologist" || !currentStaff.id) return undefined;
    let cancelled = false;
    getPsychologistByAuthUser(currentStaff.id)
      .then((profile) => {
        if (!cancelled) setOwnPsychologist(profile);
      })
      .catch((error) => console.error("Failed to load own psychologist profile:", error));
    return () => {
      cancelled = true;
    };
  }, [currentStaff.role, currentStaff.id]);

  useEffect(() => {
    let cancelled = false;

    async function loadLeads() {
      try {
        const supabase = createClient();
        const { data, error } = await supabase
          .from("leads")
          .select("*")
          .order("created_at", { ascending: false });

        if (error) throw error;
        if (!Array.isArray(data)) throw new Error("Supabase returned an invalid leads response.");

        if (!cancelled) {
          if (data.length > 0) {
            leadColumnsRef.current = new Set(Object.keys(data[0]));
            setLeadColumns(leadColumnsRef.current);
          }
          setLeads(data.map(mapLeadRecord));
          setLeadsError("");
        }
      } catch (error) {
        console.error("Failed to load leads from Supabase:", error);
        if (!cancelled) {
          setLeadsError("We couldn't load your leads. Please check your connection and try again.");
        }
      } finally {
        if (!cancelled) setLeadsLoading(false);
      }
    }

    loadLeads();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // The clock is read after mount (never during prerendering) and refreshed every minute.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const view = new URLSearchParams(window.location.search).get("view");
    // One-time sync from the address bar after mount (it is not available during prerendering).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (view && CRM_VIEWS.includes(view)) setActivePage(view);
  }, []);

  // ?lead=<id> (from a client profile's "Original lead") opens that lead once leads have loaded.
  const pendingLeadRef = useRef(null);
  useEffect(() => {
    pendingLeadRef.current = new URLSearchParams(window.location.search).get("lead");
  }, []);
  useEffect(() => {
    if (leadsLoading || !pendingLeadRef.current) return;
    const target = leads.find((lead) => String(lead.id) === pendingLeadRef.current);
    pendingLeadRef.current = null;
    if (target) openLead(target);
  }, [leadsLoading, leads]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  const selectedLead = selectedLeadRecord?.id === selectedLeadId ? selectedLeadRecord : null;


  /* ----- derived data ----- */

  const totalLeads = leads.length;
  const statusCounts = useMemo(() => {
    const counts = {};
    STATUSES.forEach((status) => {
      counts[status] = leads.filter((lead) => lead.status === status).length;
    });
    return counts;
  }, [leads]);

  const confirmedCount = statusCounts.Confirmed;
  const lostCount = statusCounts[LOST_STATUS];
  // Open = neither confirmed nor closed (Not Interested / Lost Lead).
  const closedCount = CLOSED_STATUSES.reduce((sum, status) => sum + (statusCounts[status] || 0), 0);
  const activeCount = totalLeads - confirmedCount - closedCount;
  // Psychologist assignment needs leads.assigned_psychologist_id (unknown until a lead row is loaded).
  const assignmentSupported = !leadColumns || leadColumns.has(PSYCHOLOGIST_COLUMN);
  const staffCount = new Set(
    leads.map((lead) => (lead.assigned_staff || "").trim()).filter(Boolean)
  ).size;

  const staffOptions = useMemo(
    () =>
      [
        ...new Set(
          [...leads.map((lead) => (lead.assigned_staff || "").trim()), currentStaff.name.trim()].filter(Boolean)
        ),
      ].sort(),
    [leads, currentStaff.name]
  );

  const myName = currentStaff.name.trim().toLowerCase();

  // lead id -> name of the staff member who last logged something on it
  const lastUpdatedBy = useMemo(() => {
    const map = {};
    activityLog.forEach((row) => {
      if (row.staff_member && !map[row.lead_id]) map[row.lead_id] = row.staff_member;
    });
    return map;
  }, [activityLog]);

  // Leads that are assigned to me or that I have updated
  const myLeadIds = useMemo(() => {
    const ids = new Set();
    if (!myName) return ids;
    activityLog.forEach((row) => {
      if ((row.staff_member || "").trim().toLowerCase() === myName) ids.add(row.lead_id);
    });
    leads.forEach((lead) => {
      if ((lead.assigned_staff || "").trim().toLowerCase() === myName) ids.add(lead.id);
    });
    return ids;
  }, [activityLog, leads, myName]);

  const followUps = useMemo(() => {
    const groups = { overdue: [], today: [], upcoming: [], unscheduled: [] };

    leads.forEach((lead) => {
      if (CLOSED_STATUSES.includes(lead.status)) return;
      const state = getFollowUpState(lead, now);
      if (state) groups[state].push(lead);
      else if (!lead.next_follow_up_at) groups.unscheduled.push(lead);
    });

    const byDate = (a, b) => new Date(a.next_follow_up_at) - new Date(b.next_follow_up_at);
    groups.overdue.sort(byDate);
    groups.today.sort(byDate);
    groups.upcoming.sort(byDate);
    return groups;
  }, [leads, now]);

  // The same groups, narrowed by the Follow Ups toolbar. `followUps` itself stays unfiltered: the dashboard,
  // notifications and summary cards read it.
  const followUpsFiltered = useMemo(() => {
    const keep = (lead) =>
      leadMatchesSearch(lead, followUpSearch) &&
      (followUpStatus === "All" || lead.status === followUpStatus) &&
      (followUpStaff === "All" || (lead.assigned_staff || "").trim() === followUpStaff);
    return {
      overdue: followUps.overdue.filter(keep),
      today: followUps.today.filter(keep),
      upcoming: followUps.upcoming.filter(keep),
      unscheduled: followUps.unscheduled.filter(keep),
    };
  }, [followUps, followUpSearch, followUpStatus, followUpStaff]);
  const followUpTotal =
    followUps.overdue.length + followUps.today.length + followUps.upcoming.length + followUps.unscheduled.length;
  const followUpShown =
    followUpsFiltered.overdue.length +
    followUpsFiltered.today.length +
    followUpsFiltered.upcoming.length +
    followUpsFiltered.unscheduled.length;
  const followUpFiltersActive = Boolean(followUpSearch.trim()) || followUpStatus !== "All" || followUpStaff !== "All";

  const leadsById = useMemo(() => new Map(leads.map((lead) => [lead.id, lead])), [leads]);
  const appointmentsByLead = useMemo(() => {
    const map = {};
    appointments.forEach((item) => {
      (map[item.lead_id] = map[item.lead_id] || []).push(item);
    });
    // Day 24: a Confirmed enquiry linked to an existing client shows that client's appointments. (A linked enquiry
    // that is not Confirmed yet has no appointments of its own.)
    const confirmedIds = new Set(leads.filter((lead) => lead.status === CONFIRMED_STATUS).map((lead) => lead.id));
    leadClientLinks.forEach((link) => {
      if (!confirmedIds.has(link.lead_id)) return;
      const own = appointments.filter((item) => item.client_id === link.client_id);
      if (own.length) map[link.lead_id] = own;
    });
    return map;
  }, [appointments, leadClientLinks, leads]);
  // Confirmed appointments (booked rows) and unconfirmed leads (no booking possible yet) are kept apart.
  const upcomingAppointments = appointments.filter((item) => ACTIVE_APPOINTMENT_STATUSES.includes(item.status));
  const confirmedWithoutBooking = leads.filter(
    (lead) =>
      lead.status === "Confirmed" &&
      !(appointmentsByLead[lead.id] || []).some((item) => ACTIVE_APPOINTMENT_STATUSES.includes(item.status))
  );

  const psychologistNames = useMemo(() => {
    const map = {};
    psychologists.forEach((item) => {
      map[item.id] = item.name;
    });
    return map;
  }, [psychologists]);

  // Staff can schedule for any active psychologist. A psychologist can only schedule for themselves,
  // and only while PSYCHOLOGIST_CAN_SCHEDULE (the agreed permission) is on.
  const isPsychologistUser = currentStaff.role === "psychologist";
  const schedulablePsychologists = useMemo(() => {
    if (!isPsychologistUser) return psychologists.filter((item) => item.active);
    return PSYCHOLOGIST_CAN_SCHEDULE && ownPsychologist ? [ownPsychologist] : [];
  }, [isPsychologistUser, psychologists, ownPsychologist]);
  const canScheduleAppointments = schedulablePsychologists.length > 0;

  // A lead's client: the one it created (clients.lead_id) or, for an enquiry from an existing client, the linked one.
  const clientsById = useMemo(() => new Map(clients.map((item) => [item.id, item])), [clients]);
  const linkedClientByLead = useMemo(() => {
    const map = new Map();
    leadClientLinks.forEach((link) => {
      const client = clientsById.get(link.client_id);
      if (client) map.set(link.lead_id, client);
    });
    return map;
  }, [leadClientLinks, clientsById]);
  const clientsByLead = useMemo(() => {
    const map = new Map(clients.map((item) => [item.lead_id, item]));
    linkedClientByLead.forEach((client, leadId) => {
      if (!map.has(leadId)) map.set(leadId, client);
    });
    return map;
  }, [clients, linkedClientByLead]);

  // Calendar availability dots use the shortest active session plus gap, so a day shows as free if anything fits.
  const slotDefaults = useMemo(() => {
    const shortest = slotServiceFor(services.filter((item) => item.is_active));
    return {
      now: now || undefined, // never read the clock during render (prerendering)
      durationMinutes: shortest ? shortest.duration_minutes : 60,
      bufferMinutes: shortest ? shortest.buffer_minutes : 0,
      blocks,
    };
  }, [services, blocks, now]);

  // Appointments (13 months back, all future), services and blocked periods from Supabase.
  const [schedulingReload, setSchedulingReload] = useState(0);
  // Appointment times changed elsewhere (another user, or moved automatically): reload so the calendar is current.
  useAppointmentChanges(() => setSchedulingReload((value) => value + 1));
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const from = new Date();
        from.setMonth(from.getMonth() - 13);
        const [rows, serviceRows, blockRows] = await Promise.all([
          listAppointments({ from }),
          listServices(),
          listBlocks({ from: new Date() }),
        ]);
        if (cancelled) return;
        setAppointments(rows);
        setServices(serviceRows);
        setBlocks(blockRows);
        setSchedulingState("ready");
      } catch (error) {
        console.error("Failed to load appointments:", error);
        if (!cancelled) setSchedulingState(isMissingBackend(error) ? "missing" : "error");
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [schedulingReload]);

  // Clients are created by the database when a lead is Confirmed, so reload them whenever that count changes.
  const confirmedLeadCount = statusCounts.Confirmed || 0;
  useEffect(() => {
    let cancelled = false;
    listClients()
      .then((rows) => {
        if (!cancelled) setClients(rows);
      })
      .catch((error) => {
        if (!isMissingBackend(error)) console.error("Failed to load clients:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [confirmedLeadCount]);

  useEffect(() => {
    let cancelled = false;
    listLeadClientLinks()
      .then((rows) => {
        if (!cancelled) setLeadClientLinks(rows);
      })
      .catch((error) => {
        if (!isMissingBackend(error)) console.error("Failed to load enquiry links:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [confirmedLeadCount, linksReload]);

  // Day 24: link an enquiry to an existing client (staff, before the lead is Confirmed). Resolves to { ok, message }.
  async function handleLinkClient(lead, clientId, note = "") {
    if (!canEditStatuses) return { ok: false, message: "You do not have permission to link enquiries." };
    try {
      await linkLeadToClient(lead.id, clientId, note);
      setLinksReload((value) => value + 1);
      setActivityRevisions((current) => ({ ...current, [lead.id]: (current[lead.id] || 0) + 1 }));
      const client = clientsById.get(clientId);
      flash(`${lead.full_name} linked to existing client ${client ? client.full_name : clientIdLabel(clientId)}`);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: describeAppointmentError(error, "Could not link this enquiry. Please try again.") };
    }
  }

  async function handleUnlinkClient(lead, reason) {
    if (!canEditStatuses) return { ok: false, message: "You do not have permission to unlink enquiries." };
    try {
      await unlinkLeadFromClient(lead.id, reason);
      setLinksReload((value) => value + 1);
      setActivityRevisions((current) => ({ ...current, [lead.id]: (current[lead.id] || 0) + 1 }));
      flash(`${lead.full_name} is no longer linked to a client`);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: describeAppointmentError(error, "Could not remove the link. Please try again.") };
    }
  }

  // Appointments page: the shown day's sessions and how far along they are.
  const dayItems = shownDay
    ? appointments
        .filter(
          (item) =>
            item.status !== "Rescheduled" &&
            isSameDay(new Date(item.starts_at), shownDay) &&
            (calPsychologist === "all" || String(item.psychologist_id) === String(calPsychologist))
        )
        .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))
    : [];
  // "Client arrived" for the shown day: one tap for staff; the psychologist's dashboard shows it.
  const dayIdsKey = dayItems.map((item) => item.id).join(",");
  const [dayChecklists, setDayChecklists] = useState({ key: "", map: {} });
  const [arrivingId, setArrivingId] = useState(null);
  useEffect(() => {
    if (!dayIdsKey) return undefined;
    let cancelled = false;
    listChecklists(dayIdsKey.split(","))
      .then((map) => !cancelled && setDayChecklists({ key: dayIdsKey, map }))
      .catch((error) => console.error("Could not load arrivals:", error));
    return () => {
      cancelled = true;
    };
  }, [dayIdsKey]);
  async function markArrived(item) {
    if (arrivingId) return;
    setArrivingId(item.id);
    try {
      const saved = await updateChecklist(item.id, { client_arrived: true });
      setDayChecklists((current) => ({ ...current, map: { ...current.map, [item.id]: saved } }));
      const arrived = `${item.client_name} arrived. ${psychologistNames[item.psychologist_id] || "The psychologist"} can see it now.`;
      // Late: move the psychologist's later appointments today (all or none). The arrival is saved either way.
      try {
        const shift = await applyLateArrivalShift(item.id);
        flash([arrived, lateArrivalMessage(shift)].filter(Boolean).join(" "));
        if (shift && shift.status === "shifted") setSchedulingReload((value) => value + 1);
      } catch (shiftError) {
        console.error("Could not move the later appointments:", shiftError);
        flash(`${arrived} ${describeAppointmentError(shiftError, "The later appointments could not be moved.")}`, "error");
      }
    } catch (error) {
      console.error("Could not mark the client as arrived:", error);
      flash(describeAppointmentError(error, "Could not mark the client as arrived. Please try again."), "error");
    } finally {
      setArrivingId(null);
    }
  }
  function arrivalFor(item) {
    const checklist = dayChecklists.key === dayIdsKey ? dayChecklists.map[item.id] : null;
    if (checklist && checklist.client_arrived) {
      return (
        <span className="ap-arrived" title="Client arrived">
          <Icon name="checkCircle" /> Arrived {checklist.client_arrived_at ? new Date(checklist.client_arrived_at).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase() : ""}
        </span>
      );
    }
    if (isPsychologistUser || !now || !isSameDay(new Date(item.starts_at), now) || !ACTIVE_APPOINTMENT_STATUSES.includes(item.status)) return null;
    return (
      <button
        type="button"
        className="ap-arrive-btn"
        onClick={() => void markArrived(item)}
        disabled={arrivingId === item.id}
        aria-label={`Mark ${item.client_name} as arrived`}
      >
        <Icon name="check" /> {arrivingId === item.id ? "Saving…" : "Arrived"}
      </button>
    );
  }
  const dayStats = {
    total: dayItems.length,
    awaiting: dayItems.filter((item) => item.status === "Scheduled").length,
    confirmed: dayItems.filter((item) => item.status === "Confirmed").length,
    completed: dayItems.filter((item) => item.status === "Completed").length,
    closed: dayItems.filter((item) => item.status === "Cancelled" || item.status === "Missed").length,
  };
  function moveCalDay(step) {
    if (!now) return;
    const base = step === 0 ? startOfDay(now) : new Date(shownDay.getFullYear(), shownDay.getMonth(), shownDay.getDate() + step);
    setCalDay(base);
    setCalAnchor(new Date(base.getFullYear(), base.getMonth(), 1));
  }

  // Appointment list: one table with date, status, psychologist and name filters.
  const listItems = (() => {
    if (!now) return [];
    const today = startOfDay(now);
    const dayMs = 86400000;
    const inRange = (start) => {
      if (listRange === "all") return true;
      if (listRange === "upcoming") return start >= today;
      if (listRange === "past") return start < now;
      if (listRange === "today") return isSameDay(start, today);
      if (listRange === "tomorrow") return isSameDay(start, new Date(today.getTime() + dayMs));
      if (listRange === "week") return start >= today && start < new Date(today.getTime() + 7 * dayMs);
      if (listRange === "date") return listDate ? isSameDay(start, new Date(`${listDate}T00:00`)) : true;
      return true;
    };
    const query = listSearch.trim().toLowerCase();
    const rows = appointments.filter(
      (item) =>
        inRange(new Date(item.starts_at)) &&
        (listStatus === "all" ? listRange !== "upcoming" || ACTIVE_APPOINTMENT_STATUSES.includes(item.status) : item.status === listStatus) &&
        (listPsychologist === "all" || String(item.psychologist_id) === String(listPsychologist)) &&
        (!query || String(item.client_name || "").toLowerCase().includes(query))
    );
    const desc = listRange === "past";
    return rows.sort((a, b) => (desc ? -1 : 1) * (new Date(a.starts_at) - new Date(b.starts_at)));
  })();

  const attentionCount = followUps.overdue.length + followUps.today.length;
  const openFollowUpCount = attentionCount + followUps.upcoming.length;

  const dashboardFollowUps =
    attentionCount > 0
      ? [...followUps.overdue, ...followUps.today].slice(0, 4)
      : followUps.upcoming.slice(0, 4);

  // Dashboard analytics, all derived from the loaded Supabase leads (and the session's appointments) for the
  // selected window. Null until the clock is set after mount.
  const analytics = useMemo(() => {
    if (!now) return null;
    const period = buildBuckets(dashRange, now);
    const { buckets, start, end, previousStart } = period;
    const scoped = dashScope === "mine" ? leads.filter((lead) => myLeadIds.has(lead.id)) : leads;
    const createdAt = (lead) => parseDate(lead.created_at);
    const within = (date, from, to) => date && date >= from && date < to;

    const rangeLeads = scoped.filter((lead) => within(createdAt(lead), start, end));
    const previousCount = scoped.filter((lead) => within(createdAt(lead), previousStart, start)).length;

    const trend = buckets.map((bucket) => ({ key: bucket.key, label: bucket.label, full: bucket.full, leads: 0, confirmed: 0 }));
    rangeLeads.forEach((lead) => {
      const index = bucketIndexOf(buckets, createdAt(lead));
      if (index < 0) return;
      trend[index].leads += 1;
      if (lead.status === CONFIRMED_STATUS) trend[index].confirmed += 1;
    });

    const byStatus = {};
    STATUSES.forEach((status) => {
      byStatus[status] = 0;
    });
    rangeLeads.forEach((lead) => {
      byStatus[lead.status] = (byStatus[lead.status] || 0) + 1;
    });

    // Predefined sources plus any custom ones on the records, without blanks or duplicates.
    const sourceCounts = new Map(SOURCES.map((source) => [source, 0]));
    rangeLeads.forEach((lead) => {
      const source = (lead.source || "").trim();
      if (source) sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
    });
    const sources = [...sourceCounts.entries()]
      .map(([source, value]) => ({ key: source, label: source, value }))
      .sort((a, b) => b.value - a.value);

    const perPsychologist = new Map();
    rangeLeads.forEach((lead) => {
      if (!lead.assigned_psychologist_id) return;
      const id = String(lead.assigned_psychologist_id);
      const row = perPsychologist.get(id) || { key: id, label: psychologistNames[lead.assigned_psychologist_id] || "Unknown psychologist", assigned: 0, confirmed: 0 };
      row.assigned += 1;
      if (lead.status === CONFIRMED_STATUS) row.confirmed += 1;
      perPsychologist.set(id, row);
    });
    const psychologistRows = [...perPsychologist.values()].sort((a, b) => b.assigned - a.assigned || b.confirmed - a.confirmed).slice(0, 6);
    const unassignedCount = rangeLeads.filter((lead) => !lead.assigned_psychologist_id && !CLOSED_STATUSES.includes(lead.status)).length;

    const scopedIds = new Set(scoped.map((lead) => lead.id));
    const rangeAppointments = appointments.filter(
      (item) => scopedIds.has(item.lead_id) && within(parseDate(item.starts_at), start, end)
    );
    const appointmentStatus = APPOINTMENT_STATUSES.map((status) => ({
      key: status,
      label: status,
      value: rangeAppointments.filter((item) => item.status === status).length,
    }));
    const appointmentTrend = buckets.map((bucket) => ({ key: bucket.key, label: bucket.label, full: bucket.full, booked: 0 }));
    rangeAppointments.forEach((item) => {
      const index = bucketIndexOf(buckets, parseDate(item.starts_at));
      if (index >= 0) appointmentTrend[index].booked += 1;
    });
    const completed = rangeAppointments.filter((item) => item.status === "Completed").length;
    // Rescheduled bookings moved to a new appointment, so they are not outcomes of their own.
    const resolved = rangeAppointments.filter((item) => ["Completed", "Cancelled", "Missed"].includes(item.status)).length;

    const confirmedLeads = rangeLeads.filter((lead) => lead.status === CONFIRMED_STATUS);
    const confirmedBooked = confirmedLeads.filter((lead) =>
      appointments.some((item) => item.lead_id === lead.id && ["Scheduled", "Confirmed", "Completed"].includes(item.status))
    ).length;

    // Follow-up health covers every open lead in scope, not just new ones: follow-ups are about current work.
    const openLeads = scoped.filter((lead) => !CLOSED_STATUSES.includes(lead.status));
    const withFollowUp = openLeads.filter((lead) => parseDate(lead.next_follow_up_at));
    const overdue = withFollowUp.filter((lead) => getFollowUpState(lead, now) === "overdue").length;

    return {
      period,
      total: rangeLeads.length,
      previousCount,
      byStatus,
      trend,
      sources,
      psychologistRows,
      unassignedCount,
      appointmentCount: rangeAppointments.length,
      appointmentStatus,
      appointmentTrend,
      completed,
      resolved,
      confirmedTotal: confirmedLeads.length,
      confirmedBooked,
      openLeads: openLeads.length,
      withFollowUp: withFollowUp.length,
      onSchedule: withFollowUp.length - overdue,
    };
  }, [now, dashRange, dashScope, leads, myLeadIds, appointments, psychologistNames]);

const filteredLeads = useMemo(() => {
  return leads
    .filter((lead) => {
      const matchesSearch = leadMatchesSearch(lead, search);

      const matchesStatus =
        statusFilter === "All" || lead.status === statusFilter;

      const matchesMine = !onlyMine || myLeadIds.has(lead.id);
      const matchesSource = sourceFilter === "All" || lead.source === sourceFilter;
      const matchesDay = !leadDay || (lead[leadDateField] && isSameDay(new Date(lead[leadDateField]), leadDay));

      return matchesSearch && matchesStatus && matchesMine && matchesSource && matchesDay;
    })
    .sort(
      (a, b) =>
        new Date(b.created_at) - new Date(a.created_at)
    );
}, [leads, search, statusFilter, sourceFilter, onlyMine, myLeadIds, leadDay, leadDateField]);

  // Leads per day for the Leads calendar (by the chosen date), with the other filters applied.
  const leadDayCounts = useMemo(() => {
    const counts = new Map();
    if (!leadCalOpen) return counts;
    leads.forEach((lead) => {
      const value = lead[leadDateField];
      if (!value) return;
      if (!leadMatchesSearch(lead, search)) return;
      if (statusFilter !== "All" && lead.status !== statusFilter) return;
      if (sourceFilter !== "All" && lead.source !== sourceFilter) return;
      if (onlyMine && !myLeadIds.has(lead.id)) return;
      const key = startOfDay(new Date(value)).getTime();
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return counts;
  }, [leadCalOpen, leads, leadDateField, search, statusFilter, sourceFilter, onlyMine, myLeadIds]);

  /* ----- actions ----- */

  function navigateTo(page) {
    setActivePage(page);
    closeLeadDetails();
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", page === "Dashboard" ? "/" : `/?view=${encodeURIComponent(page)}`);
      window.scrollTo({ top: 0 });
    }
  }

  // Home "Appointment reminders" -> the reminders on the Appointments page.
  function openReminders() {
    navigateTo("Appointments");
    setCalDay(null);
    window.setTimeout(() => document.getElementById("appointment-reminders")?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
  }

  function openPage(page) {
    if (page === "Leads") {
      setOnlyMine(false);
      setStatusFilter("All");
      setSourceFilter("All");
      setSearch("");
    }
    navigateTo(page);
  }

  function goToLeads(status) {
    setOnlyMine(false);
    setStatusFilter(status);
    setSourceFilter("All");
    setSearch("");
    navigateTo("Leads");
  }

  // Shows the toast. Failures use the "error" tone.
  function flash(message, tone = "success") {
    setNoticeTone(tone);
    setNotice(message);
  }

  // In-app notification for staff (kept in memory until a backend channel exists).
  function pushNotification(text) {
    setNotifications((current) =>
      [{ id: newId(), text, at: new Date().toISOString(), read: false }, ...current].slice(0, 30)
    );
  }

  // Writes history events ({ type, text }) to lead_activities in one insert. Resolves to true only if Supabase confirmed it.
  // An entry can bring its own row id and time (a new lead's history). If those ids are already in lead_activities, the
  // entries were recorded by an earlier attempt: all of them, because they are inserted in one statement.
  async function saveLeadEvents(leadId, entries, staffName = currentStaff.name) {
    if (!entries || entries.length === 0) return true;

    try {
      const supabase = createClient();
      const base = Date.now();
      const rows = entries.map((entry, index) => {
        // One millisecond apart so events from the same save keep a stable order.
        const stamp = new Date(base + index).toISOString();
        return {
          id: entry.id || newId(),
          lead_id: leadId,
          activity_type: SYSTEM_EVENT_TYPES[entry.type] || SYSTEM_EVENT_TYPES.update,
          staff_member: staffName || null,
          occurred_at: entry.at || stamp,
          notes: entry.text || null,
          outcome: null,
          created_at: stamp,
        };
      });

      const { error } = await supabase.from("lead_activities").insert(rows);
      const recordedEarlier =
        error?.code === "23505" && /lead_activities_pkey/.test(error.message || "") && entries.every((entry) => entry.id);
      if (error && !recordedEarlier) throw error;

      if (staffName && !recordedEarlier) {
        setActivityLog((current) => [
          ...rows.map((row) => ({ lead_id: row.lead_id, staff_member: row.staff_member, occurred_at: row.occurred_at })),
          ...current,
        ]);
      }

      // Tells an open lead drawer to reload its history.
      setActivityRevisions((current) => ({ ...current, [leadId]: (current[leadId] || 0) + 1 }));
      return true;
    } catch (error) {
      console.error("Failed to save history entries to lead_activities:", error);
      return false;
    }
  }

  // Saves lead changes and their history atomically when both are present. Resolves to
  // { ok, message, eventsSaved }.
  async function persistLeadUpdate(lead, changes, entries = []) {
    if (busyLeadIdsRef.current.has(lead.id)) {
      return { ok: false, message: "Another update to this lead is still saving. Please wait a moment." };
    }
    busyLeadIdsRef.current.add(lead.id);

    try {
      const columns = leadColumnsRef.current;
      const payload = {};

      for (const [key, value] of Object.entries(changes)) {
        if (sameLeadValue(key, lead[key], value)) continue;
        const dbValue = toDbValue(key, value);
        if (columns && !columns.has(key)) {
          if (dbValue === null || dbValue === "") continue; // clearing a column that does not exist is a no-op
          console.error(`The leads table has no "${key}" column, so this change cannot be saved.`);
          return { ok: false, message: "The leads table is missing a column this change needs. Please ask your administrator to check the database." };
        }
        payload[key] = dbValue;
      }

      // Only touch updated_at if the column exists; the database may also maintain it itself.
      if (Object.keys(payload).length > 0 && columns && columns.has("updated_at")) {
        payload.updated_at = new Date().toISOString();
      }

      if (entries.length > 0 && Object.keys(payload).length === 0) {
        return { ok: false, message: "No lead fields were saved, so the matching history entry was not recorded. Please refresh and try again." };
      }

      const hasAtomicHistory = Object.keys(payload).length > 0 && entries.length > 0;
      if (hasAtomicHistory) {
        const supabase = createClient();
        const { data, error } = await supabase.rpc("update_lead_with_history", {
          p_lead_id: lead.id,
          p_expected_status: lead.status,
          p_changes: payload,
          p_events: entries,
        });

        if (error) {
          console.error("Failed to update lead status and history atomically:", error);
          return { ok: false, message: describeSaveError(error) };
        }
        if (!data?.ok || !data.lead) {
          return { ok: false, message: data?.message || "This lead wasn't updated. Please refresh the page and try again." };
        }

        const saved = mapLeadRecord({
          ...data.lead,
          activity: Array.isArray(data.lead.activity) ? data.lead.activity : lead.activity,
        });
        setLeads((current) => current.map((item) => (item.id === lead.id ? saved : item)));
        setSelectedLeadRecord((current) => (current?.id === lead.id ? saved : current));
        setActivityRevisions((current) => ({ ...current, [lead.id]: (current[lead.id] || 0) + 1 }));
        return { ok: true, eventsSaved: true };
      }

      if (Object.keys(payload).length > 0) {
        const supabase = createClient();
        const { data, error } = await supabase
          .from("leads")
          .update(payload)
          .eq("id", lead.id)
          .select("*")
          .single();

        if (error) {
          console.error("Failed to update lead in Supabase:", error);
          return { ok: false, message: describeSaveError(error) };
        }
        if (!data) return { ok: false, message: "This lead wasn't updated. Please try again." };

        const saved = mapLeadRecord({
          ...data,
          activity: Array.isArray(data.activity) ? data.activity : lead.activity,
        });
        setLeads((current) => current.map((item) => (item.id === lead.id ? saved : item)));
        setSelectedLeadRecord((current) => (current?.id === lead.id ? saved : current));
      }

      const eventsSaved = await saveLeadEvents(lead.id, entries);
      return { ok: true, eventsSaved };
    } catch (error) {
      console.error("Unexpected error while saving lead:", error);
      return { ok: false, message: describeSaveError(error) };
    } finally {
      busyLeadIdsRef.current.delete(lead.id);
    }
  }

  function openAddForm() {
    closeLeadDetails();
    setCreateLeadMatches(null);
    setCreateLeadState({ stage: "checking" });
    setShowForm(true);
    void runLeadSaver(leadSaver.begin);
  }

  function openLead(lead, tab = "overview") {
    setShowForm(false);
    setSelectedLeadTab(tab);
    setSelectedLeadId(lead.id);
    setSelectedLeadRecord(null);
    setSelectedLeadLoading(true);
    setSelectedLeadError("");

    const requestId = ++leadDetailRequestRef.current;
    async function fetchLead() {
      try {
        const supabase = createClient();
        const { data, error } = await supabase
          .from("leads")
          .select("*")
          .eq("id", lead.id)
          .maybeSingle();

        if (requestId !== leadDetailRequestRef.current) return;
        if (error) throw error;
        if (!data) throw new Error("This lead could not be found. It may have been deleted.");

        const freshLead = mapLeadRecord(data);
        setLeads((current) => {
          const exists = current.some((item) => item.id === freshLead.id);
          return exists
            ? current.map((item) => (item.id === freshLead.id ? freshLead : item))
            : [freshLead, ...current];
        });
        setSelectedLeadRecord(freshLead);
      } catch (error) {
        console.error("Failed to fetch lead details from Supabase:", error);
        if (requestId === leadDetailRequestRef.current) {
          setSelectedLeadError(describeLeadError(error, "We couldn't open this lead. Please try again."));
        }
      } finally {
        if (requestId === leadDetailRequestRef.current) setSelectedLeadLoading(false);
      }
    }

    fetchLead();
  }

  function closeLeadDetails() {
    leadDetailRequestRef.current += 1;
    setSelectedLeadId(null);
    setSelectedLeadRecord(null);
    setSelectedLeadLoading(false);
    setSelectedLeadError("");
  }


  // A lead saved as Confirmed gets its own client at once and can't be linked to another one later, so the database is
  // asked first which clients share the number (the loaded list may be out of date). Resolves to "" when there are none
  // or staff already said this is a different person; otherwise the form shows the matches and gets this message.
  async function checkConfirmedMatches(values, leadId) {
    let found;
    try {
      found = await findPhoneMatches(values.phone, leadId);
    } catch (error) {
      console.error("Phone lookup failed:", error);
      return "We couldn't check for existing clients with this number. Please try again.";
    }
    const matches = found.clients
      .filter((item) => item.lead_id !== leadId) // this lead's own client, when an earlier attempt was saved
      .map(mapClient);
    if (matches.length === 0 || values.separate_client_key === matchKey(matches)) return "";
    // Kept apart from `clients`, which booking and the rest of the page use.
    setCreateLeadMatches({ normalized: found.normalized, clients: matches });
    return "Existing clients use this number. Check the notice under the mobile number, then save again.";
  }

  // What app/lib/leadSaver.js needs from this page. `values` is only needed to save.
  function leadSaverApi(values = null) {
    return {
      // The account this browser sends requests as, which can differ from currentStaff (still loading, or another tab
      // signed in as someone else). History must never be recorded under the wrong name.
      getUser: async () => {
        const { data } = await createClient().auth.getSession();
        const user = data?.session?.user;
        return user ? { id: user.id, name: user.id === currentStaff.id ? currentStaff.name : getStaffName(user) } : null;
      },
      insertLead: (payload) => createClient().from("leads").insert(payload).select("*").single(),
      findLead: (id) => createClient().from("leads").select("*").eq("id", id).maybeSingle(),
      checkBeforeInsert: async (payload) => {
        if (payload.status !== CONFIRMED_STATUS) return "";
        if (!canEditStatuses) return "You do not have permission to change lead statuses.";
        return checkConfirmedMatches(values, payload.id);
      },
      psychologistName: (id) => psychologistNames[id],
      saveHistory: saveLeadEvents,
      // Supabase errors are plain objects (code, message, details). Raw database text is logged, never shown.
      describeError: (error) =>
        describeLeadError(error, "We couldn't save this lead. Your details are still in the form, so please try again."),
      onSaved: (row) => {
        const lead = mapLeadRecord(row);
        if (!leadColumnsRef.current) {
          leadColumnsRef.current = new Set(Object.keys(row));
          setLeadColumns(leadColumnsRef.current);
        }
        setLeads((current) =>
          current.some((item) => item.id === lead.id)
            ? current.map((item) => (item.id === lead.id ? lead : item))
            : [lead, ...current]
        );
      },
    };
  }

  // Runs a leadSaver action and shows its result in the form. Resolves to null when another action is still running.
  async function runLeadSaver(action) {
    const result = await action(leadSaverApi());
    if (result) setCreateLeadState(result);
    return result;
  }

  async function handleCreateLead(values, { addAnother = false, appointment = null } = {}) {
    // With a time chosen in the form, the lead is saved as New Lead first, then confirmed and booked in one step
    // (the same path as the lead drawer).
    const toSave = appointment ? { ...values, status: DEFAULT_STATUS, separate_client_key: "" } : values;
    const result = await leadSaver.save(toSave, leadSaverApi(toSave));
    // null: a second click while the first save is still running must not create a duplicate lead.
    if (!result) return false;
    if (result.stage !== "done") {
      setCreateLeadState(result);
      return false;
    }

    const lead = mapLeadRecord(result.lead);
    setCreateLeadState({ stage: "form" });
    setCreateLeadMatches(null);
    if (appointment) {
      const chosenClient = appointment.existing_client_id
        ? [...clients, ...(createLeadMatches?.clients || [])].find((item) => String(item.id) === String(appointment.existing_client_id)) || null
        : null;
      const booked = await submitBooking(
        { ...appointment, existing_client_id: chosenClient ? chosenClient.id : null },
        { mode: "convert", lead, linkedClient: null, phoneMatches: chosenClient ? [chosenClient] : [] }
      );
      if (!booked.ok) {
        // The lead is saved; open it so the appointment can be booked from its drawer.
        setShowForm(false);
        flash(`${lead.full_name} was saved, but the appointment was not booked: ${booked.message}`, "error");
        openLead(lead);
        return true;
      }
    } else flash(
      lead.status === CONFIRMED_STATUS
        ? `${lead.full_name} added as ${lead.lead_code} (Confirmed). No appointment has been booked yet.`
        : `${lead.full_name} added as ${lead.lead_code}`
    );
    if (!addAnother) {
      setShowForm(false);
      setStatusFilter("All");
      setSearch("");
      navigateTo("Leads");
    }
    return true;
  }

  // The saved lead shown by the form: open it. Any other unconfirmed lead is shown the next time the form opens.
  async function handleOpenSavedLead() {
    const lead = mapLeadRecord(createLeadState.lead);
    if (await runLeadSaver(leadSaver.acknowledge)) openLead(lead);
  }

  // Called by the lead drawer. Resolves to { ok, message } so the drawer can keep the form open on failure.
  async function handleSaveLead(id, changes, entries) {
    const lead = leads.find((item) => item.id === id);
    if (!lead) return { ok: false, message: "This lead is no longer in the list. Please refresh the page." };

    if (changes.status && changes.status !== lead.status && !canEditStatuses) {
      return { ok: false, message: "You do not have permission to change lead statuses." };
    }
    if (PSYCHOLOGIST_COLUMN in changes && !canEditStatuses) {
      return { ok: false, message: "You do not have permission to assign psychologists." };
    }
    // Same workflow rules as the drawer and the update_lead_with_history RPC.
    const nextPsychologist = PSYCHOLOGIST_COLUMN in changes ? changes[PSYCHOLOGIST_COLUMN] : lead.assigned_psychologist_id;
    if (changes.status === CONFIRMED_STATUS && lead.status !== CONFIRMED_STATUS && !nextPsychologist) {
      return { ok: false, message: CONFIRM_NEEDS_PSYCHOLOGIST };
    }
    // Every closed status (REASON_REQUIRED_STATUSES: Not Interested, Lost Lead) needs a reason.
    const reasonMessage = missingReasonMessage(lead, changes);
    if (reasonMessage) return { ok: false, message: reasonMessage };
    // Previous Client needs its follow-up number (Task 1, 20261216110000).
    const numberMessage = missingFollowUpNumberMessage(lead, changes);
    if (numberMessage) return { ok: false, message: numberMessage };

    const result = await persistLeadUpdate(lead, changes, entries);
    if (!result.ok) return result;

    const outcome =
      changes.status && changes.status !== lead.status ? `moved to ${changes.status}` : "updated";

    if (changes.status && changes.status !== lead.status) {
      pushNotification(`${lead.full_name}: status changed from ${lead.status} to ${changes.status}`);
    }
    if (result.eventsSaved) flash(`${lead.full_name} ${outcome}`);
    else flash(`${lead.full_name} was ${outcome}, but the history entry could not be recorded.`, "error");
    return result;
  }

  async function completeFollowUp(lead) {
    const entries = [{ type: "followup", text: "Follow up marked as done" }];

    const result = await persistLeadUpdate(lead, { next_follow_up_at: "" }, entries);
    if (!result.ok) {
      flash(result.message, "error");
      return;
    }
    pushNotification(`Follow up with ${lead.full_name} marked as done`);
    if (result.eventsSaved) flash(`Follow up with ${lead.full_name} marked as done`);
    else flash(`Follow up with ${lead.full_name} saved, but the history entry could not be recorded.`, "error");
  }

  // Runs "Done" / "Tomorrow" for one lead at a time, so a double click cannot save twice.
  async function runFollowUpAction(lead, action) {
    if (followUpBusyRef.current.has(lead.id)) return;
    followUpBusyRef.current.add(lead.id);
    setFollowUpBusyIds((ids) => [...ids, lead.id]);
    try {
      await action(lead);
    } finally {
      followUpBusyRef.current.delete(lead.id);
      setFollowUpBusyIds((ids) => ids.filter((id) => id !== lead.id));
    }
  }

  async function snoozeFollowUp(lead) {
    const original = parseDate(lead.next_follow_up_at) || new Date();
    const target = new Date(now || new Date());
    target.setDate(target.getDate() + 1);
    target.setHours(original.getHours(), original.getMinutes(), 0, 0);

    const result = await persistLeadUpdate(lead, { next_follow_up_at: toInputValue(target) }, [
      { type: "followup", text: `Follow up moved to ${formatDateTime(toInputValue(target))}` },
    ]);
    if (!result.ok) {
      flash(result.message, "error");
      return;
    }
    pushNotification(`Follow up with ${lead.full_name} moved to tomorrow`);
    if (result.eventsSaved) flash(`${lead.full_name} moved to tomorrow`);
    else flash(`${lead.full_name} moved, but the history entry could not be recorded.`, "error");
  }


  /* ----- lead_activities (Supabase) ----- */

  // Loads one lead's logged activities, newest first. Throws on failure so the modal can show an error state.
  async function loadLeadActivities(leadId) {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("lead_activities")
      .select(ACTIVITY_COLUMNS)
      .eq("lead_id", leadId)
      .order("occurred_at", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Failed to load lead activities from Supabase:", error);
      throw error;
    }
    if (!Array.isArray(data)) throw new Error("Supabase returned an invalid activities response.");
    return data.map(mapActivityRecord);
  }

  // Inserts one activity. Resolves to { ok: true, activity } only after Supabase confirms the row.
  // `values.id` is generated by the form so a retry after a failure reuses the same id.
  async function logLeadActivity(lead, values) {
    try {
      const occurredAt = parseDate(values.occurred_at);
      if (!occurredAt) return { ok: false, message: "Enter a valid date and time." };

      const supabase = createClient();
      const { data, error } = await supabase
        .from("lead_activities")
        .insert({
          // id and created_at are sent explicitly because their database defaults are unverified.
          id: values.id,
          lead_id: lead.id,
          activity_type: values.activity_type,
          staff_member: values.staff_member || null,
          occurred_at: occurredAt.toISOString(),
          notes: values.notes || null,
          outcome: values.outcome || null,
          created_at: new Date().toISOString(),
        })
        .select(ACTIVITY_COLUMNS)
        .single();

      if (error) throw error;
      if (!data) throw new Error("Supabase returned no saved activity.");

      setActivityLog((current) => [
        { lead_id: data.lead_id, staff_member: data.staff_member, occurred_at: data.occurred_at },
        ...current,
      ]);

      flash(`${values.activity_type} logged for ${lead.full_name}`);
      return { ok: true, activity: mapActivityRecord(data) };
    } catch (error) {
      console.error("Failed to save lead activity to Supabase:", error);
      const code = error && error.code;
      let message = "Could not save this activity. Your entry is still here, so please try again.";
      if (code === "42501") {
        message = "You do not have permission to save activities. Please ask your administrator to check access.";
      } else if (code === "23503") {
        message = "This lead could not be found in the database, so the activity was not saved.";
      } else if (code === "23505") {
        message = "This activity may already have been saved. Reopen the Activity tab to check.";
      }
      return { ok: false, message };
    }
  }

  /* ----- appointments (Supabase: public.appointments, migration 202611040001) ----- */

  // Booking needs an existing client. A lead becomes a client when it is Confirmed with a psychologist.
  function openBooking(lead = null) {
    closeLeadDetails();
    if (lead) {
      const client = clientsByLead.get(lead.id);
      if (!client) {
        flash("This lead has no client profile yet. Assign a psychologist and set it to Confirmed first.", "error");
        return;
      }
      setBookingDialog({ mode: "book", client });
      return;
    }
    setBookingDialog({ mode: "book" });
  }

  // Day 23: confirm an eligible lead and book its first appointment in one database transaction.
  // Day 24: an enquiry linked to an existing client is booked for THAT client (convert_lead_to_existing_client).
  // Otherwise every client with the same phone number is offered (shared numbers are allowed: a family member may
  // need their own profile) and staff choose explicitly: one of them, or a separate new client (Day 23 RPC).
  async function openConversion(lead) {
    closeLeadDetails();
    if (!canEditStatuses) {
      flash("You do not have permission to change lead statuses.", "error");
      return;
    }
    if (!canConvertLead(lead.status)) {
      flash(`A ${lead.status} lead cannot be confirmed directly. ${confirmPathHint(lead.status)}`.trim(), "error");
      return;
    }
    setBookingDialog({ mode: "convert", lead, ...(await conversionClients(lead)) });
  }

  // Day 24: the existing client an enquiry is linked to, or the clients sharing its phone number, for confirm-and-book.
  // Used by the booking dialog and by the booking inside the lead drawer.
  async function conversionClients(lead) {
    const linkedClient = linkedClientByLead.get(lead.id) || null;
    let phoneMatches = [];
    if (!linkedClient) {
      try {
        const matches = await findPhoneMatches(lead.phone, lead.id);
        phoneMatches = matches.clients.map((item) => ({ ...item, ...(clientsById.get(item.id) || {}) }));
      } catch (error) {
        // Not deployed yet or not reachable: no suggestions; booking a new client still works as on Day 23.
        if (!isMissingBackend(error)) console.error("Phone lookup failed:", error);
      }
    }
    return { linkedClient, phoneMatches };
  }

  function openReschedule(appointment) {
    closeLeadDetails();
    setBookingDialog({ mode: "reschedule", appointment });
  }

  // From a reminder call: the client can't make it and picks another time on the phone. The new time is saved as
  // Confirmed (they agreed to it on the call), and the reason is filled in.
  function openReminderReschedule(appointment) {
    closeLeadDetails();
    setBookingDialog({
      mode: "reschedule",
      appointment,
      confirmAfter: true,
      preset: { reason: "Client can't make it (reminder call)" },
    });
  }

  function storeAppointment(saved) {
    setAppointments((current) => {
      const exists = current.some((item) => item.id === saved.id);
      return exists ? current.map((item) => (item.id === saved.id ? saved : item)) : [...current, saved];
    });
  }

  // Called by the booking dialog. Resolves to { ok, message }.
  // `target` lets the lead drawer book in place ({ mode, lead } or { mode, client }) without opening the dialog.
  async function submitBooking(values, target = null) {
    const dialog = target || bookingDialog;
    if (!dialog) return { ok: false, message: "Nothing to save." };
    const reschedule = dialog.mode === "reschedule";
    if (!schedulablePsychologists.some((item) => String(item.id) === String(values.psychologist_id))) {
      return { ok: false, message: "You do not have permission to schedule for this psychologist." };
    }

    try {
      const doctor = psychologistNames[values.psychologist_id] || "the psychologist";
      if (dialog.mode === "convert") {
        if (!canEditStatuses) return { ok: false, message: "You do not have permission to change lead statuses." };
        // The client the staff member chose in the dialog (linked client, or one of the phone matches), or null for a
        // separate new client profile. Nothing is chosen automatically.
        const existing = values.existing_client_id
          ? dialog.linkedClient && String(dialog.linkedClient.id) === String(values.existing_client_id)
            ? dialog.linkedClient
            : (dialog.phoneMatches || []).find((item) => String(item.id) === String(values.existing_client_id)) || null
          : null;
        if (values.existing_client_id && !existing) return { ok: false, message: "Choose the client again: that client is no longer in the list." };
        const result = existing
          ? await convertLeadToExistingClient({
              leadId: dialog.lead.id,
              expectedStatus: values.expected_status,
              clientId: existing.id,
              psychologistId: values.psychologist_id,
              serviceId: values.service_id,
              startsAt: values.starts_at,
              notes: values.notes,
              linkNote: values.link_note,
            })
          : await convertLeadToAppointment({
              leadId: dialog.lead.id,
              expectedStatus: values.expected_status,
              psychologistId: values.psychologist_id,
              serviceId: values.service_id,
              startsAt: values.starts_at,
              notes: values.notes,
            });
        if (existing) setLinksReload((value) => value + 1);
        // The lead is now Confirmed; the clients list reloads itself when the Confirmed count changes.
        const savedLead = mapLeadRecord({ ...result.lead, activity: dialog.lead.activity });
        setLeads((current) => current.map((item) => (item.id === savedLead.id ? savedLead : item)));
        setSelectedLeadRecord((current) => (current?.id === savedLead.id ? savedLead : current));
        setActivityRevisions((current) => ({ ...current, [savedLead.id]: (current[savedLead.id] || 0) + 1 }));
        if (result.appointment) storeAppointment(result.appointment);
        else setSchedulingReload((value) => value + 1);
        pushNotification(`${savedLead.full_name}: confirmed and booked for ${formatDateTime(values.starts_at)} with ${doctor}`);
        flash(
          existing
            ? `${savedLead.full_name} confirmed and linked to existing client ${existing.full_name} (${clientIdLabel(existing.id)}); appointment booked`
            : `${savedLead.full_name} confirmed, client profile created and appointment booked`
        );
        const convertedAt = new Date(values.starts_at);
        setCalAnchor(new Date(convertedAt.getFullYear(), convertedAt.getMonth(), 1));
        setCalDay(startOfDay(convertedAt));
        return { ok: true };
      }
      let saved;
      if (reschedule) {
        saved = await rescheduleAppointment(dialog.appointment.id, {
          startsAt: values.starts_at,
          psychologistId: values.psychologist_id,
          reason: values.reason,
        });
        // The original keeps its time and becomes Rescheduled: reload it so the history shows that.
        const original = await getAppointment(dialog.appointment.id);
        if (original) storeAppointment(original);
        // Rescheduled during a reminder call: the client agreed to the new time, so it is confirmed now.
        let confirmed = false;
        if (dialog.confirmAfter) {
          try {
            saved = await confirmAppointment(saved.id);
            confirmed = true;
          } catch (error) {
            console.error("Rescheduled, but the new time could not be confirmed:", error);
          }
        }
        pushNotification(`${saved.client_name}: appointment moved to ${formatDateTime(saved.starts_at)} with ${doctor}`);
        flash(
          dialog.confirmAfter
            ? confirmed
              ? `${saved.client_name} moved to ${formatDateTime(saved.starts_at)} and confirmed`
              : `${saved.client_name} moved to ${formatDateTime(saved.starts_at)}. Confirm it from the appointment list.`
            : `Appointment rescheduled for ${saved.client_name}`
        );
      } else {
        saved = await bookAppointment({
          clientId: values.client_id,
          psychologistId: values.psychologist_id,
          serviceId: values.service_id,
          startsAt: values.starts_at,
          notes: values.notes,
          recommendationId: values.recommendation_id,
        });
        pushNotification(`${saved.client_name}: appointment booked for ${formatDateTime(saved.starts_at)} with ${doctor}`);
        flash(`Appointment booked for ${saved.client_name}`);
      }
      storeAppointment(saved);
      // Keep the calendar on the month of the new booking.
      const when = new Date(saved.starts_at);
      setCalAnchor(new Date(when.getFullYear(), when.getMonth(), 1));
      setCalDay(startOfDay(when));
      return { ok: true };
    } catch (error) {
      console.error("Failed to save appointment:", error);
      return { ok: false, message: describeAppointmentError(error) };
    }
  }

  function actionsFor(item) {
    return appointmentActions(item, {
      isStaff: !isPsychologistUser,
      ownPsychologistId: ownPsychologist ? ownPsychologist.id : null,
      now: now || undefined, // never read the clock during render (prerendering)
    });
  }

  // Runs one workflow action. "cancel" asks for a reason first; "reschedule" opens the booking dialog.
  async function runAppointmentAction(item, action) {
    if (!actionsFor(item).includes(action)) return { ok: false, message: "That change is not allowed for this appointment." };
    if (action === "reschedule") {
      openReschedule(item);
      return { ok: true };
    }
    if (action === "cancel") {
      setCancelTarget(item);
      return { ok: true };
    }
    setApptBusyId(item.id);
    try {
      let saved;
      if (action === "confirm") saved = await confirmAppointment(item.id);
      else if (action === "attended") saved = await recordAttendance(item.id, true);
      else if (action === "missed") saved = await recordAttendance(item.id, false);
      else return { ok: false, message: "Unknown action." };
      storeAppointment(saved);
      pushNotification(`${saved.client_name}: appointment on ${formatDateTime(saved.starts_at)} is now ${saved.status}`);
      flash(`Appointment marked ${saved.status}`);
      return { ok: true };
    } catch (error) {
      console.error("Failed to update appointment:", error);
      return { ok: false, message: describeAppointmentError(error) };
    } finally {
      setApptBusyId(null);
    }
  }

  async function submitCancellation(reason) {
    const item = cancelTarget;
    if (!item) return { ok: false, message: "Nothing to cancel." };
    try {
      const saved = await cancelAppointment(item.id, reason);
      storeAppointment(saved);
      pushNotification(`${saved.client_name}: appointment on ${formatDateTime(saved.starts_at)} cancelled`);
      flash(`Appointment cancelled for ${saved.client_name}. The slot is free again.`);
      return { ok: true };
    } catch (error) {
      console.error("Failed to cancel appointment:", error);
      return { ok: false, message: describeAppointmentError(error) };
    }
  }



  async function handleAppointmentAction(item, action) {
    const result = await runAppointmentAction(item, action);
    if (!result.ok) flash(result.message, "error");
  }

  function openAppointmentClient(item) {
    if (item.client_id) router.push(`/clients/${item.client_id}`);
  }

  // clock24: the Appointments calendar day view uses the 24-hour clock; other lists keep the usual format.
  function renderAppointmentTable(items, empty, { clock24 = false, kindFor = null, extraFor = null } = {}) {
    return (
      <AppointmentTable
        clock24={clock24}
        kindFor={kindFor}
        extraFor={extraFor}
        items={items}
        empty={empty}
        psychologistNames={psychologistNames}
        actionsFor={actionsFor}
        onAction={handleAppointmentAction}
        onOpen={openAppointmentClient}
        busyId={apptBusyId}
      />
    );
  }

  // Leads without a booking (unconfirmed, or confirmed but not booked yet).
  function renderLeadTable(items, empty, action) {
    if (items.length === 0) return <p className="appt-empty">{empty}</p>;
    return (
      <div className="appt-table lead-cols" role="table">
        <div className="appt-row appt-head" role="row">
          <span role="columnheader">Client</span>
          <span role="columnheader">Source</span>
          <span role="columnheader">Psychologist</span>
          <span role="columnheader">Status</span>
          <span role="columnheader" className="right">
            Actions
          </span>
        </div>
        {items.map((lead) => (
          <div className="appt-row" role="row" key={lead.id}>
            <span role="cell" className="appt-client">
              <Avatar name={lead.full_name} />
              <span>
                <strong>{lead.full_name}</strong>
                <small>{lead.lead_code}</small>
              </span>
            </span>
            <span role="cell" className="appt-doctor">{lead.source}</span>
            <span role="cell" className="appt-doctor">
              {lead.assigned_psychologist_id ? psychologistNames[lead.assigned_psychologist_id] || "Assigned" : "Not assigned"}
            </span>
            <span role="cell">
              <StatusBadge status={lead.status} />
            </span>
            <span role="cell" className="appt-actions">
              {action && action(lead)}
              <button type="button" className="appt-btn" onClick={() => openLead(lead)}>
                Open
              </button>
            </span>
          </div>
        ))}
      </div>
    );
  }

  // Month calendar on the Appointments page: availability dots and booking counts. A day is "available" when
  // any of the shown psychologists has a free slot for the shortest active service.
  function calendarMeta(day) {
    const ids = calPsychologist === "all" ? schedulablePsychologists.map((item) => item.id) : [calPsychologist];
    const count = appointments.filter(
      (item) =>
        ACTIVE_APPOINTMENT_STATUSES.includes(item.status) &&
        isSameDay(new Date(item.starts_at), day) &&
        (calPsychologist === "all" || String(item.psychologist_id) === String(calPsychologist))
    ).length;
    const future = day.getTime() >= startOfDay(now || new Date()).getTime();
    const available =
      future &&
      ids.some((id) => dayHasFreeSlot(periodsFor(availability, id), day, appointments, { ...slotDefaults, psychologistId: id }));
    return { available, count };
  }

  /* ----- shared renderers ----- */

  function renderDue(lead) {
    const state = getFollowUpState(lead, now);
    if (!lead.next_follow_up_at || CLOSED_STATUSES.includes(lead.status)) return <span className="muted-cell">—</span>;
    if (state === "overdue") {
      return (
        <OverdueBadge title={formatDateTime(lead.next_follow_up_at)}>
          {dueLabel(lead, now)}, {formatTime(lead.next_follow_up_at)}
        </OverdueBadge>
      );
    }
    const tone = state === "today" ? "today" : "";
    return (
      <span className={`due ${tone}`} title={formatDateTime(lead.next_follow_up_at)}>
        {state === "upcoming" ? formatShort(lead.next_follow_up_at) : `${dueLabel(lead, now)}, ${formatTime(lead.next_follow_up_at)}`}
      </span>
    );
  }

  function updatedByLabel(lead) {
    const name = lastUpdatedBy[lead.id];
    if (!name) return "—";
    return name.trim().toLowerCase() === myName ? "You" : name;
  }

  function psychologistLabel(lead) {
    if (!lead.assigned_psychologist_id) return <span className="muted-cell">Not assigned</span>;
    return psychologistNames[lead.assigned_psychologist_id] || "Assigned";
  }

  function renderPerson(lead, sub) {
    return (
      <div className="cell-person">
        <span className="avatar neutral" aria-hidden="true">
          {initialsOf(lead.full_name)}
        </span>
        <div>
          <strong>{lead.full_name}</strong>
          <span className="cell-sub">{sub}</span>
        </div>
      </div>
    );
  }

  function renderLeadsTable(rows, { compact = false } = {}) {
    const columns = compact ? 5 : 9;
    return (
      <div className="table-wrap">
        <table className="table sticky-first">
          <thead>
            <tr>
              <th scope="col">Lead</th>
              <th scope="col">Status</th>
              {!compact && <th scope="col">Psychologist</th>}
              <th scope="col">Assigned staff</th>
              <th scope="col">Next follow-up</th>
              {!compact && <th scope="col">Source</th>}
              {!compact && <th scope="col">Updated by</th>}
              <th scope="col">Added</th>
              {!compact && (
                <th scope="col">
                  <span className="sr-only">Open</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {leadsLoading &&
              [0, 1, 2, 3, 4].map((row) => (
                <tr key={`skeleton-${row}`} aria-hidden="true">
                  {Array.from({ length: columns }, (_, cell) => (
                    <td key={cell}>
                      <div className="skeleton" style={{ width: cell === 0 ? 150 : 70 }} />
                    </td>
                  ))}
                </tr>
              ))}

            {!leadsLoading && leadsError && (
              <tr className="table-state">
                <td colSpan={columns}>
                  <div className="state error" role="alert">
                    <Icon name="alert" />
                    <strong>Leads could not be loaded</strong>
                    <span>{leadsError}</span>
                    <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>
                      Reload page
                    </button>
                  </div>
                </td>
              </tr>
            )}

            {!leadsLoading &&
              !leadsError &&
              rows.map((lead) => (
                <tr key={lead.id} className={`clickable ${getFollowUpState(lead, now) === "overdue" && !CLOSED_STATUSES.includes(lead.status) ? "is-overdue" : ""}`} onClick={() => openLead(lead)}>
                  <td>
                    {renderPerson(
                      lead,
                      compact ? lead.lead_code : `${lead.lead_code} · ${(lead.phone || "").replace(/\s+/g, "")}`
                    )}
                  </td>
                  <td>
                    <StatusBadge status={lead.status} />
                  </td>
                  {!compact && <td>{psychologistLabel(lead)}</td>}
                  <td>{lead.assigned_staff || <span className="muted-cell">Unassigned</span>}</td>
                  <td>{renderDue(lead)}</td>
                  {!compact && <td>{lead.source}</td>}
                  {!compact && <td className="muted-cell">{updatedByLabel(lead)}</td>}
                  <td className="muted-cell num">{formatDate(lead.created_at)}</td>
                  {!compact && (
                    <td className="right">
                      <button
                        type="button"
                        className="row-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          openLead(lead);
                        }}
                        aria-label={`Open ${lead.full_name}`}
                      >
                        <Icon name="chevronRight" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}

            {!leadsLoading && !leadsError && rows.length === 0 && (
              <tr className="table-state">
                <td colSpan={columns}>
                  {totalLeads === 0 ? (
                    <div className="state">
                      <Icon name="inbox" />
                      <strong>No leads yet</strong>
                      <span>New enquiries you add will appear here.</span>
                      <button type="button" className="btn btn-primary btn-sm" onClick={openAddForm}>
                        <Icon name="plus" /> Add lead
                      </button>
                    </div>
                  ) : (
                    <div className="state">
                      <Icon name="search" />
                      <strong>No leads match these filters</strong>
                      <span>Try another search, status or source.</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSearch("");
                          setStatusFilter("All");
                          setSourceFilter("All");
                          setOnlyMine(false);
                        }}
                      >
                        Clear filters
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  function renderFollowUpTable(items, { showActions = true } = {}) {
    return (
      <div className="table-wrap">
        <table className="table sticky-first">
          <thead>
            <tr>
              <th scope="col">Lead</th>
              <th scope="col">Due</th>
              <th scope="col">Status</th>
              <th scope="col">Assigned staff</th>
              {showActions && (
                <th scope="col" className="right">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((lead) => {
              const busy = followUpBusyIds.includes(lead.id);
              return (
                <tr key={lead.id}>
                  <td>
                    <button type="button" className="link-btn quiet" onClick={() => openLead(lead)} style={{ textAlign: "left" }}>
                      {renderPerson(lead, `${lead.source} · ${(lead.phone || "").replace(/\s+/g, "")}`)}
                    </button>
                  </td>
                  <td>{lead.next_follow_up_at ? renderDue(lead) : <span className="muted-cell">Not scheduled</span>}</td>
                  <td>
                    <StatusBadge status={lead.status} />
                  </td>
                  <td>{lead.assigned_staff || <span className="muted-cell">Unassigned</span>}</td>
                  {showActions && (
                    <td>
                      <div className="actions">
                        {lead.next_follow_up_at ? (
                          <>
                            <button
                              type="button"
                              className="mini-button"
                              disabled={busy}
                              onClick={() => runFollowUpAction(lead, completeFollowUp)}
                            >
                              <Icon name="check" /> Done
                            </button>
                            <button
                              type="button"
                              className="mini-button"
                              disabled={busy}
                              onClick={() => runFollowUpAction(lead, snoozeFollowUp)}
                            >
                              Tomorrow
                            </button>
                          </>
                        ) : (
                          <button type="button" className="mini-button" onClick={() => openLead(lead, "edit")}>
                            Schedule
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  /* ----- dashboard ----- */

  function dashPanel(title, sub, body, { action, className = "" } = {}) {
    return (
      <section className={`dash-card ${className}`}>
        <header className="dash-card-head">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          {action}
        </header>
        <div className="dash-card-body">{body}</div>
      </section>
    );
  }

  // What the charts say while leads are still loading or failed to load, instead of a misleading "no data".
  function chartEmptyProps(fallbackTitle, fallbackText) {
    if (leadsError) return { emptyTitle: "Could not load leads", emptyText: leadsError };
    if (leadsLoading) return { emptyTitle: "Loading leads…", emptyText: "" };
    return { emptyTitle: fallbackTitle, emptyText: fallbackText };
  }

  function rangeOption() {
    return RANGE_OPTIONS.find((item) => item.id === dashRange) || RANGE_OPTIONS[1];
  }

  function deltaText(a, option) {
    const diff = a.total - a.previousCount;
    if (a.previousCount === 0) return a.total ? "none in the previous period" : "none in the previous period either";
    if (diff === 0) return "same as the previous period";
    return `${diff > 0 ? "▲" : "▼"} ${Math.abs(diff)} vs previous ${option.label}`;
  }

  function renderRecentLeadsCard() {
    const term = dashSearch.trim().toLowerCase();
    const digits = term.replace(/\s+/g, "");
    const rows = [...leads]
      .filter(
        (lead) =>
          !term ||
          [lead.full_name, lead.email, lead.lead_code, lead.source, lead.status].some((field) => (field || "").toLowerCase().includes(term)) ||
          (digits && (lead.phone || "").replace(/\s+/g, "").includes(digits))
      )
      .sort((x, y) => new Date(y.created_at) - new Date(x.created_at))
      .slice(0, 6);

    return (
      <section className="dash-card">
        <header className="dash-card-head dash-list-head">
          <div>
            <h2>Recent leads</h2>
          </div>
          <div className="dash-list-tools">
            <label className="dash-search">
              <Icon name="search" />
              <span className="sr-only">Search recent leads</span>
              <input type="search" placeholder="Search" value={dashSearch} onChange={(event) => setDashSearch(event.target.value)} />
            </label>
            <button type="button" className="dash-icon-btn round" onClick={() => goToLeads("All")} aria-label="All leads" title="All leads">
              <Icon name="arrowUpRight" />
            </button>
          </div>
        </header>
        <div className="dash-list-body">{renderLeadsTable(rows, { compact: true })}</div>
      </section>
    );
  }

  function renderDashboardHero() {
    const a = analytics;
    const option = rangeOption();
    const total = a ? a.total : 0;
    const confirmed = a ? a.byStatus[CONFIRMED_STATUS] || 0 : 0;
    const lost = a ? a.byStatus[LOST_STATUS] || 0 : 0;
    const enquiries = a ? a.byStatus[DEFAULT_STATUS] || 0 : 0;
    const pending = leadsLoading || !a;

    const kpis = [
      { label: "Total leads", value: total, icon: "users", status: "All" },
      { label: "New enquiries", value: enquiries, icon: "inbox", status: DEFAULT_STATUS },
      { label: "Confirmed", value: confirmed, icon: "userCheck", status: CONFIRMED_STATUS },
      { label: "Lost", value: lost, icon: "alert", status: LOST_STATUS },
    ];

    return (
      <section className="dash-hero" aria-label="Overview">
        <div className="dash-hero-main">
          <h1 className="dash-greeting">
            {getGreeting(now)}
            {firstName ? `, ${firstName}` : ""}
          </h1>
          <p className="dash-date">
            {now ? `It's ${now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}` : "Today"}
          </p>
          <div className="dash-hero-rule" aria-hidden="true" />
          <div className="dash-kpis">
            {kpis.map((kpi) => (
              <button
                key={kpi.label}
                type="button"
                className="dash-kpi"
                onClick={() => (kpi.page ? navigateTo(kpi.page) : goToLeads(kpi.status))}
              >
                <span className="dash-kpi-value">
                  <span className="dash-kpi-icon" aria-hidden="true">
                    <Icon name={kpi.icon} />
                  </span>
                  {pending && !kpi.live ? "…" : kpi.value}
                </span>
                <span className="dash-kpi-label">{kpi.label}</span>
              </button>
            ))}
          </div>
          <p className="dash-kpi-note">
            Lead counts cover the last {option.label}
            {a && !leadsLoading ? ` (${deltaText(a, option)})` : ""}.
          </p>
        </div>

        <div className="dash-hero-side">
          <div className="dash-hero-tools">
            <RangeTabs
              label="Leads counted"
              value={dashScope}
              onChange={setDashScope}
              options={[
                { id: "all", short: "All", title: "Every lead in the CRM" },
                { id: "mine", short: "Mine", title: "Leads assigned to or updated by you" },
              ]}
            />
            <RangeTabs value={dashRange} onChange={setDashRange} options={RANGE_OPTIONS.map((item) => ({ ...item, title: `Last ${item.label}` }))} />
          </div>
          <ArcGauge
            value={confirmed}
            total={leadsLoading ? 0 : total}
            label="Lead conversion"
            caption={leadsLoading ? "Loading leads…" : total ? `${confirmed} of ${total} leads confirmed` : "No leads in this period"}
          />
        </div>
      </section>
    );
  }

  function renderTrendCard() {
    const a = analytics;
    const option = rangeOption();
    return (
      <section className="dash-card dash-trend">
        <header className="dash-trend-head">
          <div>
            <span className="dash-figure">
              <span className="dash-kpi-icon" aria-hidden="true">
                <Icon name="chart" />
              </span>
              {a && !leadsLoading ? a.total : "…"}
            </span>
            <p>New leads · last {option.label}</p>
          </div>
          <button type="button" className="dash-icon-btn round" onClick={() => navigateTo("Reports")} aria-label="Open reports" title="Open reports">
            <Icon name="arrowUpRight" />
          </button>
        </header>
        {a && a.total > 0 && (
          <Legend
            items={[
              { label: `New leads per ${option.unit}`, color: "var(--chart-1)" },
              { label: "Now confirmed", color: "var(--chart-2)" },
            ]}
          />
        )}
        {a && (
          <LineChart
            height={170}
            data={a.trend}
            series={[
              { id: "leads", label: "New leads", color: "var(--chart-1)" },
              { id: "confirmed", label: "Now confirmed", color: "var(--chart-2)" },
            ]}
            {...chartEmptyProps("No leads in this period", `Nothing was added in the last ${option.label}. Try a longer range.`)}
          />
        )}
      </section>
    );
  }

  function renderStatusCard() {
    const a = analytics;
    const tone = (status) => (status === CONFIRMED_STATUS ? "accent" : CLOSED_STATUSES.includes(status) ? "dark" : "muted");
    return (
      <section className="dash-card dash-status">
        <header className="dash-card-head">
          <div>
            <h2>Lead status</h2>
          </div>
          <button type="button" className="dash-icon-btn round" onClick={() => goToLeads("All")} aria-label="Open leads" title="Open leads">
            <Icon name="arrowUpRight" />
          </button>
        </header>
        <div className="dash-status-total">
          <strong>{a && !leadsLoading ? a.total : "…"}</strong>
          <span>Leads in period</span>
        </div>
        {a && (
          <StatusColumns
            height={244}
            rows={STATUSES.map((status) => ({ key: status, label: status, value: a.byStatus[status] || 0, tone: tone(status) }))}
            total={leadsLoading ? 0 : a.total}
            onSelect={(row) => goToLeads(row.key)}
            {...chartEmptyProps("No leads in this period", "Statuses will chart here.")}
          />
        )}
      </section>
    );
  }

  function renderDashboardAnalytics() {
    if (!analytics) return null;
    const a = analytics;
    const rangeName = `last ${a.period.option.label}`;
    const perUnit = a.period.option.unit;
    const noLeads = chartEmptyProps("No leads in this period", `Nothing was added in the ${rangeName}. Try a longer range.`);

    return (
      <div className="dash-grid quarters">
        {dashPanel(
          "Lead sources",
          "Where this period's leads came from.",
          <BarList ariaLabel="Leads by source" rows={a.sources} total={a.total} {...noLeads} />
        )}
        {dashPanel(
          "Psychologist performance",
          "Assigned vs confirmed leads in this period.",
          <>
            <GroupedBars
              rows={a.psychologistRows}
              series={[
                { id: "assigned", label: "Assigned", color: "var(--chart-1)" },
                { id: "confirmed", label: "Confirmed", color: "var(--chart-2)" },
              ]}
              {...chartEmptyProps("No assigned leads", `No lead from the ${rangeName} has a psychologist yet.`)}
            />
            {a.unassignedCount > 0 && (
              <p className="dash-note">
                {a.unassignedCount} open lead{a.unassignedCount > 1 ? "s" : ""} in this period without a psychologist.
              </p>
            )}
          </>
        )}
        {dashPanel(
          "Appointments",
          "Sessions scheduled in this period.",
          <>
            <div className="dash-rings">
              <RingGauge
                size={108}
                stroke={9}
                value={a.completed}
                total={a.resolved}
                label="Completed"
                caption={a.resolved ? `${a.completed} of ${a.resolved} finished` : "None finished yet"}
              />
              <RingGauge
                size={108}
                stroke={9}
                color="var(--chart-2)"
                value={a.confirmedBooked}
                total={a.confirmedTotal}
                label="Booked"
                caption={a.confirmedTotal ? `${a.confirmedBooked} of ${a.confirmedTotal} confirmed` : "No confirmed leads"}
              />
            </div>
            <LineChart
              height={110}
              data={a.appointmentTrend}
              series={[{ id: "booked", label: "Appointments", color: "var(--chart-1)" }]}
              ariaLabel={`Appointments per ${perUnit}: ${a.appointmentTrend.map((row) => `${row.full} ${row.booked}`).join(", ")}`}
              emptyTitle="No appointments in this period"
              emptyText="Booked sessions will chart here."
            />
            <ul className="dash-chips" aria-label="Appointments by status">
              {a.appointmentStatus.map((row) => (
                <li key={row.key}>
                  {row.label} <b>{row.value}</b>
                </li>
              ))}
            </ul>
          </>
        )}
        {dashPanel(
          "Follow-up progress",
          "Open leads in the current scope.",
          <div className="meters">
            <ProgressMeter label="Follow-ups on schedule" value={a.onSchedule} total={a.withFollowUp} hint="not overdue" />
            <ProgressMeter label="Open leads with a follow-up planned" value={a.withFollowUp} total={a.openLeads} hint="open leads" />
            <ProgressMeter label="Appointments resolved" value={a.resolved} total={a.appointmentCount} hint="completed, cancelled or missed" />
          </div>
        )}
      </div>
    );
  }

  function countBy(getKey) {
    const map = new Map();
    leads.forEach((lead) => {
      const key = getKey(lead);
      if (key) map.set(key, (map.get(key) || 0) + 1);
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }

  function renderBreakdown(title, rows, emptyText, firstColumn) {
    const total = rows.reduce((sum, [, count]) => sum + count, 0);
    return (
      <section className="section">
        <div className="section-head">
          <h2>{title}</h2>
        </div>
        <div className="panel">
          {rows.length === 0 ? (
            <p className="list-empty">{emptyText}</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{firstColumn}</th>
                    <th scope="col" className="right">
                      Leads
                    </th>
                    <th scope="col" style={{ width: "40%" }}>
                      Share
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([key, count]) => (
                    <tr key={key}>
                      <td className="wrap">{STATUSES.includes(key) ? <StatusBadge status={key} /> : key}</td>
                      <td className="right num">{count}</td>
                      <td>
                        <div className="bar-track" aria-label={`${Math.round((count / total) * 100)}%`}>
                          <span style={{ width: `${(count / total) * 100}%` }} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    );
  }

  /* ----- render ----- */

  const navItems = CRM_NAV.map((item) =>
    item.id === "Leads"
      ? {
          ...item,
          count: attentionCount || undefined,
          countTone: followUps.overdue.length ? "overdue" : undefined,
          countLabel: followUps.overdue.length ? "follow-ups need attention, some overdue" : "follow-ups need attention",
        }
      : item
  );
  const confirmedShare = totalLeads ? Math.round((confirmedCount / totalLeads) * 100) : 0;
  const nextAppointments = [...upcomingAppointments]
    .filter((item) => !now || new Date(item.starts_at).getTime() >= now.getTime() - 15 * 60000)
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  const firstName = (currentStaff.name || "").split(" ")[0];
  // Today at the clinic: the same slot and capacity rules as the Follow-ups page.
  const todayDays =
    now && schedulingState === "ready"
      ? scheduleForDay(
          psychologists.filter((item) => item.active),
          startOfDay(now),
          {
            availability,
            appointments,
            blocks,
            slotMinutes: slotDefaults.durationMinutes,
            bufferMinutes: slotDefaults.bufferMinutes,
            now,
          }
        )
      : [];
  // Tomorrow, for the "fewer than 4 sessions" alert on the staff dashboard.
  const tomorrowDays =
    now && schedulingState === "ready"
      ? scheduleForDay(
          psychologists.filter((item) => item.active),
          new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1),
          {
            availability,
            appointments,
            blocks,
            slotMinutes: slotDefaults.durationMinutes,
            bufferMinutes: slotDefaults.bufferMinutes,
            now,
          }
        )
      : [];
  const today = daySummary(todayDays);
  const leaveNames = todayDays
    .filter((day) => day.onLeave)
    .map((day) => day.psychologist.name)
    .join(", ");

  // Notifications come from real CRM records; changes made in this tab are listed under "Just now".
  // Guide steps open the matching screen or form in place.
  function goToStep(id) {
    if (id === "add-lead") openAddForm();
    else if (id === "follow-up") navigateTo("Follow Ups");
    else if (id === "confirm") goToLeads("Yet to Confirm");
    else if (id === "book") navigateTo("Dashboard");
    else if (id === "leave") router.push("/follow-ups");
    else if (id === "follow-ups") router.push("/follow-ups");
  }

  const headerActions = (
    <>
    <HelpButton onStep={goToStep} />
    <NotificationCenter
      onNavigate={(href) => {
        const view = href.startsWith("/?view=") ? decodeURIComponent(href.slice(7)) : null;
        if (view && CRM_VIEWS.includes(view)) navigateTo(view);
        else router.push(href);
      }}
    />
    </>
  );

  const VIEW_TITLES = { "Follow Ups": "Follow-up calls", Confirmed: "Appointment list" };
  const pageTitle = VIEW_TITLES[activePage] || (CRM_NAV.find((item) => item.id === activePage) || {}).label || activePage;
  const appointmentTabs = (
    <PageTabs
      label="Appointments"
      activeId={activePage}
      onSelect={(id) => (id === "Sessions" ? router.push("/sessions") : openPage(id))}
      items={[
        { id: "Appointments", label: "Calendar" },
        { id: "Confirmed", label: "Appointment list", count: upcomingAppointments.length },
        { id: "Sessions", label: "Sessions" },
      ]}
    />
  );

  return (
    <AppShell
      nav={navItems}
      activeId={crmSectionOf(activePage)}
      onNavigate={openPage}
      workspaceLabel="Client relations"
      crumbs={activePage === "Dashboard" ? [{ label: "Dashboard" }] : [{ label: "Dashboard", onClick: () => openPage("Dashboard") }, { label: pageTitle }]}
      headerActions={headerActions}
      user={{ name: currentStaff.name, email: currentStaff.email, roleLabel: roleLabel(currentStaff.role) }}
    >
      {activePage === "Dashboard" && (
        <ClinicDashboard
          now={now}
          greeting={getGreeting(now)}
          firstName={firstName}
          leads={leads}
          leadsLoading={leadsLoading}
          clients={clients}
          appointments={appointments}
          schedulingReady={schedulingState === "ready" && Boolean(now)}
          todayDays={todayDays}
          tomorrowDays={tomorrowDays}
          activityLog={activityLog}
          canBook={canScheduleAppointments}
          onAddLead={openAddForm}
          onBook={() => openBooking()}
          onOpenLead={(lead) => openLead(lead)}
          onOpenClient={(id) => router.push(`/clients/${id}`)}
          onSeeCalls={() => navigateTo("Follow Ups")}
          onSeeCalendar={() => navigateTo("Appointments")}
          onSeeAppointments={() => navigateTo("Confirmed")}
          onSeeSchedule={() => router.push("/follow-ups")}
          onSeeFollowUps={() => router.push("/follow-ups")}
          onSeeReminders={openReminders}
          notify={flash}
        />
      )}
      {activePage === "Dashboard" && <div className="cd-leads">{renderRecentLeadsCard()}</div>}

      {activePage === "Leads" && (
        <>
          <header className="page-head">
            <div>
              <h1>Leads</h1>
              <p>
                {totalLeads} leads · {activeCount} open · {lostCount} lost
              </p>
            </div>
            <div className="page-actions">
              <button type="button" className="btn btn-primary" onClick={openAddForm}>
                <Icon name="plus" /> Add lead
              </button>
            </div>
          </header>

          <section className="panel" aria-label="Lead list">
            <div className="tabs" role="tablist" aria-label="Filter by status">
              {["All", ...STATUSES].map((status) => (
                <button
                  key={status}
                  type="button"
                  role="tab"
                  className={`tab ${status === LOST_STATUS ? "tab-closed" : ""}`}
                  aria-selected={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                  title={status === LOST_STATUS ? "Leads that are not going ahead. Lost is final." : undefined}
                >
                  {status === "All" ? "All" : status === LOST_STATUS ? "Lost (closed)" : status}
                  <span className="tab-count">{status === "All" ? totalLeads : statusCounts[status]}</span>
                </button>
              ))}
            </div>

            <div className="toolbar">
              <label className="search">
                <Icon name="search" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name, phone, ID, staff"
                  aria-label="Search leads"
                />
              </label>
              <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} aria-label="Filter by source">
                <option value="All">All sources</option>
                {[...new Set([...SOURCES, ...leads.map((lead) => lead.source).filter(Boolean)])].map((source) => (
                  <option key={source} value={source}>
                    {source}
                  </option>
                ))}
              </select>
              <div className="seg" role="group" aria-label="Whose leads">
                <button type="button" aria-pressed={!onlyMine} onClick={() => setOnlyMine(false)}>
                  Everyone
                </button>
                <button type="button" aria-pressed={onlyMine} onClick={() => setOnlyMine(true)}>
                  Mine <span className="tab-count">{myLeadIds.size}</span>
                </button>
              </div>
              <div className="lead-date-filter">
                <select value={leadDateField} onChange={(event) => setLeadDateField(event.target.value)} aria-label="Which date">
                  <option value="created_at">Added on</option>
                  <option value="next_follow_up_at">Follow-up on</option>
                </select>
                <input
                  type="date"
                  aria-label="Date"
                  value={leadDay ? dateKey(leadDay) : ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    setLeadDay(value ? new Date(`${value}T00:00`) : null);
                  }}
                />
                {leadDay && (
                  <button type="button" className="link-btn" onClick={() => setLeadDay(null)}>
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-sm ${leadCalOpen ? "btn-primary" : ""}`}
                  aria-pressed={leadCalOpen}
                  onClick={() => setLeadCalOpen((open) => !open)}
                >
                  <Icon name="calendar" /> Calendar
                </button>
              </div>
              <span className="spacer" />
              <span className="count" aria-live="polite">
                {filteredLeads.length === totalLeads ? `${totalLeads} leads` : `${filteredLeads.length} of ${totalLeads}`}
              </span>
            </div>

            {leadCalOpen && (
              <div className="lead-cal">
                <MonthGrid
                  anchor={leadCalAnchor || monthStartOf(leadDay || now || new Date(2026, 0, 1))}
                  onAnchorChange={setLeadCalAnchor}
                  selected={leadDay}
                  today={now ? startOfDay(now) : null}
                  getMeta={(day) => ({ count: leadDayCounts.get(day.getTime()) || 0 })}
                  onSelect={(day) => setLeadDay((current) => (current && isSameDay(current, day) ? null : day))}
                  legend={leadDateField === "created_at" ? "Leads added that day" : "Follow-ups due that day"}
                />
              </div>
            )}

            {renderLeadsTable(filteredLeads)}
          </section>
        </>
      )}

      {activePage === "Follow Ups" && (
        <>
          <header className="page-head">
            <div>
              <h1>Follow-up calls</h1>
              <p>Every scheduled conversation, in the order it needs attention.</p>
            </div>
            <div className="page-actions">
              <button type="button" className="btn btn-primary" onClick={openAddForm}>
                <Icon name="plus" /> Add lead
              </button>
            </div>
          </header>

          <section className="kpis" aria-label="Follow-up summary">
            <div className="kpi">
              <span className="kpi-label">Overdue</span>
              <span className="kpi-value">{followUps.overdue.length}</span>
              <span className={`kpi-meta ${followUps.overdue.length ? "warn" : ""}`}>{followUps.overdue.length ? "Needs action" : "Nothing overdue"}</span>
            </div>
            <div className="kpi">
              <span className="kpi-label">Due today</span>
              <span className="kpi-value">{followUps.today.length}</span>
              <span className="kpi-meta">Before end of day</span>
            </div>
            <div className="kpi">
              <span className="kpi-label">Upcoming</span>
              <span className="kpi-value">{followUps.upcoming.length}</span>
              <span className="kpi-meta">Scheduled later</span>
            </div>
            <div className="kpi">
              <span className="kpi-label">No date set</span>
              <span className="kpi-value">{followUps.unscheduled.length}</span>
              <span className="kpi-meta">Open leads</span>
            </div>
          </section>

          {followUpTotal > 0 && (
            <section className="panel" aria-label="Filter follow-ups">
              <div className="toolbar">
                <label className="search">
                  <Icon name="search" />
                  <input
                    type="search"
                    value={followUpSearch}
                    onChange={(event) => setFollowUpSearch(event.target.value)}
                    placeholder="Search name, phone, ID, staff"
                    aria-label="Search follow-ups"
                  />
                </label>
                <select value={followUpStatus} onChange={(event) => setFollowUpStatus(event.target.value)} aria-label="Filter by status">
                  <option value="All">All statuses</option>
                  {/* Closed leads (Not Interested, Lost Lead) never appear here. */}
                  {STATUSES.filter((status) => !CLOSED_STATUSES.includes(status)).map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
                <select value={followUpStaff} onChange={(event) => setFollowUpStaff(event.target.value)} aria-label="Filter by assigned staff">
                  <option value="All">All staff</option>
                  <option value="">Unassigned</option>
                  {staffOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <span className="spacer" />
                <span className="count" aria-live="polite">
                  {followUpFiltersActive ? `${followUpShown} of ${followUpTotal}` : `${followUpTotal} leads`}
                </span>
              </div>
            </section>
          )}

          {[
            { title: "Overdue", items: followUpsFiltered.overdue },
            { title: "Due today", items: followUpsFiltered.today },
            { title: "Upcoming", items: followUpsFiltered.upcoming },
            { title: "Needs a follow-up date", items: followUpsFiltered.unscheduled },
          ].map((group) =>
            group.items.length > 0 ? (
              <section className="section" key={group.title}>
                <div className="section-head">
                  <h2>
                    {group.title} <span className="muted num">{group.items.length}</span>
                  </h2>
                </div>
                <div className="panel">{renderFollowUpTable(group.items)}</div>
              </section>
            ) : null
          )}

          {openFollowUpCount === 0 && followUps.unscheduled.length === 0 && (
            <div className="panel">
              <div className="state">
                <Icon name="checkCircle" />
                <strong>You are all caught up</strong>
                <span>No follow-ups are scheduled right now.</span>
              </div>
            </div>
          )}

          {followUpTotal > 0 && followUpShown === 0 && (
            <div className="panel">
              <div className="state">
                <Icon name="search" />
                <strong>No follow-ups match these filters</strong>
                <span>Try another search, status or staff member.</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setFollowUpSearch("");
                    setFollowUpStatus("All");
                    setFollowUpStaff("All");
                  }}
                >
                  Clear filters
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {(activePage === "Appointments" || activePage === "Confirmed") && (
        <>
          {appointmentTabs}
          <header className="page-head">
            <div>
              <h1>{activePage === "Appointments" ? "Appointments" : "Appointment list"}</h1>
            </div>
            {canScheduleAppointments && (
              <div className="page-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    activePage === "Appointments" && shownDay && now && shownDay >= startOfDay(now)
                      ? setBookingDialog({ mode: "book", preset: { day: shownDay } })
                      : openBooking()
                  }
                >
                  <Icon name="plus" /> Book appointment
                </button>
              </div>
            )}
          </header>

          {schedulingState === "missing" && (
            <div className="notice" role="status">
              <Icon name="info" />
              <div>
                <strong>Scheduling isn&apos;t set up yet</strong>
                Appointments can&apos;t be booked or saved until the database setup is finished. Please let your administrator know.
              </div>
            </div>
          )}
          {schedulingState === "error" && (
            <div className="notice" role="alert">
              <Icon name="alert" />
              <div>
                <strong>Could not load appointments</strong>
                Check your connection.{" "}
                <button type="button" className="link-btn" onClick={() => setSchedulingReload((value) => value + 1)}>
                  Try again
                </button>
              </div>
            </div>
          )}

        </>
      )}

      {activePage === "Appointments" && (
        <div className="ap-wrap">
          <div className="ap-top">
            <div className="ap-side">
              {!isPsychologistUser && (
                <select
                  className="appt-filter"
                  aria-label="Psychologist"
                  value={calPsychologist}
                  onChange={(event) => setCalPsychologist(event.target.value)}
                >
                  <option value="all">All psychologists</option>
                  {schedulablePsychologists.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              )}
              <div className="panel appt-cal">
                <MonthGrid
                  anchor={calAnchor || (now ? new Date(now.getFullYear(), now.getMonth(), 1) : new Date(2026, 0, 1))}
                  onAnchorChange={setCalAnchor}
                  selected={shownDay}
                  today={now ? startOfDay(now) : null}
                  getMeta={calendarMeta}
                  onSelect={setCalDay}
                />
              </div>
            </div>

            <section className="panel ap-day" aria-label="Sessions on the chosen day">
              {shownDay ? (
                <>
                  <div className="ap-day-head">
                    <h2>
                      {now && isSameDay(shownDay, now) ? "Today, " : ""}
                      {shownDay.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
                    </h2>
                    <div className="ap-nav">
                      <button type="button" className="appt-btn" aria-label="Previous day" onClick={() => moveCalDay(-1)}>
                        <Icon name="chevronLeft" />
                      </button>
                      {now && !isSameDay(shownDay, now) && (
                        <button type="button" className="appt-btn" onClick={() => moveCalDay(0)}>
                          Today
                        </button>
                      )}
                      <button type="button" className="appt-btn" aria-label="Next day" onClick={() => moveCalDay(1)}>
                        <Icon name="chevronRight" />
                      </button>
                    </div>
                  </div>
                  {dayStats.total > 0 && (
                    <>
                      <div className="ap-progress">
                        <span>
                          <b>{dayStats.completed}</b> of {dayStats.total - dayStats.closed} done
                        </span>
                        <span className="ap-bar" aria-hidden="true">
                          <i style={{ width: `${dayStats.total - dayStats.closed ? Math.round((dayStats.completed / (dayStats.total - dayStats.closed)) * 100) : 0}%` }} />
                        </span>
                      </div>
                      <div className="ap-chips">
                        <span className="ap-chip"><b>{dayStats.awaiting}</b>Awaiting</span>
                        <span className="ap-chip"><b>{dayStats.confirmed}</b>Confirmed</span>
                        <span className="ap-chip"><b>{dayStats.completed}</b>Completed</span>
                        {dayStats.closed > 0 && <span className="ap-chip"><b>{dayStats.closed}</b>Cancelled or missed</span>}
                      </div>
                    </>
                  )}
                  {renderAppointmentTable(dayItems, "No sessions on this day.", {
                    clock24: true,
                    extraFor: arrivalFor,
                    kindFor: (item) => {
                      const sessionType = calDayTypes.map[item.id];
                      return calDayTypes.key === calDayKey && sessionType ? sessionType === "Follow-up" : null;
                    },
                  })}
                </>
              ) : (
                <p className="appt-empty">Loading…</p>
              )}
            </section>
          </div>

          {!isPsychologistUser && (
            <AppointmentReminders
              appointments={appointments}
              now={now}
              psychologistNames={psychologistNames}
              notify={flash}
              onReschedule={canScheduleAppointments ? openReminderReschedule : null}
            />
          )}
        </div>
      )}

      {activePage === "Confirmed" && (
        <>
          <div className="ap-filters" role="group" aria-label="Filter appointments">
            <select aria-label="Date" value={listRange} onChange={(event) => setListRange(event.target.value)}>
              <option value="upcoming">Upcoming</option>
              <option value="today">Today</option>
              <option value="tomorrow">Tomorrow</option>
              <option value="week">Next 7 days</option>
              <option value="date">Pick a date</option>
              <option value="past">Past</option>
              <option value="all">All dates</option>
            </select>
            {listRange === "date" && (
              <input type="date" aria-label="Date" value={listDate} onChange={(event) => setListDate(event.target.value)} />
            )}
            <select aria-label="Status" value={listStatus} onChange={(event) => setListStatus(event.target.value)}>
              <option value="all">All statuses</option>
              {["Scheduled", "Confirmed", "Completed", "Missed", "Cancelled", "Rescheduled"].map((status) => (
                <option key={status} value={status}>
                  {APPOINTMENT_STATUS_LABEL[status] || status}
                </option>
              ))}
            </select>
            {!isPsychologistUser && (
              <select aria-label="Psychologist" value={listPsychologist} onChange={(event) => setListPsychologist(event.target.value)}>
                <option value="all">All psychologists</option>
                {schedulablePsychologists.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            )}
            <input type="search" placeholder="Search client" aria-label="Search client" value={listSearch} onChange={(event) => setListSearch(event.target.value)} />
          </div>
          <p className="ap-count">
            {listItems.length} appointment{listItems.length === 1 ? "" : "s"}
          </p>
          <div className="panel">{renderAppointmentTable(listItems, "No appointments match these filters.")}</div>

          {confirmedWithoutBooking.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2>
                  Confirmed, not booked <span className="muted num">{confirmedWithoutBooking.length}</span>
                </h2>
              </div>
              <div className="panel">
                {renderLeadTable(confirmedWithoutBooking, "", (lead) =>
                  canScheduleAppointments ? (
                    <button type="button" className="appt-btn dark" onClick={() => openBooking(lead)}>
                      Book
                    </button>
                  ) : null
                )}
              </div>
            </section>
          )}
        </>
      )}

      {activePage === "Reports" && (
        <>
          <header className="page-head">
            <div>
              <h1>Reports</h1>
              <p>
                {reportTab === "leads"
                  ? "Where leads come from, how psychologists convert them, why leads are lost and who handles them."
                  : reportTab === "incentives"
                    ? "Sessions required, completed and remaining against each psychologist's incentive target."
                    : "Every booked follow-up session, by psychologist and status."}
              </p>
            </div>
          </header>

          <PageTabs
            label="Reports"
            activeId={reportTab}
            onSelect={setReportTab}
            items={[
              { id: "leads", label: "Leads" },
              { id: "followups", label: "Follow-up sessions" },
            ]}
          />

          {reportTab === "leads" && (
            <div className="dash report-trends">
              <div className="report-trend-tools">
                <RangeTabs
                  label="Leads counted"
                  value={dashScope}
                  onChange={setDashScope}
                  options={[
                    { id: "all", short: "All", title: "Every lead in the CRM" },
                    { id: "mine", short: "Mine", title: "Leads assigned to or updated by you" },
                  ]}
                />
                <RangeTabs value={dashRange} onChange={setDashRange} options={RANGE_OPTIONS.map((item) => ({ ...item, title: `Last ${item.label}` }))} />
              </div>
              {renderDashboardAnalytics()}
            </div>
          )}

          {reportTab === "followups" && <FollowUpReport psychologistNames={psychologistNames} onOpenClient={(id) => router.push(`/clients/${id}`)} />}

          {reportTab === "leads" && (
          <>
          <div className="split even">
            {renderBreakdown(
              "Why leads were lost",
              countBy((lead) => (lead.status === LOST_STATUS ? parseLostReason(lead.not_converted_reason).choice || "No reason recorded" : "")),
              "No lost leads.",
              "Reason"
            )}
            {renderBreakdown("Leads per staff member", countBy((lead) => (lead.assigned_staff || "").trim() || "Unassigned"), "No leads yet.", "Staff member")}
          </div>
          </>
          )}
        </>
      )}

      {showForm && (
        <AddLeadModal
          leads={leads}
          clients={clients}
          staffOptions={staffOptions}
          currentStaffName={currentStaff.name}
          onClose={() => setShowForm(false)}
          onCreate={handleCreateLead}
          saveState={createLeadState}
          phoneMatches={createLeadMatches}
          onCheckSave={() => runLeadSaver(leadSaver.check)}
          onDiscardSave={() => runLeadSaver(leadSaver.discard)}
          onStartNew={() => runLeadSaver(leadSaver.acknowledge)}
          onOpenSaved={handleOpenSavedLead}
          canConfirm={canEditStatuses}
          psychologists={psychologists}
          availability={availability}
          psychologistsState={psychologistsState}
          onRetryPsychologists={() => setPsychologistsReload((value) => value + 1)}
          booking={
            canScheduleAppointments && canEditStatuses
              ? {
                  psychologists: schedulablePsychologists,
                  services: services.filter((item) => item.is_active),
                  availability,
                  blocks,
                  appointments,
                  now,
                }
              : null
          }
        />
      )}

      {selectedLeadId && !selectedLead && (
        <Dialog
          titleId="lead-fetch-title"
          title={selectedLeadLoading ? "Loading lead" : "Could not load lead"}
          onClose={closeLeadDetails}
          small
          footer={
            selectedLeadError ? (
              <>
                <button type="button" className="btn" onClick={closeLeadDetails}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const lead = leads.find((item) => item.id === selectedLeadId);
                    if (lead) openLead(lead, selectedLeadTab);
                    else closeLeadDetails();
                  }}
                >
                  Try again
                </button>
              </>
            ) : null
          }
        >
          <div className="modal-body" role={selectedLeadError ? "alert" : "status"}>
            {selectedLeadError || (
              <>
                <div className="skeleton" style={{ width: "60%" }} />
                <div className="skeleton" style={{ width: "40%" }} />
              </>
            )}
          </div>
        </Dialog>
      )}

      {selectedLead && (
        <LeadDetailsModal
          key={selectedLead.id}
          lead={selectedLead}
          now={now}
          staffOptions={staffOptions}
          currentStaffName={currentStaff.name}
          canUpdateStatus={canEditStatuses}
          appointments={appointmentsByLead[selectedLead.id] || []}
          psychologistNames={psychologistNames}
          psychologists={psychologists}
          availability={availability}
          psychologistsState={psychologistsState}
          onRetryPsychologists={() => setPsychologistsReload((value) => value + 1)}
          assignmentSupported={assignmentSupported}
          appointmentActionsFor={actionsFor}
          canScheduleAppointments={canScheduleAppointments}
          hasClientProfile={clientsByLead.has(selectedLead.id)}
          linkedClient={linkedClientByLead.get(selectedLead.id) || null}
          ownClient={clients.find((item) => item.lead_id === selectedLead.id) || null}
          onFindPhoneMatches={findPhoneMatches}
          onLinkClient={handleLinkClient}
          onUnlinkClient={handleUnlinkClient}
          onOpenClient={(clientId) => router.push(`/clients/${clientId}`)}
          onRequestBooking={openBooking}
          onRequestConversion={openConversion}
          onAppointmentAction={runAppointmentAction}
          booking={{
            psychologists: schedulablePsychologists,
            services: services.filter((item) => item.is_active),
            availability,
            blocks,
            appointments,
            conversionClients,
          }}
          leadClient={clientsByLead.get(selectedLead.id) || null}
          onBookingSubmit={submitBooking}
          onClose={closeLeadDetails}
          onSave={handleSaveLead}
          onLoadActivities={loadLeadActivities}
          onLogActivity={logLeadActivity}
          activityRevision={activityRevisions[selectedLead.id] || 0}
          initialTab={selectedLeadTab}
          followUpBusy={followUpBusyIds.includes(selectedLead.id)}
          onCompleteFollowUp={(item) => runFollowUpAction(item, completeFollowUp)}
          onSnoozeFollowUp={(item) => runFollowUpAction(item, snoozeFollowUp)}
        />
      )}

      {bookingDialog && (
        <BookingModal
          key={
            bookingDialog.mode +
            (bookingDialog.appointment
              ? bookingDialog.appointment.id
              : bookingDialog.client
                ? bookingDialog.client.id
                : bookingDialog.lead
                  ? bookingDialog.lead.id
                  : "new")
          }
          mode={bookingDialog.mode}
          lockedClient={bookingDialog.client || null}
          lead={bookingDialog.lead || null}
          linkedClient={bookingDialog.linkedClient || null}
          phoneMatches={bookingDialog.phoneMatches || []}
          appointment={bookingDialog.appointment}
          preset={bookingDialog.preset || null}
          clients={clients.filter((item) => item.is_active)}
          psychologists={schedulablePsychologists}
          services={services.filter((item) => item.is_active)}
          availability={availability}
          blocks={blocks}
          appointments={appointments}
          now={now}
          onClose={() => setBookingDialog(null)}
          onSubmit={submitBooking}
        />
      )}

      {cancelTarget && (
        <ReasonDialog
          title="Cancel appointment"
          subtitle={`${cancelTarget.client_name}, ${formatDateTime(cancelTarget.starts_at)}. The record and its original time are kept; the slot becomes free.`}
          label="Reason for cancellation"
          confirmLabel="Cancel appointment"
          danger
          onClose={() => setCancelTarget(null)}
          onSubmit={submitCancellation}
        />
      )}

      {notice && (
        <div className={`toast ${noticeTone === "error" ? "error" : ""}`} role={noticeTone === "error" ? "alert" : "status"} aria-live="polite">
          <Icon name={noticeTone === "error" ? "alert" : "check"} /> {notice}
        </div>
      )}
    </AppShell>
  );
}
