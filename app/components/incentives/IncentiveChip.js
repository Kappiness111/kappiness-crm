"use client";

import { useEffect, useMemo, useState } from "react";
import Dialog from "../Dialog";
import Icon from "../Icon";
import IncentiveProgressCard from "./IncentiveProgressCard";
import { classifyLoadError } from "../../lib/backendErrors";
import { MONTHLY_GOAL_TARGET, computeProgress, listCompletedSince, periodNoun, periodRange } from "../../lib/incentivesApi";

/* Top-bar chip for a psychologist: "Incentive 12/110", Completed sessions this clinic month against the 110-session
   monthly goal. Opens the full progress card. Hidden until loaded. */
export default function IncentiveChip({ psychologistId, now }) {
  const [data, setData] = useState({ target: null, completed: [] });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    async function load() {
      try {
        const completed = await listCompletedSince(periodRange(MONTHLY_GOAL_TARGET.period).start, psychologistId);
        if (!cancelled) setData({ target: MONTHLY_GOAL_TARGET, completed });
      } catch (error) {
        classifyLoadError(error, "Failed to load incentive progress:"); // the chip stays hidden either way
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId]);

  const progress = useMemo(() => (data.target ? computeProgress(data.target, data.completed, now) : null), [data, now]);
  if (!progress) return null;

  return (
    <>
      <button
        type="button"
        className={`btn btn-ghost btn-sm incentive-chip ${progress.pace === "achieved" ? "is-done" : ""}`}
        onClick={() => setOpen(true)}
        title={`Incentive: ${progress.completed} of ${progress.required} sessions completed this ${periodNoun(progress.period)}`}
      >
        <Icon name="checkCircle" />
        <span className="incentive-chip-label">Incentive</span>
        <b className="num">
          {progress.completed}/{progress.required}
        </b>
      </button>
      {open && (
        <Dialog titleId="incentive-dialog-title" title="Your incentive progress" size="md" onClose={() => setOpen(false)}>
          <div className="modal-body">
            <IncentiveProgressCard psychologistId={psychologistId} now={now} />
          </div>
        </Dialog>
      )}
    </>
  );
}
