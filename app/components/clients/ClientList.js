"use client";

import { useEffect, useMemo, useState } from "react";
import Icon from "../Icon";
import { Avatar, StatusPill } from "../AppointmentTable";
import { FollowUpStateBadge } from "../ui/StatusBadges";
import { listRecommendations, listSessions, recommendationState } from "../../lib/sessionsApi";
import { appointmentStatusLabel, sessionStatusLabel } from "../../lib/statusLabels";
import { ACTIVE_APPOINTMENT_STATUSES, describeAppointmentError, listAppointments } from "../../lib/appointmentsApi";
import { clientIdLabel, listClientFollowUpSessionCounts, listClients, matchesClientId } from "../../lib/clientsApi";
import { normalizePhone } from "../../lib/phone";
import { formatDate, formatTime } from "../../lib/leads";

/* Completed sessions (client_directory.total_sessions) and, of those, completed follow-up sessions. */
function SessionsCell({ client, followUpSessions }) {
  if (client.total_sessions === null || client.total_sessions === undefined) return <span className="muted">—</span>;
  return (
    <>
      <span className="num">{client.total_sessions}</span> completed
      {followUpSessions ? (
        <small className="muted block">
          <span className="num">{followUpSessions[client.id] || 0}</span> follow-up
        </small>
      ) : null}
    </>
  );
}

// Next follow-up for a client: recommended (with its date) or already booked.
function FollowUpCell({ followUp }) {
  if (!followUp) return <span className="muted">—</span>;
  if (followUp.status === "Scheduled") return <FollowUpStateBadge state="confirmed" />;
  return (
    <>
      <FollowUpStateBadge state={recommendationState(followUp) === "overdue" ? "overdue" : "open"} />
      <small className="muted block">For {formatDate(followUp.recommended_date)}</small>
    </>
  );
}

const STATUS_FILTERS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "inactive", label: "Inactive" },
];

// Search: name, email, city, service, referral source, phone (any formatting: spaces, +91, brackets) or Client ID
// (CL-XXXXXXXX, or the start / whole of the uuid).
export function clientMatches(client, rawTerm) {
  const term = rawTerm.trim().toLowerCase();
  if (!term) return true;
  if ([client.full_name, client.email, client.city, client.service_interest, client.referral_source].some((field) => (field || "").toLowerCase().includes(term))) {
    return true;
  }
  if (matchesClientId(client, term)) return true;
  const digits = term.replace(/\D/g, "");
  if (digits.length >= 3) {
    const phoneDigits = (client.phone || "").replace(/\D/g, "");
    const normalized = (client.phone_normalized || normalizePhone(client.phone) || "").replace(/\D/g, "");
    const wanted = (normalizePhone(term) || "").replace(/\D/g, "");
    if (phoneDigits.includes(digits) || normalized.includes(digits) || (wanted && normalized === wanted)) return true;
  }
  return false;
}

/* Client list for staff (all clients) and psychologists (own clients: psychologistId set, RLS enforces it).
   psychologistView shows what a psychologist needs at a glance: last session, next appointment and follow-up.
   Day 24: Client ID, email, referral source and Active/Inactive status; search by name, phone or Client ID; filter
   by status. onOpen(client) opens the client profile. */
export default function ClientList({ psychologistId = null, psychologistNames = {}, showPsychologist = true, psychologistView = false, onOpen }) {
  const [state, setState] = useState({ status: "loading", message: "" });
  const [clients, setClients] = useState([]);
  const [nextByClient, setNextByClient] = useState({});
  const [lastSessionByClient, setLastSessionByClient] = useState({});
  const [followUpByClient, setFollowUpByClient] = useState({});
  const [search, setSearch] = useState("");
  const [psychologistFilter, setPsychologistFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [reload, setReload] = useState(0);
  // Date-wise filter (My clients): clients with an appointment or session between these days (inclusive).
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [dateClients, setDateClients] = useState({ key: "", ids: null, error: "" });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const from = new Date();
        const [rows, upcoming, sessions, recs] = await Promise.all([
          listClients({ psychologistId }),
          listAppointments({ from, statuses: ACTIVE_APPOINTMENT_STATUSES, psychologistId }),
          psychologistView ? listSessions({ psychologistId, to: from }) : Promise.resolve([]),
          listRecommendations({ psychologistId, statuses: ["Open", "Scheduled"] }),
        ]);
        if (cancelled) return;
        const next = {};
        upcoming.forEach((item) => {
          if (!next[item.client_id]) next[item.client_id] = item;
        });
        // Sessions come newest first: the first past one per client is their last session.
        const last = {};
        sessions.forEach((item) => {
          if (item.status !== "Scheduled" && !last[item.client_id]) last[item.client_id] = item;
        });
        const followUps = {};
        recs.forEach((rec) => {
          if (!followUps[rec.client_id]) followUps[rec.client_id] = rec;
        });
        setClients(rows);
        setNextByClient(next);
        setLastSessionByClient(last);
        setFollowUpByClient(followUps);
        setState({ status: "ready", message: "" });
      } catch (error) {
        console.error("Failed to load clients:", error);
        if (!cancelled) setState({ status: "error", message: describeAppointmentError(error, "Could not load clients. Please try again.") });
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId, psychologistView, reload]);

  // Completed follow-up sessions per client (client_follow_up_session_counts). Loaded on its own so the list never
  // depends on it: if it fails or the view is missing, the Sessions column shows the completed total only.
  const [followUpSessionsByClient, setFollowUpSessionsByClient] = useState(null);
  useEffect(() => {
    let cancelled = false;
    listClientFollowUpSessionCounts()
      .then((map) => {
        if (!cancelled) setFollowUpSessionsByClient(map);
      })
      .catch((error) => {
        console.error("Failed to load follow-up session counts:", error);
        if (!cancelled) setFollowUpSessionsByClient(null);
      });
    return () => {
      cancelled = true;
    };
  }, [psychologistId, reload]);

  /* Basis of the date filter: an appointment of this psychologist starting on a day in the range, any status
     except Rescheduled (the replacement appointment counts instead). Every session belongs to an appointment, so
     this also covers sessions. Days are local (clinic) days. */
  const dateRangeError = dateFrom && dateTo && dateFrom > dateTo ? "The 'from' date must be on or before the 'to' date." : "";
  const dateKey = (dateFrom || dateTo) && !dateRangeError ? `${psychologistId}|${dateFrom}|${dateTo}|${reload}` : "";
  useEffect(() => {
    if (!dateKey) return undefined;
    let cancelled = false;
    const from = dateFrom ? new Date(`${dateFrom}T00:00`) : null;
    const to = dateTo ? new Date(`${dateTo}T00:00`) : null;
    if (to) to.setDate(to.getDate() + 1);
    listAppointments({ psychologistId, from, to })
      .then((items) => {
        if (cancelled) return;
        const ids = new Set(items.filter((item) => item.status !== "Rescheduled").map((item) => String(item.client_id)));
        setDateClients({ key: dateKey, ids, error: "" });
      })
      .catch((error) => {
        if (!cancelled) setDateClients({ key: dateKey, ids: null, error: describeAppointmentError(error, "Could not apply the date filter.") });
      });
    return () => {
      cancelled = true;
    };
  }, [dateKey, dateFrom, dateTo, psychologistId]);
  const dateFilterActive = Boolean(dateKey);
  const dateFilterReady = dateFilterActive && dateClients.key === dateKey;

  const rows = useMemo(
    () =>
      clients.filter((client) => {
        if (dateFilterActive) {
          if (!dateFilterReady || !dateClients.ids) return false;
          if (!dateClients.ids.has(String(client.id))) return false;
        }
        if (psychologistFilter !== "all" && String(client.primary_psychologist_id) !== psychologistFilter) return false;
        if (statusFilter === "active" && !client.is_active) return false;
        if (statusFilter === "inactive" && client.is_active) return false;
        return clientMatches(client, search);
      }),
    [clients, search, psychologistFilter, statusFilter, dateFilterActive, dateFilterReady, dateClients]
  );
  const statusCounts = useMemo(
    () => ({ all: clients.length, active: clients.filter((item) => item.is_active).length, inactive: clients.filter((item) => !item.is_active).length }),
    [clients]
  );

  if (state.status === "loading") {
    return (
      <div className="panel">
        <div className="state" aria-busy="true">
          <strong>{psychologistView ? "Loading your clients…" : "Loading clients…"}</strong>
        </div>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="panel">
        <div className="state" role="alert">
          <Icon name="alert" />
          <strong>Could not load clients</strong>
          <span>{state.message}</span>
          <button type="button" className="btn" onClick={() => setReload((value) => value + 1)}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const psychologistIds = [...new Set(clients.map((item) => String(item.primary_psychologist_id)))];

  return (
    <>
      <div className="toolbar">
        <label className="search">
          <Icon name="search" />
          <span className="sr-only">Search clients</span>
          <input type="search" placeholder="Search name, phone or Client ID" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <div className="seg" role="group" aria-label="Filter by client status">
          {STATUS_FILTERS.map((item) => (
            <button key={item.id} type="button" aria-pressed={statusFilter === item.id} onClick={() => setStatusFilter(item.id)}>
              {item.label} <span className="muted num">{statusCounts[item.id]}</span>
            </button>
          ))}
        </div>
        {psychologistView && (
          <div className="field-row" role="group" aria-label="Clients with an appointment or session between these dates" style={{ alignItems: "end", gap: 8 }}>
            <div className="field">
              <label htmlFor="clients-date-from">Appointment or session from</label>
              <input id="clients-date-from" type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="clients-date-to">to</label>
              <input id="clients-date-to" type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} />
            </div>
            {(dateFrom || dateTo) && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                }}
              >
                Clear dates
              </button>
            )}
          </div>
        )}
        {showPsychologist && psychologistIds.length > 1 && (
          <select value={psychologistFilter} onChange={(event) => setPsychologistFilter(event.target.value)} aria-label="Filter by psychologist">
            <option value="all">All psychologists</option>
            {psychologistIds.map((id) => (
              <option key={id} value={id}>
                {psychologistNames[id] || "Psychologist"}
              </option>
            ))}
          </select>
        )}
      </div>

      {psychologistView && (dateFrom || dateTo) && (
        <p className="subtle-text" role="status" style={{ margin: "0 0 8px" }}>
          {dateRangeError ||
            dateClients.error ||
            (dateFilterReady
              ? `Showing clients with an appointment or session (any status except rescheduled) ${dateFrom ? `from ${dateFrom}` : ""}${dateFrom && dateTo ? " " : ""}${dateTo ? `to ${dateTo}` : ""}: ${rows.length}.`
              : "Applying the date filter…")}
        </p>
      )}

      <div className="panel">
        {rows.length === 0 ? (
          <div className="state">
            <Icon name="users" />
            <strong>{clients.length === 0 ? (psychologistView ? "You don't have any clients yet" : "No clients yet") : "No matching clients"}</strong>
            <span>
              {clients.length === 0
                ? psychologistView
                  ? "Clients appear here once the clinic team assigns them to you."
                  : "A client profile is created when a lead is set to Confirmed with a psychologist."
                : search.trim()
                  ? "No client matches that name, phone number or Client ID. Try another search or filter."
                  : "Try another filter."}
            </span>
          </div>
        ) : psychologistView ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Client</th>
                  <th scope="col">Last session</th>
                  <th scope="col">Sessions</th>
                  <th scope="col">Next appointment</th>
                  <th scope="col">Follow-up</th>
                  <th scope="col" className="right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((client) => {
                  const next = nextByClient[client.id];
                  const last = lastSessionByClient[client.id];
                  const followUp = followUpByClient[client.id];
                  return (
                    <tr key={client.id}>
                      <td>
                        <span className="person">
                          <Avatar name={client.full_name} />
                          <span>
                            <strong>{client.full_name}</strong>
                            <small className="muted">{client.service_interest || client.city || ""}</small>
                          </span>
                        </span>
                      </td>
                      <td>
                        {last ? (
                          <>
                            {formatDate(last.starts_at)} <StatusPill status={last.status} label={sessionStatusLabel(last.status)} />
                          </>
                        ) : (
                          <span className="muted">No sessions yet</span>
                        )}
                      </td>
                      <td>
                        <SessionsCell client={client} followUpSessions={followUpSessionsByClient} />
                      </td>
                      <td>
                        {next ? (
                          <>
                            {formatDate(next.starts_at)}, {formatTime(next.starts_at)}
                            <small className="muted block">{appointmentStatusLabel(next.status)}</small>
                          </>
                        ) : (
                          <span className="muted">Nothing booked</span>
                        )}
                      </td>
                      <td>
                        <FollowUpCell followUp={followUp} />
                      </td>
                      <td className="right">
                        <button type="button" className="appt-btn" onClick={() => onOpen(client)}>
                          View client profile
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Client ID</th>
                  <th scope="col">Client</th>
                  <th scope="col">Phone</th>
                  <th scope="col">Email</th>
                  {showPsychologist && <th scope="col">Psychologist</th>}
                  <th scope="col">Referral source</th>
                  <th scope="col">Status</th>
                  <th scope="col">Sessions</th>
                  <th scope="col">Next appointment</th>
                  <th scope="col">Follow-up</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((client) => {
                  const next = nextByClient[client.id];
                  return (
                    <tr key={client.id} className="clickable" tabIndex={0} onClick={() => onOpen(client)} onKeyDown={(event) => event.key === "Enter" && onOpen(client)}>
                      <td>
                        <span className="client-id" title={client.id}>
                          {clientIdLabel(client.id)}
                        </span>
                      </td>
                      <td>
                        <span className="person">
                          <Avatar name={client.full_name} />
                          <span>
                            <strong>{client.full_name}</strong>
                            <small className="muted">{client.service_interest || client.city || ""}</small>
                          </span>
                        </span>
                      </td>
                      <td>
                        {client.phone || "—"}
                        {client.preferred_contact ? <small className="muted block">{client.preferred_contact}</small> : null}
                      </td>
                      <td className="wrap">{client.email || <span className="muted">—</span>}</td>
                      {showPsychologist && <td>{psychologistNames[client.primary_psychologist_id] || client.psychologist_name || "—"}</td>}
                      <td>{client.referral_source || <span className="muted">—</span>}</td>
                      <td>
                        <span className={`badge ${client.is_active ? "tone-success" : ""}`}>
                          <span className="badge-dot" />
                          {client.is_active ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td>
                        <SessionsCell client={client} followUpSessions={followUpSessionsByClient} />
                      </td>
                      <td>
                        {next ? (
                          `${formatDate(next.starts_at)}, ${formatTime(next.starts_at)}`
                        ) : (
                          <span className="muted">None booked</span>
                        )}
                      </td>
                      <td>
                        <FollowUpCell followUp={followUpByClient[client.id]} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
