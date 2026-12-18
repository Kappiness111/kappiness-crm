import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { lateArrivalMessage } from "../app/lib/lateArrival.js";

const APP = new URL("../app/", import.meta.url);
const source = (path) => readFileSync(new URL(path, APP), "utf8");
function appFiles(dir = APP.pathname.replace(/^\/([A-Za-z]:)/, "$1")) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? appFiles(path) : /\.(js|jsx|mjs)$/.test(name) ? [path] : [];
  });
}

test("late arrival: on time, already done or not set up yet says nothing extra", () => {
  assert.equal(lateArrivalMessage(null), "");
  assert.equal(lateArrivalMessage({ status: "on_time", delay_minutes: 0, moved: 0 }), "");
  assert.equal(lateArrivalMessage({ status: "already_applied", delay_minutes: 15, moved: 0 }), "");
});

test("late arrival: the moved appointments are counted", () => {
  assert.equal(
    lateArrivalMessage({ status: "shifted", delay_minutes: 15, moved: 2 }),
    "Arrived 15 min late. 2 later appointments today moved 15 min later."
  );
  assert.equal(
    lateArrivalMessage({ status: "shifted", delay_minutes: 5, moved: 1 }),
    "Arrived 5 min late. 1 later appointment today moved 5 min later."
  );
  assert.equal(
    lateArrivalMessage({ status: "no_later_appointments", delay_minutes: 15, moved: 0 }),
    "Arrived 15 min late. No later appointments to move today."
  );
});

// Only the reception "Arrived" button may move appointments; checklist ticks (often made after the fact) never do.
test("late arrival: the checklist tick does not call the shift", () => {
  assert.doesNotMatch(source("components/checklist/SessionChecklist.js"), /applyLateArrivalShift|apply_late_arrival_shift|lateArrival/);
});

test("late arrival: the Arrived button calls the shift after saving the arrival", () => {
  const page = source("page.js");
  const start = page.indexOf("async function markArrived(");
  assert.ok(start >= 0, "markArrived exists");
  const body = page.slice(start, page.indexOf("function arrivalFor(", start));
  const saved = body.indexOf("updateChecklist(item.id, { client_arrived: true })");
  const shift = body.indexOf("applyLateArrivalShift(item.id)");
  assert.ok(saved >= 0 && shift > saved, "the arrival is saved first, then the shift is applied");
});

test("late arrival: no other screen calls the shift", () => {
  const callers = appFiles()
    .filter((path) => /applyLateArrivalShift\(|rpc\("apply_late_arrival_shift"/.test(readFileSync(path, "utf8")))
    .map((path) => path.replace(/\\/g, "/").replace(/^.*\/app\//, ""))
    .sort();
  assert.deepEqual(callers, ["lib/checklistApi.js", "page.js"]);
});
