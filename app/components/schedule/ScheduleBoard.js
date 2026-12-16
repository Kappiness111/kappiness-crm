"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CountUp, Ring, SlotBar } from "../ui/MiniCharts";
import "../../schedule/schedule.css";
import ConfirmDialog from "../ConfirmDialog";
import Icon from "../Icon";
import AppointmentSlotDialog from "./AppointmentSlotDialog";
import DailyRoster from "./DailyRoster";
import MasterGrid from "./MasterGrid";
import MonthCapacity from "./MonthCapacity";
import LowSessionsAlert from "../ui/LowSessionsAlert";
import useAppointmentChanges from "../../lib/useAppointmentChanges";
import { lowSessionDays } from "../../lib/sessionTarget";
import PractitionerCard from "./PractitionerCard";
import useAppointmentWorkflow from "../scheduling/useAppointmentWorkflow";
import { confirmAppointment, describeAppointmentError, listAppointments } from "../../lib/appointmentsApi";
import { listClients } from "../../lib/clientsApi";
import { listAllAvailability, listPsychologists } from "../../lib/psychologistsApi";
import { addBlock, blockConflicts, listBlocks, listServices, removeBlock } from "../../lib/schedulingApi";
import { listFollowUpCalendarEntries } from "../../lib/followUpsApi";
import { formatClock24 } from "../../lib/calendar";
import FollowUpBookingDialog from "../followups/FollowUpBookingDialog";
import { daySummary, formatSlotTime, monthOverview, scheduleForDay, slotNumbers } from "../../lib/scheduleCapacity";

const VIEWS = [
  { id: "cards", label: "Cards" },
  { id: "grid", label: "Grid" },
  { id: "month", label: "Month" },
];

const STATUS_FILTERS = [
  { id: "all", label: "All statuses" },
  { id: "Confirmed", label: "Confirmed" },
  { id: "Scheduled", label: "Will inform (awaiting confirmation)" },
  { id: "followup", label: "Follow-ups to book" },
  { id: "rescheduled", label: "Rescheduled" },
  { id: "Completed", label: "Completed" },
  { id: "Missed", label: "Did not attend" },
  { id: "available", label: "Available slots" },
  { id: "leave", label: "Leave / unavailable" },
];

const pad = (n) => String(n).padStart(2, "0");
const toInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
// "today", "tomorrow" or "on Monday 21 December", for the fewer-than-4-sessions alert.
function lowDayLabel(day, now) {
  const today = startOfDay(now || new Date());
  const diff = Math.round((startOfDay(day) - today) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  return `on ${day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}`;
}

/* Psychologist Schedule & Capacity board for staff. Reads real records only; every change goes through the
   existing database functions (book, confirm, reschedule, attendance, cancel, notes, blocked periods). */
// compact: the dashboard version (no roster or slot-length note underneath the cards).
export default function ScheduleBoard({ viewer, notify, onOpenClient, compact = false }) {
  const [date, setDate] = useState(() => startOfDay(new Date()));
  const [view, setView] = useState("cards");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [practitionerFilter, setPractitionerFilter] = useState("all");
  const [data, setData] = useState({ key: "", status: "loading", message: "" });
  const [reload, setReload] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const [openAppt, setOpenAppt] = useState(null);
  const [openFollowUp, setOpenFollowUp] = useState(null); // a follow-up row (follow_ups_with_status) to book
  const [confirm, setConfirm] = useState(null); // { title, body, label, danger, run }

  const monthKey = `${date.getFullYear()}-${date.getMonth()}`;
  const loadKey = `${monthKey}|${reload}`;
  const canManage = Boolean(viewer.isStaff);
  const refresh = useCallback(() => setReload((value) => value + 1), []);
  useAppointmentChanges(refresh);
  const workflow = useAppointmentWorkflow({ viewer, onChanged: refresh, notify });

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  // One month of records around the selected date feeds the day views and the month view alike.
  useEffect(() => {
    let cancelled = false;
    const monthStart = new Date(date.getFullYear(), date.getMonth(), 1);
    const monthEnd = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    Promise.all([
      listPsychologists(),
      listAllAvailability(),
      listServices({ activeOnly: true }),
      listBlocks({ from: monthStart }),
      listAppointments({ from: monthStart, to: monthEnd }),
      // Follow-ups recorded by psychologists and not booked yet; the schedule still works if these fail to load.
      listFollowUpCalendarEntries({ from: monthStart, to: monthEnd }).catch((error) => {
        console.error("Failed to load follow-ups for the schedule:", error);
        return [];
      }),
    ])
      .then(([psychologists, availability, services, blocks, appointments, followUps]) => {
        if (cancelled) return;
        const shortest = services.reduce((best, s) => (!best || s.duration_minutes < best.duration_minutes ? s : best), null);
        setData({
          key: loadKey,
          status: "ready",
          message: "",
          psychologists: psychologists.filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name)),
          availability,
          services,
          blocks,
          appointments,
          followUps,
          slotService: shortest,
        });
        setNow(new Date());
      })
      .catch((error) => {
        console.error("Failed to load the schedule:", error);
        if (!cancelled) setData({ key: loadKey, status: "error", message: describeAppointmentError(error, "We couldn't load the schedule. Please try again.") });
      });
    return () => {
      cancelled = true;
    };
    // Reload only when the month changes or after a change; moving between days in a month reuses the records.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey]);

  const loading = data.key !== loadKey || data.status === "loading";
  const ready = data.status === "ready" && data.key === loadKey;
  const slotData = useMemo(
    () =>
      ready
        ? {
            availability: data.availability,
            appointments: data.appointments,
            blocks: data.blocks,
            followUps: data.followUps,
            slotMinutes: data.slotService ? data.slotService.duration_minutes : 60,
            bufferMinutes: data.slotService ? data.slotService.buffer_minutes : 0,
            now,
          }
        : null,
    [ready, data, now]
  );

  const days = useMemo(() => (slotData ? scheduleForDay(data.psychologists, date, slotData) : []), [slotData, data.psychologists, date]);
  const summary = useMemo(() => daySummary(days), [days]);
  const labels = useMemo(() => slotNumbers(days), [days]);
  const month = useMemo(() => (slotData && view === "month" ? monthOverview(data.psychologists, date, slotData) : []), [slotData, data.psychologists, date, view]);
  const names = useMemo(() => Object.fromEntries((data.psychologists || []).map((p) => [p.id, p.name])), [data.psychologists]);

  /* ----- search and filters (never change records) ----- */
  const term = search.trim().toLowerCase();
  const slotMatches = useCallback(
    (slot) => {
      const appt = slot.appointment;
      if (statusFilter === "available" && slot.kind !== "free") return false;
      if (statusFilter === "leave" && slot.kind !== "leave") return false;
      if (statusFilter === "rescheduled" && !(appt && appt.rescheduled_from_id)) return false;
      if (statusFilter === "followup" && slot.kind !== "hold") return false;
      if (!["all", "available", "leave", "rescheduled", "followup"].includes(statusFilter) && (!appt || appt.status !== statusFilter)) return false;
      if (!term) return true;
      const text = [slot.label, appt && appt.client_name, slot.followUp && slot.followUp.clientName, appt && appt.notes, appt && appt.service_type, slot.start && formatSlotTime(slot.start, slot.end)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return text.includes(term);
    },
    [statusFilter, term]
  );
  const filtering = term || statusFilter !== "all";
  const visibleDays = days.filter((day) => {
    if (practitionerFilter !== "all" && String(day.psychologist.id) !== practitionerFilter) return false;
    if (statusFilter === "leave" && day.onLeave) return true;
    if (statusFilter === "followup" && day.toSchedule.length > 0) return true;
    if (!filtering) return true;
    if (term && day.psychologist.name.toLowerCase().includes(term) && statusFilter === "all") return true;
    return day.slots.some(slotMatches);
  });
  const rosterRows = days
    .filter((day) => practitionerFilter === "all" || String(day.psychologist.id) === practitionerFilter)
    .flatMap((day) => day.dayAppointments)
    .filter((appt) => {
      if (statusFilter === "rescheduled" && !appt.rescheduled_from_id && appt.status !== "Rescheduled") return false;
      if (!["all", "available", "leave", "rescheduled"].includes(statusFilter) && appt.status !== statusFilter) return false;
      if (["available", "leave", "followup"].includes(statusFilter)) return false;
      if (!term) return true;
      return [appt.client_name, appt.notes, appt.service_type, names[appt.psychologist_id], labels[appt.id]].filter(Boolean).join(" ").toLowerCase().includes(term);
    })
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));

  /* ----- actions ----- */
  function shiftDay(delta) {
    setDate((current) => new Date(current.getFullYear(), current.getMonth(), current.getDate() + delta));
  }
  function shiftMonth(delta) {
    setDate((current) => new Date(current.getFullYear(), current.getMonth() + delta, 1));
  }

  async function bookSlot(day, slot) {
    try {
      const clients = (await listClients()).filter((item) => item.is_active);
      if (clients.length === 0) {
        notify("There are no clients to book yet. A lead becomes a client once it is Confirmed with a psychologist.", "error");
        return;
      }
      workflow.openBooking(null, null, clients, {
        psychologistId: day.psychologist.id,
        serviceId: data.slotService ? data.slotService.id : null,
        day: slot.start,
        slotStart: slot.start,
      });
    } catch (error) {
      notify(describeAppointmentError(error, "We couldn't open booking. Please try again."), "error");
    }
  }

  function askConfirm(appt) {
    setConfirm({
      title: "Record client confirmation",
      body: `${appt.client_name} has confirmed the appointment on ${new Date(appt.starts_at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} at ${formatSlotTime(new Date(appt.starts_at), new Date(appt.ends_at))}.`,
      label: "Mark as confirmed",
      run: async () => {
        try {
          await confirmAppointment(appt.id);
          notify(`${appt.client_name}'s appointment is now confirmed.`);
          refresh();
          return { ok: true };
        } catch (error) {
          return { ok: false, message: describeAppointmentError(error) };
        }
      },
    });
  }

  function markSlotUnavailable(day, slot) {
    setConfirm({
      title: `Mark ${slot.label} unavailable`,
      body: `${day.psychologist.name} will not be bookable ${formatSlotTime(slot.start, slot.end)} on ${slot.start.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}. Nothing booked is changed.`,
      label: "Mark unavailable",
      run: async () => {
        try {
          await addBlock(day.psychologist.id, slot.start, slot.end, "Slot unavailable");
          notify(`${slot.label} marked unavailable.`);
          refresh();
          return { ok: true };
        } catch (error) {
          return { ok: false, message: describeAppointmentError(error, "We couldn't block this slot.") };
        }
      },
    });
  }

  function freeSlot(day, slot) {
    const block = slot.block;
    const range = `${new Date(block.starts_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })} – ${new Date(block.ends_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })}`;
    setConfirm({
      title: "Make this time available again",
      body: `This removes the blocked period ${range}${block.reason ? ` (${block.reason})` : ""} for ${day.psychologist.name}. Every slot inside that period becomes bookable again.`,
      label: "Remove block",
      run: async () => {
        try {
          await removeBlock(block.id);
          notify("The time is available again.");
          refresh();
          return { ok: true };
        } catch (error) {
          return { ok: false, message: describeAppointmentError(error, "We couldn't remove the block.") };
        }
      },
    });
  }

  async function toggleLeave(day) {
    const dayStart = startOfDay(date);
    const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);
    const label = dayStart.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    if (day.onLeave) {
      setConfirm({
        title: `Remove ${day.psychologist.name}'s leave`,
        body: `These blocked periods will be removed in full: ${day.blocks
          .map((b) => `${new Date(b.starts_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })} – ${new Date(b.ends_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })}${b.reason ? ` (${b.reason})` : ""}`)
          .join("; ")}. ${day.psychologist.name} becomes bookable again for those times.`,
        label: "Remove leave",
        run: async () => {
          try {
            for (const block of day.blocks) await removeBlock(block.id);
            notify(`${day.psychologist.name} is available on ${label}.`);
            refresh();
            return { ok: true };
          } catch (error) {
            return { ok: false, message: describeAppointmentError(error, "We couldn't remove the leave.") };
          }
        },
      });
      return;
    }
    let clashes = [];
    try {
      clashes = await blockConflicts(day.psychologist.id, dayStart, dayEnd);
    } catch (error) {
      notify(describeAppointmentError(error, "We couldn't check this day's bookings."), "error");
      return;
    }
    if (clashes.length) {
      setConfirm({
        title: `${day.psychologist.name} has bookings on ${label}`,
        body: `Leave can't be added while these appointments are booked: ${clashes.map((c) => `${c.client_name} (${formatSlotTime(new Date(c.starts_at), new Date(c.ends_at))})`).join(", ")}. Reschedule or cancel them first. Nothing has been changed.`,
        label: "OK",
        run: async () => ({ ok: true }),
      });
      return;
    }
    setConfirm({
      title: `Mark ${day.psychologist.name} on leave`,
      body: `${day.psychologist.name} will not be bookable on ${label}. You can remove the leave later.`,
      label: "Mark on leave",
      run: async () => {
        try {
          await addBlock(day.psychologist.id, dayStart, dayEnd, "Leave");
          notify(`${day.psychologist.name} is marked on leave for ${label}.`);
          refresh();
          return { ok: true };
        } catch (error) {
          return { ok: false, message: describeAppointmentError(error, "We couldn't add the leave.") };
        }
      },
    });
  }

  const openSlot = openAppt ? Object.entries(labels).find(([id]) => id === openAppt.id) : null;
  const pct = summary.capacity ? Math.round((Math.min(summary.booked, summary.capacity) / summary.capacity) * 100) : 0;
  // The six tiles of the clinic sheet. Selecting one filters the cards below to it.
  const cards = [
    { id: "all", label: "Total booked", value: summary.booked, unit: `/ ${summary.capacity} slots`, meta: `${summary.utilisation}% clinic utilisation`, bar: pct },
    { id: "available", label: "Available", value: summary.available, unit: "open slots", meta: summary.available ? "Ready to book" : "Fully booked", tone: "free" },
    { id: "Confirmed", label: "Confirmed", value: summary.confirmed, unit: "clients", meta: "Show confirmed", tone: "ok" },
    { id: "Scheduled", label: "Will inform", value: summary.willInform, unit: "pending", meta: "Call to confirm", tone: "wait" },
    { id: "followup", label: "Follow-ups", value: summary.followUps, unit: "to book", meta: "Follow-ups to book", tone: "hold" },
    { id: "rescheduled", label: "Rescheduled", value: summary.rescheduled, unit: "shifted", meta: "Show rescheduled", tone: "info" },
    { id: "leave", label: "On leave", value: summary.onLeave, unit: "staff off", meta: `of ${summary.practitioners} psychologists`, tone: "leave" },
  ];

  return (
    <>
      <div className="sched-toolbar">
        <div className="sched-date">
          <button type="button" className="icon-btn" onClick={() => shiftDay(-1)} aria-label="Previous day">
            <Icon name="chevronLeft" />
          </button>
          <input
            type="date"
            aria-label="Selected date"
            value={toInput(date)}
            onChange={(event) => {
              if (event.target.value) setDate(new Date(`${event.target.value}T00:00`));
            }}
          />
          <button type="button" className="icon-btn" onClick={() => shiftDay(1)} aria-label="Next day">
            <Icon name="chevronRight" />
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setDate(startOfDay(new Date()))}>
            Today
          </button>
          <strong className="sched-date-label">{date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</strong>
        </div>
        <div className="range-tabs" role="radiogroup" aria-label="View">
          {VIEWS.map((item) => (
            <button key={item.id} type="button" role="radio" aria-checked={view === item.id} className={view === item.id ? "is-active" : ""} onClick={() => setView(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {data.status === "error" && !loading && (
        <div className="notice" role="alert">
          <Icon name="alert" />
          <div>
            <strong>We couldn&apos;t load the schedule</strong>
            {data.message}{" "}
            <button type="button" className="link-btn" onClick={refresh}>
              Try again
            </button>
          </div>
        </div>
      )}

      {ready && view !== "month" && startOfDay(date) >= startOfDay(now) && (
        <LowSessionsAlert items={lowSessionDays(days)} dayLabel={lowDayLabel(date, now)} />
      )}

      {ready && canManage && (
        <FollowUpsToBook
          items={(data.followUps || []).filter((item) => item.start >= startOfDay(now))}
          names={names}
          onOpen={setOpenFollowUp}
          onShowDay={(day) => {
            setDate(startOfDay(day));
            setView("cards");
          }}
        />
      )}

      {view === "month" ? (
        ready ? (
          <MonthCapacity
            anchor={date}
            days={month}
            selected={date}
            today={now}
            onPrev={() => shiftMonth(-1)}
            onNext={() => shiftMonth(1)}
            onSelect={(d) => {
              setDate(startOfDay(d));
              setView("cards");
            }}
          />
        ) : (
          <p className="appt-empty">Loading the month…</p>
        )
      ) : (
        <>
          <section className="sched-overview" aria-label="Day overview">
            <div className="sched-ov-grid">
              <Ring
                size={120}
                stroke={12}
                label={`${summary.booked} of ${summary.capacity} slots booked`}
                segments={[
                  { value: summary.confirmed, tone: "ok" },
                  { value: summary.willInform, tone: "wait" },
                  { value: Math.max(0, summary.booked - summary.confirmed - summary.willInform), tone: "brand" },
                  { value: summary.available, tone: "free" },
                ]}
              >
                <b>{loading ? "…" : <CountUp value={summary.utilisation} suffix="%" />}</b>
                <small>booked</small>
              </Ring>
              <div className="sched-ov-people" aria-label="Slots per psychologist">
                {days.length === 0 && !loading ? <p className="subtle-text">No psychologists are working on this day.</p> : null}
                {days.slice(0, 6).map((d) => {
                  const waiting = d.dayAppointments.filter((item) => item.status === "Scheduled").length;
                  const confirmed = d.dayAppointments.filter((item) => item.status === "Confirmed").length;
                  return (
                    <div key={d.psychologist.id} className="sched-ov-person">
                      <span className="sched-ov-name">{d.psychologist.name}</span>
                      <SlotBar
                        label={`${d.psychologist.name}: ${d.booked} of ${d.capacity} booked`}
                        parts={
                          d.onLeave
                            ? [{ value: 1, tone: "late" }]
                            : [
                                { value: confirmed, tone: "ok" },
                                { value: waiting, tone: "wait" },
                                { value: Math.max(0, d.booked - confirmed - waiting), tone: "brand" },
                                { value: d.available, tone: "free" },
                              ]
                        }
                      />
                      <span className="sched-ov-count">{d.onLeave ? "On leave" : `${d.booked}/${d.capacity}`}</span>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="sched-ov-top">
              <div>
                <strong className="sched-ov-big">{loading ? "…" : summary.booked}</strong>
                <span className="sched-ov-of">of {loading ? "…" : summary.capacity} slots booked · {loading ? "…" : `${summary.utilisation}%`}</span>
              </div>
              {statusFilter !== "all" ? (
                <button type="button" className="link-btn" onClick={() => setStatusFilter("all")}>
                  Show everything
                </button>
              ) : null}
            </div>
            <div className="sched-ov-keys" role="group" aria-label="Show only">
              {cards
                .filter((card) => card.id !== "all")
                .map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className={`sched-key ${card.tone ? `is-${card.tone}` : ""}`}
                    aria-pressed={statusFilter === card.id}
                    onClick={() => setStatusFilter(card.id === statusFilter ? "all" : card.id)}
                    title={card.meta}
                  >
                    <i aria-hidden="true" />
                    <b>{loading ? "…" : card.value}</b> {card.label.toLowerCase()}
                  </button>
                ))}
            </div>
          </section>

          <div className="toolbar sched-filters">
            <label className="search">
              <Icon name="search" />
              <span className="sr-only">Search the schedule</span>
              <input type="search" placeholder="Search client, psychologist, or slot note..." value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Status">
              {STATUS_FILTERS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            <select value={practitionerFilter} onChange={(event) => setPractitionerFilter(event.target.value)} aria-label="Psychologist">
              <option value="all">All psychologists</option>
              {(data.psychologists || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className="spacer" />
            <span className="count">
              {loading ? "Loading…" : `${visibleDays.length} of ${days.length} practitioners`}
            </span>
          </div>

          {!compact && ready && data.slotService && (
            <p className="subtle-text sched-note">
              {data.slotService.duration_minutes}-minute slots{data.slotService.buffer_minutes ? `, ${data.slotService.buffer_minutes} min gap` : ""}
            </p>
          )}

          {loading && <p className="appt-empty">Loading the schedule…</p>}
          {ready && days.length === 0 && (
            <div className="panel">
              <div className="state">
                <Icon name="userCheck" />
                <strong>No active psychologists</strong>
                <span>Add a psychologist under Psychologists to start scheduling.</span>
              </div>
            </div>
          )}
          {ready && days.length > 0 && visibleDays.length === 0 && (
            <div className="panel">
              <div className="state">
                <Icon name="search" />
                <strong>No practitioners match</strong>
                <span>Try a different search or filter.</span>
              </div>
            </div>
          )}

          {ready && visibleDays.length > 0 && view === "cards" && (
            <div className="prac-grid">
              {visibleDays.map((day) => (
                <PractitionerCard
                  key={day.psychologist.id}
                  day={day}
                  matches={filtering ? slotMatches : null}
                  canManage={canManage}
                  now={now}
                  onBook={bookSlot}
                  onOpen={setOpenAppt}
                  onConfirm={askConfirm}
                  onReschedule={(appt) => workflow.runAction(appt, "reschedule")}
                  onMarkSlotUnavailable={markSlotUnavailable}
                  onFreeSlot={freeSlot}
                  onToggleLeave={toggleLeave}
                  onOpenFollowUp={canManage ? setOpenFollowUp : null}
                />
              ))}
            </div>
          )}

          {ready && visibleDays.length > 0 && view === "grid" && (
            <MasterGrid days={visibleDays} matches={filtering ? slotMatches : null} canManage={canManage} onBook={bookSlot} onOpen={setOpenAppt} onOpenFollowUp={canManage ? setOpenFollowUp : null} />
          )}

          {!compact && ready && <DailyRoster rows={rosterRows} slotLabels={labels} psychologistNames={names} allAppointments={data.appointments} onOpen={setOpenAppt} />}
        </>
      )}

      {openAppt && (
        <AppointmentSlotDialog
          key={openAppt.id}
          appointment={openAppt}
          slotLabel={openSlot ? openSlot[1] : ""}
          psychologistName={names[openAppt.psychologist_id]}
          canManage={canManage}
          workflow={workflow}
          onConfirm={askConfirm}
          onSaved={(message) => {
            notify(message);
            setOpenAppt(null);
            refresh();
          }}
          onOpenClient={onOpenClient}
          onClose={() => setOpenAppt(null)}
        />
      )}

      {openFollowUp && (
        <FollowUpBookingDialog
          followUp={openFollowUp}
          psychologistNames={names}
          notify={notify}
          onClose={() => setOpenFollowUp(null)}
          onChanged={refresh}
        />
      )}

      {confirm && (
        <ConfirmDialog title={confirm.title} confirmLabel={confirm.label} danger={confirm.danger} onConfirm={confirm.run} onClose={() => setConfirm(null)}>
          <p>{confirm.body}</p>
        </ConfirmDialog>
      )}

      {workflow.dialogs}
    </>
  );
}

/* Follow-ups the psychologists recorded that still need booking, soonest first. "Book" opens the booking dialog
   (confirm the held time with the client, or choose a time). */
function FollowUpsToBook({ items, names, onOpen, onShowDay }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, 5);
  return (
    <section className="fu-book" aria-labelledby="fu-book-title">
      <header className="fu-book-head">
        <h2 id="fu-book-title">
          Follow-ups to book <span className="fu-book-count">{items.length}</span>
        </h2>
      </header>
      <ul className="fu-book-list">
        {shown.map((item) => (
          <li key={item.id}>
            <button type="button" className="fu-book-when" onClick={() => onShowDay(item.start)} title="Show this day">
              <b>{item.start.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</b>
              <small>{item.allDay ? "Time to be set" : formatClock24(item.start)}</small>
            </button>
            <span className="fu-book-who">
              <strong>{item.clientName}</strong>
              <small>{names[item.psychologistId] || "Psychologist"}</small>
            </span>
            <span className="slot-status tone-hold">{item.allDay ? "Needs a time" : item.statusLabel}</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpen(item.followUp)}>
              Book
            </button>
          </li>
        ))}
      </ul>
      {items.length > 5 && (
        <button type="button" className="link-btn" onClick={() => setAll((value) => !value)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}
