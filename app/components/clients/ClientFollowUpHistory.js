"use client";

import { useEffect, useMemo, useState } from "react";
import Icon from "../Icon";
import { Badge } from "../ui/StatusBadges";
import { FollowUpTypeBadge } from "../followups/FollowUpBadges";
import FollowUpBookingDialog from "../followups/FollowUpBookingDialog";
import {
  HISTORY_STATES,
  deriveFollowUpHistory,
  entryKindLabel,
  historyAnchorId,
  newFollowUpBlockedReason,
  openRequirementsByRecommendation,
  originLabel,
  schedulingOptions,
  summarizeHistory,
} from "../../lib/followUpHistory";
import { createFollowUp, describeFollowUpError, getFollowUp, loadClientFollowUpSources } from "../../lib/followUpsApi";
import { formatDate, formatTime } from "../../lib/leads";
import { appointmentStatusLabel, sessionStatusLabel } from "../../lib/statusLabels";

function when(value) {
  if (!value) return "Date not set";
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? formatDate(value) : `${formatDate(value)}, ${formatTime(value)}`;
}

/* Client follow-up history (Milestone 2). One entry per requirement, built by app/lib/followUpHistory.js from the
   follow-ups, recommendations, sessions, appointments and follow-up lifecycle entries the viewer may read.
   Shown alongside the recommendations list; nothing here changes history.

   Scheduling keeps the existing flow: a Type A requirement is booked through FollowUpBookingDialog
   (hold -> client confirmation -> confirm_follow_up_slot -> book_appointment). Staff only (active membership);
   the database checks every step again. Duplicates are avoided: an unbooked open requirement is booked instead of
   adding another, an Open recommendation gets its own requirement (one per recommendation, enforced by the
   database), and a new requirement is offered only when no unbooked one exists.

   onRequirementsChange({ status, map, clientId, reloadKey }) (optional): tells the recommendations list which recommendation already has
   an open requirement (app/lib/followUpHistory.js openRequirementsByRecommendation), so it sends staff here instead
   of booking that recommendation directly. Each entry has a DOM id (historyAnchorId) to jump to. */
export default function ClientFollowUpHistory({ client, appointments, sessions, viewer, names = {}, notify, reloadKey = 0, onChanged, onRequirementsChange }) {
  // Follow-up sources (follow-ups, recommendations, lifecycle entries) are fetched here; appointments and sessions
  // come from the profile. The history is derived from both, so a change to the profile's lists shows at once
  // without fetching the sources again, and a follow-up change (reloadKey / reload) fetches them once.
  const [state, setState] = useState({ status: "loading", sources: null, message: "", key: "" });
  const [reload, setReload] = useState(0);
  const [booking, setBooking] = useState(null); // follow_ups_with_status row being booked
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const canSchedule = Boolean(viewer && viewer.isStaff && client && client.is_active);

  const loadKey = `${client.id}|${reloadKey}|${reload}`;
  useEffect(() => {
    let cancelled = false;
    loadClientFollowUpSources(client.id)
      .then((sources) => {
        if (!cancelled) setState({ status: "ready", sources, message: "", key: loadKey });
      })
      .catch((error) => {
        console.error("Failed to load follow-up history:", error);
        if (!cancelled) setState((current) => ({ ...current, status: "error", message: describeFollowUpError(error, "Could not load the follow-up history."), key: loadKey }));
      });
    return () => {
      cancelled = true;
    };
  }, [client.id, loadKey]);

  const entries = useMemo(() => deriveFollowUpHistory(state.sources, appointments, sessions), [state.sources, appointments, sessions]);
  const counts = useMemo(() => summarizeHistory(entries), [entries]);
  const options = useMemo(() => schedulingOptions(entries), [entries]);

  // Report only data fetched for the current client and load: while sources from an earlier client or an earlier
  // load are still shown (a reload or a client change in progress), report 'loading' so the recommendations list
  // cannot offer a booking action based on them. clientId / reloadKey let the parent reject a report that is older
  // than its own props (an effect runs one render after the props change).
  const isCurrentLoad = state.key === loadKey;
  useEffect(() => {
    if (!onRequirementsChange) return;
    const tag = { clientId: String(client.id), reloadKey };
    if (!isCurrentLoad || state.status === "loading" || !state.sources) onRequirementsChange({ ...tag, status: "loading", map: {} });
    else if (state.status === "error") onRequirementsChange({ ...tag, status: "error", map: {} });
    else onRequirementsChange({ ...tag, status: "ready", map: openRequirementsByRecommendation(entries) });
  }, [isCurrentLoad, client.id, reloadKey, state.status, state.sources, entries, onRequirementsChange]);

  async function openBooking(followUpId) {
    const row = await getFollowUp(followUpId);
    if (!row) throw Object.assign(new Error("This follow-up is no longer available."), { plain: true });
    setBooking(row);
  }

  async function run(id, action) {
    if (busy) return;
    setBusy(id);
    setActionError("");
    try {
      await action();
    } catch (error) {
      setActionError(error && error.plain ? error.message : describeFollowUpError(error, "Could not start the booking."));
    } finally {
      setBusy("");
    }
  }

  const bookRequirement = (entry) => run(entry.key, () => openBooking(entry.followUp.id));

  // An Open recommendation with no requirement: create its requirement (one per recommendation), then book it.
  const bookRecommendation = (entry) =>
    run(entry.key, async () => {
      const saved = await createFollowUp({ clientId: client.id, type: "Type A", recommendationId: entry.recommendation.id });
      setReload((value) => value + 1);
      if (onChanged) onChanged();
      await openBooking(saved.id);
    });

  // A new requirement, only when the client has no unbooked open one (checked again on fresh data first).
  const bookNew = () =>
    run("new", async () => {
      const fresh = schedulingOptions(deriveFollowUpHistory(await loadClientFollowUpSources(client.id), appointments, sessions));
      if (!fresh.canCreateNew) {
        setReload((value) => value + 1);
        throw Object.assign(new Error(newFollowUpBlockedReason(fresh)), { plain: true });
      }
      if (!window.confirm(`Create a new next-session follow-up for ${client.full_name} and choose a time?`)) return;
      const saved = await createFollowUp({ clientId: client.id, type: "Type A" });
      setReload((value) => value + 1);
      if (onChanged) onChanged();
      await openBooking(saved.id);
    });

  const loading = state.status === "loading" || state.key !== loadKey;
  const blockedReason = canSchedule && state.status === "ready" ? newFollowUpBlockedReason(options) : "";

  return (
    <section className="section" aria-labelledby="follow-up-history-title">
      <div className="section-head">
        <div>
          <h2 id="follow-up-history-title">
            Follow-up history <span className="muted num">{entries.length}</span>
          </h2>
          <p>
            Every follow-up requirement once, with its appointments, reschedules and outcome. Missed and cancelled appointments stay in
            the history.
          </p>
        </div>
        {canSchedule && options.canCreateNew && state.status === "ready" && (
          <button type="button" className="btn btn-sm" onClick={bookNew} disabled={Boolean(busy)}>
            <Icon name="calendar" /> {busy === "new" ? "Starting…" : "Schedule new follow-up"}
          </button>
        )}
      </div>
      <div className="panel panel-pad">
        {blockedReason && (
          <p className="subtle-text" style={{ marginTop: 0 }}>
            {blockedReason}
          </p>
        )}
        {actionError && (
          <p className="field-error" role="alert">
            {actionError}
          </p>
        )}
        {state.status === "error" ? (
          <div className="state" role="alert">
            <Icon name="alert" />
            <strong>Could not load the follow-up history</strong>
            <span>{state.message}</span>
            <button type="button" className="btn btn-sm" onClick={() => setReload((value) => value + 1)}>
              Try again
            </button>
          </div>
        ) : loading && entries.length === 0 ? (
          <p className="appt-empty">Loading follow-up history…</p>
        ) : entries.length === 0 ? (
          <p className="appt-empty">No follow-ups yet.</p>
        ) : (
          <>
            <p className="subtle-text" style={{ marginTop: 0 }}>
              {Object.entries(counts)
                .map(([key, count]) => `${count} ${(HISTORY_STATES[key] || { label: key }).label.toLowerCase()}`)
                .join(" · ")}
            </p>
            <ul className="rec-list">
              {entries.map((entry) => {
                const meta = HISTORY_STATES[entry.state] || { label: entry.state, tone: "neutral" };
                const origin = originLabel(entry, formatDate);
                const recText = entry.recommendation && entry.recommendation.recommendation;
                return (
                  <li key={entry.key} id={historyAnchorId(entry)} tabIndex={-1} className="rec-item">
                    <div className="rec-main">
                      <strong>{when(entry.date)}</strong>
                      <FollowUpTypeBadge type={entry.type} />
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      {entry.reopenedAfter && <Badge tone="warning">{entry.reopenedAfter === "Missed" ? "Missed · book again" : "Cancelled · book again"}</Badge>}
                    </div>
                    <small className="muted block">
                      {entryKindLabel(entry, viewer)}
                      {entry.psychologist_id ? ` · ${names[entry.psychologist_id] || "Psychologist"}` : ""}
                      {origin ? ` · ${origin}` : ""}
                    </small>
                    {recText ? <p>{recText}</p> : null}
                    {entry.outcome ? <small className="muted block">Outcome: {entry.outcome}</small> : null}
                    {entry.state === "needs_review" && (
                      <small className="block">The attended session was not a Follow-up session, so this follow-up is still open for review.</small>
                    )}
                    {entry.state === "awaiting_attendance" && <small className="block">The appointment has started; attendance is not recorded yet.</small>}

                    {entry.timeline.length > 0 && (
                      <details>
                        <summary className="link-btn">
                          {entry.timeline.length === 1 ? "1 appointment" : `${entry.timeline.length} appointments`}
                          {entry.timeline.some((item) => item.status === "Rescheduled") ? " (rescheduled)" : ""}
                        </summary>
                        <ol className="status-trail">
                          {entry.timeline.map((item) => (
                            <li key={item.appointmentId}>
                              <strong>{appointmentStatusLabel(item.status)}</strong> · {when(item.starts_at)}
                              {item.psychologist_id ? ` · ${names[item.psychologist_id] || "Psychologist"}` : ""}
                              {item.session_type ? (
                                <span className="muted">
                                  {" "}
                                  · {item.session_type} session{item.session_status ? `, ${sessionStatusLabel(item.session_status).toLowerCase()}` : ""}
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}

                    {canSchedule && entry.kind === "requirement" && entry.type === "Type A" && (entry.needsScheduling || entry.state === "held") && (
                      <div>
                        <button type="button" className="appt-btn dark" onClick={() => bookRequirement(entry)} disabled={Boolean(busy)}>
                          {busy === entry.key ? "Opening…" : entry.state === "held" ? "Client answer / change time" : "Book follow-up"}
                        </button>
                      </div>
                    )}
                    {canSchedule && entry.kind === "recommendation" && entry.needsScheduling && (
                      <div>
                        <button type="button" className="appt-btn dark" onClick={() => bookRecommendation(entry)} disabled={Boolean(busy)}>
                          {busy === entry.key ? "Opening…" : "Book through follow-ups"}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      {booking && (
        <FollowUpBookingDialog
          followUp={booking}
          psychologistNames={names}
          notify={notify}
          onClose={() => setBooking(null)}
          onChanged={() => {
            setReload((value) => value + 1);
            if (onChanged) onChanged();
          }}
        />
      )}
    </section>
  );
}
