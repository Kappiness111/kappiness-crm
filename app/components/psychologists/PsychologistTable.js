"use client";

import Icon from "../Icon";
import { DAYS } from "../../lib/psychologists";

const SKELETON_ROWS = [0, 1, 2, 3];
const COLUMNS = 6;
const TODAY_VALUE = ((new Date().getDay() + 6) % 7) + 1; // Monday = 1 ... Sunday = 7

function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm || "0:0").split(":").map(Number);
  return h * 60 + (m || 0);
};
const hoursLabel = (minutes) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};

/* Weekly availability as a small bar chart: one bar per day, its height the hours available that day. */
function WeekBars({ periods, todayValue }) {
  const active = (periods || []).filter((period) => period.is_active);
  if (!active.length) return <span className="muted-cell">{periods && periods.length ? "All periods off" : "Not set"}</span>;
  const days = DAYS.map((day) => {
    const own = active
      .filter((period) => Number(period.day_of_week) === day.value)
      .sort((x, y) => minutesOf(x.start_time) - minutesOf(y.start_time));
    const minutes = own.reduce((sum, period) => sum + Math.max(0, minutesOf(period.end_time) - minutesOf(period.start_time)), 0);
    return { ...day, minutes, text: own.map((period) => `${period.start_time}–${period.end_time}`).join(", ") };
  });
  const most = Math.max(...days.map((day) => day.minutes), 60);
  const total = days.reduce((sum, day) => sum + day.minutes, 0);
  return (
    <div className="pw-week" aria-label={`Available ${hoursLabel(total)} a week`}>
      <div className="pw-bars">
        {days.map((day) => (
          <span
            key={day.value}
            className={`pw-day ${day.value === todayValue ? "is-today" : ""}`}
            title={day.minutes ? `${day.name}: ${day.text} (${hoursLabel(day.minutes)})` : `${day.name}: not available`}
          >
            <span className="pw-bar">
              <i style={{ height: `${Math.round((day.minutes / most) * 100)}%` }} className={day.minutes ? "" : "is-off"} />
            </span>
            <small>{day.short.slice(0, 1)}</small>
          </span>
        ))}
      </div>
      <span className="pw-total">{hoursLabel(total)} / week</span>
    </div>
  );
}

function Stat({ value, label, tone = "" }) {
  return (
    <span className={`pw-stat ${tone}`}>
      <b className="num">{value}</b>
      <small>{label}</small>
    </span>
  );
}

function MonthStats({ data }) {
  const d = data || {};
  if (data && data.monthLoaded === false) return <span className="muted-cell">Could not load</span>;
  return (
    <div className="pw-stats">
      <Stat value={d.completed || 0} label="Completed" tone="is-ok" />
      <Stat value={d.followUpSessions || 0} label="Follow-ups" />
      <Stat value={d.newSessions || 0} label="New sessions" />
      <Stat value={d.newClients || 0} label="New clients" />
      <Stat value={d.missed || 0} label="Did not attend" tone={d.missed ? "is-bad" : ""} />
    </div>
  );
}

function NowStats({ data }) {
  const d = data || {};
  return (
    <div className="pw-stats">
      <Stat value={d.clients || 0} label="Active clients" />
      <Stat value={d.upcoming || 0} label="Upcoming" />
      <Stat value={d.followUps || 0} label="Open follow-ups" />
    </div>
  );
}

/* The psychologist listing. All actions are callbacks owned by the page. */
export default function PsychologistTable({
  rows,
  loading,
  error,
  availabilityByPsychologist,
  availabilityUnavailable,
  workload = null, // { [psychologistId]: { clients, upcoming, followUps } } or null while loading
  hasAnyRecords,
  canManage,
  busyIds,
  onRetry,
  onClearFilters,
  onAdd,
  onView,
  onEdit,
  onAvailability,
  onToggleActive,
}) {
  return (
    <div className="table-wrap">
      <table className="table sticky-first">
        <thead>
          <tr>
            <th scope="col">Psychologist</th>
            <th scope="col">Status</th>
            <th scope="col">Availability this week</th>
            <th scope="col">This month</th>
            <th scope="col">Now</th>
            <th scope="col" className="right">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>

        <tbody>
          {loading &&
            SKELETON_ROWS.map((item) => (
              <tr key={item} aria-hidden="true">
                {Array.from({ length: COLUMNS }, (_, cell) => (
                  <td key={cell}>
                    <div className="skeleton" style={{ width: cell === 0 ? 160 : 80 }} />
                  </td>
                ))}
              </tr>
            ))}

          {!loading && error && (
            <tr className="table-state">
              <td colSpan={COLUMNS}>
                <div className="state error" role="alert">
                  <Icon name="alert" />
                  <strong>Could not load psychologists</strong>
                  <span>{error}</span>
                  <button type="button" className="btn btn-sm" onClick={onRetry}>
                    Try again
                  </button>
                </div>
              </td>
            </tr>
          )}

          {!loading && !error && rows.length === 0 && (
            <tr className="table-state">
              <td colSpan={COLUMNS}>
                <div className="state">
                  <Icon name={hasAnyRecords ? "search" : "userCheck"} />
                  <strong>{hasAnyRecords ? "No psychologists match your search" : "No psychologists yet"}</strong>
                  <span>
                    {hasAnyRecords
                      ? "Try a different name or phone number, or change the status filter."
                      : "Psychologist profiles you can see will appear here."}
                  </span>
                  {hasAnyRecords ? (
                    <button type="button" className="btn btn-sm" onClick={onClearFilters}>
                      Clear filters
                    </button>
                  ) : canManage ? (
                    <button type="button" className="btn btn-primary btn-sm" onClick={onAdd}>
                      <Icon name="plus" /> Add psychologist
                    </button>
                  ) : null}
                </div>
              </td>
            </tr>
          )}

          {!loading &&
            !error &&
            rows.map((psychologist) => {
              const busy = busyIds.includes(psychologist.id);

              return (
                <tr key={psychologist.id}>
                  <td>
                    <button type="button" className="link-btn quiet" onClick={() => onView(psychologist)}>
                      <span className="cell-person">
                        <span className="avatar neutral" aria-hidden="true">
                          {initials(psychologist.name)}
                        </span>
                        <span>
                          <strong>{psychologist.name || "Unnamed psychologist"}</strong>
                          {psychologist.phone ? <span className="cell-sub num"> {psychologist.phone}</span> : null}
                        </span>
                      </span>
                    </button>
                  </td>

                  <td>
                    <span className={`badge ${psychologist.active ? "tone-success" : ""}`}>
                      <span className="badge-dot" aria-hidden="true" />
                      {psychologist.active ? "Active" : "Inactive"}
                    </span>
                  </td>

                  <td>
                    {availabilityUnavailable ? (
                      <span className="muted-cell">—</span>
                    ) : (
                      <WeekBars periods={availabilityByPsychologist[psychologist.id]} todayValue={TODAY_VALUE} />
                    )}
                  </td>

                  <td>{workload ? <MonthStats data={workload[psychologist.id]} /> : <span className="muted-cell">…</span>}</td>

                  <td>{workload ? <NowStats data={workload[psychologist.id]} /> : <span className="muted-cell">…</span>}</td>

                  <td>
                    <div className="actions">
                      <button type="button" className="mini-button" onClick={() => onView(psychologist)}>
                        View
                      </button>
                      {canManage && (
                        <>
                          <button type="button" className="mini-button" onClick={() => onEdit(psychologist)}>
                            Edit
                          </button>
                          <button type="button" className="mini-button" onClick={() => onAvailability(psychologist)}>
                            Availability
                          </button>
                          <button
                            type="button"
                            className={`link-btn ${psychologist.active ? "danger" : ""}`}
                            disabled={busy}
                            onClick={() => onToggleActive(psychologist)}
                            style={{ marginLeft: 6 }}
                          >
                            {busy ? "Saving…" : psychologist.active ? "Deactivate" : "Activate"}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}
