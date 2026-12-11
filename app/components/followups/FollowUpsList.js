"use client";

import { useMemo, useState } from "react";
import Icon from "../Icon";
import FollowUpBookingDialog from "./FollowUpBookingDialog";
import FollowUpFilters, { EMPTY_FOLLOW_UP_FILTERS } from "./FollowUpFilters";
import NewFollowUpDialog from "./NewFollowUpDialog";
import { CommunicationBadge, DueDate, FollowUpStatusCell, FollowUpTypeBadge } from "./FollowUpBadges";
import useFollowUpRecords from "./useFollowUpRecords";
import styles from "./followups.module.css";
import { getLocalFollowUpDueState, filterFollowUpsByDateView } from "../../lib/followUpRecordViews";
import { DUE_STATUSES, isAwaitingConfirmation, isClosedFollowUp, isHeldFollowUp, needsBooking, sortFollowUps, wantsReschedule } from "../../lib/followUpsApi";
import { formatDate, formatTime } from "../../lib/leads";
import { dateKey } from "../../lib/calendar";
import { isDecisionPending } from "../../lib/sessionFollowUpApi";

// Quick filters behind the counts line. Each one is a plain question about the row.
const QUICK = [
  { id: "overdue", label: "overdue", tone: "danger", test: (row) => row.due_state === "Overdue" },
  { id: "today", label: "due today", tone: "warning", test: (row) => row.due_state === "Due Today" },
  { id: "reschedule", label: "want to reschedule", tone: "warning", test: wantsReschedule },
  { id: "awaiting", label: "awaiting confirmation", tone: "", test: isAwaitingConfirmation },
  { id: "tentative", label: "tentative", tone: "", test: (row) => row.status === "Tentative" },
  { id: "contact", label: "contact needed", tone: "", test: (row) => row.status === "Contact Needed" },
];

const RECORD_VIEWS = [
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "missed", label: "Missed" },
];

function passesQuickFilter(item, row, today) {
  if (item.id === "overdue") return getLocalFollowUpDueState(row, today) === "Overdue";
  if (item.id === "today") return getLocalFollowUpDueState(row, today) === "Due Today";
  return item.test(row);
}

/* Follow-ups (Type A = next session, Type B = contact client) from follow_ups_with_status.
   The psychologist's date views and due-state badges use the proposed time's local date, or due_on when no time is set.
   Overdue and "wants to reschedule" rows stand out.
   viewer: { isStaff }. psychologistId fixes the list to one psychologist (psychologist workspace, read-only).
   Staff (active membership) can book an unbooked next-session follow-up straight from its row; it opens the same
   FollowUpBookingDialog as the drawer (hold -> client confirmation -> booking), and the database checks again.
   initialFocusId opens a follow-up (its id, or the id of the recommendation it came from). */
export default function FollowUpsList({
  viewer,
  psychologistId = null,
  psychologistNames = {},
  notify,
  onOpenClient,
  initialFocusId = null,
  recordView = "today",
  onRecordViewChange,
  localToday = "",
  selectedDate = "",
}) {
  const [filters, setFilters] = useState({ ...EMPTY_FOLLOW_UP_FILTERS });
  const [search, setSearch] = useState("");
  const [quick, setQuick] = useState("");
  const [booking, setBooking] = useState(null); // follow-up row being booked from the list
  const [creating, setCreating] = useState(false);
  const canCreate = Boolean(viewer && viewer.isStaff) && !psychologistId;
  const todayKey = localToday || dateKey(new Date());
  const recordViews = viewer && viewer.isStaff ? [{ id: "all", label: "All" }, ...RECORD_VIEWS] : RECORD_VIEWS;
  const dueStateReference = recordView === "date" && selectedDate ? selectedDate : todayKey;
  const serverFilters = useMemo(
    () => ({
      psychologistId: psychologistId || filters.psychologistId || null,
      status: DUE_STATUSES.includes(filters.status) ? null : filters.status || null,
      type: filters.type || null,
      // One due date: the list reads due_date between dateFrom and dateTo (inclusive), so both are that day.
      dateFrom: filters.dueOn || null,
      dateTo: filters.dueOn || null,
    }),
    [psychologistId, filters]
  );
  const records = useFollowUpRecords({ filters: serverFilters, viewer, psychologistNames, notify, onOpenClient });
  const { state, loading, open } = records;
  const showPsychologist = !psychologistId;
  const canBook = Boolean(viewer && viewer.isStaff);

  const sorted = useMemo(() => sortFollowUps(records.rows), [records.rows]);
  const viewed = useMemo(() => {
    const dateFiltered = filterFollowUpsByDateView(sorted, recordView, dueStateReference, selectedDate);
    return DUE_STATUSES.includes(filters.status)
      ? dateFiltered.filter((row) => getLocalFollowUpDueState(row, dueStateReference) === filters.status)
      : dateFiltered;
  }, [sorted, recordView, dueStateReference, selectedDate, filters.status]);
  const searched = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return viewed;
    return viewed.filter((row) => String(row.client_name || "").toLowerCase().includes(term));
  }, [viewed, search]);
  const counts = useMemo(
    () => Object.fromEntries(QUICK.map((item) => [item.id, searched.filter((row) => passesQuickFilter(item, row, dueStateReference)).length])),
    [searched, dueStateReference]
  );
  const quickItem = QUICK.find((item) => item.id === quick);
  const rows = quickItem ? searched.filter((row) => passesQuickFilter(quickItem, row, dueStateReference)) : searched;
  const hasRecordFilters = Boolean(search.trim() || quick || filters.psychologistId || filters.status || filters.type || filters.dueOn);
  const emptyTitle =
    recordView === "today" && !hasRecordFilters
      ? "No follow-ups due today."
      : recordView === "date" && !hasRecordFilters
        ? "No follow-ups due on this date."
        : hasRecordFilters
          ? "No follow-ups match"
        : records.rows.length === 0
          ? "No follow-ups yet"
          : "No follow-ups match";
  const emptyDescription =
    hasRecordFilters || recordView === "today" || recordView === "date"
      ? ""
      : records.rows.length === 0
        ? "Follow-ups appear here once a next session or a client contact is planned."
        : "Try another filter or search, or choose Clear filters.";

  // Open the follow-up a link points at, once the list has loaded.
  const [focusDone, setFocusDone] = useState(!initialFocusId);
  if (!focusDone && state.status === "ready" && !loading) {
    const match = records.rows.find((row) => row.id === initialFocusId || row.recommendation_id === initialFocusId);
    setFocusDone(true);
    if (match) open(match.id);
  }

  const shownCounts = QUICK.filter((item) => counts[item.id] > 0);

  return (
    <section className="panel" aria-label="Follow-ups">
      {canCreate && (
        <div style={{ display: "flex", justifyContent: "flex-end", padding: "10px 14px 0" }}>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
            <Icon name="plus" /> New follow-up
          </button>
        </div>
      )}
      <div className={styles.recordViewRow} role="group" aria-label="Filter follow-up records by due date">
        {recordViews.map((item) => (
          <button
            key={item.id}
            type="button"
            className={styles.recordViewButton}
            aria-pressed={recordView === item.id}
            onClick={() => onRecordViewChange(item.id)}
          >
            {item.label}
          </button>
        ))}
        {recordView === "date" && selectedDate && (
          <span className={styles.recordDateLabel}>
            Showing{" "}
            {new Date(`${selectedDate}T00:00:00`).toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </span>
        )}
      </div>
      <FollowUpFilters
        value={filters}
        onChange={setFilters}
        psychologistNames={psychologistNames}
        show={{ psychologist: showPsychologist, date: Boolean(viewer && viewer.isStaff) }}
        count={loading ? "" : `${rows.length} of ${viewed.length}`}
        idPrefix="fu-list"
        search={
          <label className={`search ${styles.search}`}>
            <Icon name="search" />
            <span className="sr-only">Search by client</span>
            <input type="search" placeholder="Search client" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
        }
      />

      <div style={{ padding: "10px 14px 0" }}>
        {!loading && state.status === "ready" && (
          <p className={styles.countsLine} aria-label="Counts. Choose one to filter the table.">
            {shownCounts.length === 0 ? (
              <span>Nothing overdue, due today or waiting for an answer.</span>
            ) : (
              shownCounts.map((item, index) => (
                <span key={item.id} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {index > 0 && (
                    <span className={styles.sep} aria-hidden="true">
                      ·
                    </span>
                  )}
                  <button
                    type="button"
                    className={`${styles.countBtn} ${item.tone === "danger" ? styles.countDanger : item.tone === "warning" ? styles.countWarning : ""}`}
                    aria-pressed={quick === item.id}
                    onClick={() => setQuick(quick === item.id ? "" : item.id)}
                  >
                    <strong>{counts[item.id]}</strong> {item.label}
                  </button>
                </span>
              ))
            )}
            {quick && (
              <button type="button" className="link-btn" onClick={() => setQuick("")}>
                Show all
              </button>
            )}
          </p>
        )}
      </div>

      {state.status === "error" && (
        <div className="state" role="alert">
          <Icon name="alert" />
          <strong>Could not load follow-ups</strong>
          <span>{state.message}</span>
          <button type="button" className="btn btn-sm" onClick={records.refresh}>
            Try again
          </button>
        </div>
      )}
      {loading && state.status !== "error" && <p className="appt-empty">Loading follow-ups…</p>}
      {!loading && state.status === "ready" && rows.length === 0 && (
        <div className="state compact">
          <Icon name="checkCircle" />
          <strong>{emptyTitle}</strong>
          {emptyDescription && <span>{emptyDescription}</span>}
        </div>
      )}
      {!loading && state.status === "ready" && rows.length > 0 && (
        <div className="table-wrap">
          <table className="table followup-table">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Type</th>
                {showPsychologist && <th scope="col">Psychologist</th>}
                <th scope="col">Due date</th>
                <th scope="col">Status</th>
                <th scope="col">Communication</th>
                {canBook && (
                  <th scope="col">
                    <span className="sr-only">Booking</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const displayRow = { ...row, due_state: getLocalFollowUpDueState(row, dueStateReference) };
                const overdue = displayRow.due_state === "Overdue" && !isClosedFollowUp(row);
                const reschedule = wantsReschedule(row);
                return (
                  <tr
                    key={row.id}
                    className={`clickable ${overdue ? styles.rowOverdue : reschedule ? styles.rowReschedule : ""}`}
                    tabIndex={0}
                    onClick={() => open(row.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        open(row.id);
                      }
                    }}
                    aria-label={`Open follow-up for ${row.client_name || "client"}`}
                  >
                    <td>
                      <strong>{row.client_name || "Client"}</strong>
                      {row.session_number ? <small className="muted block">Session {row.session_number}</small> : null}
                    </td>
                    <td>
                      <FollowUpTypeBadge type={row.follow_up_type} />
                      {isDecisionPending(row) ? <small className="fu-pending">Decision pending</small> : null}
                    </td>
                    {showPsychologist && <td>{psychologistNames[row.psychologist_id] || "—"}</td>}
                    <td>
                      {row.proposed_starts_at ? (
                        <span className={`due ${overdue ? "overdue" : displayRow.due_state === "Due Today" ? "today" : ""}`}>
                          {formatDate(row.proposed_starts_at)}, {formatTime(row.proposed_starts_at)}
                        </span>
                      ) : (
                        <>
                          <DueDate row={displayRow} />
                          <small className="muted block">Time not set</small>
                        </>
                      )}
                    </td>
                    <td>
                      <FollowUpStatusCell row={displayRow} />
                    </td>
                    <td>
                      <CommunicationBadge status={row.communication_status} />
                    </td>
                    {canBook && (
                      <td>
                        {needsBooking(row) && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(event) => {
                              event.stopPropagation();
                              setBooking(row);
                            }}
                            onKeyDown={(event) => event.stopPropagation()}
                            aria-label={`${isHeldFollowUp(row) ? "Record the client's answer for" : "Book follow-up for"} ${row.client_name || "client"}`}
                          >
                            <Icon name="calendar" /> {isHeldFollowUp(row) ? "Client answer" : "Book"}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {records.drawer}

      {booking && (
        <FollowUpBookingDialog
          followUp={booking}
          psychologistNames={psychologistNames}
          notify={notify}
          onClose={() => setBooking(null)}
          onChanged={(saved) => records.handleChanged(saved)}
        />
      )}
      {creating && (
        <NewFollowUpDialog
          staffNames={records.staffNames}
          notify={notify}
          onClose={() => setCreating(false)}
          onCreated={(saved) => {
            setCreating(false);
            records.handleChanged(saved);
            open(saved.id);
          }}
        />
      )}
    </section>
  );
}
