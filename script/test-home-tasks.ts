import assert from "node:assert/strict";
import { formatSpent, groupTasks, homePreview, localDate, nextDay, sectionOf, startTimer, stopTimer, timeSpent, type HomeTask } from "../shared/home-tasks";
import { musicLink } from "../client/src/lib/basic-settings";
import { homeTaskInput } from "../server/request-schemas";

const today = "2026-11-17";
let n = 0;
const task = (name: string, extra: Partial<HomeTask> = {}): HomeTask => ({
  id: name, name, dueDate: null, priority: "normal", image: null, completedAt: null, origin: null, timerStartedAt: null, timeSpentSeconds: null,
  createdAt: `2026-11-01T00:00:${String(n++).padStart(2, "0")}.000Z`, ...extra,
});

assert.equal(sectionOf({ dueDate: "2026-11-16" }, today), "overdue");
assert.equal(sectionOf({ dueDate: today }, today), "today");
assert.equal(sectionOf({ dueDate: "2026-11-18" }, today), "upcoming");
assert.equal(sectionOf({ dueDate: null }, today), "anytime");
assert.equal(nextDay("2026-12-31"), "2027-01-01");
assert.equal(nextDay("2028-02-28"), "2028-02-29");
assert.equal(localDate(new Date(2026, 0, 5, 23, 59)), "2026-01-05", "local calendar date, not UTC");

const tasks = [
  task("old low", { priority: "low" }),
  task("old normal"),
  task("new normal"),
  task("high", { priority: "high" }),
  task("upcoming later", { dueDate: "2026-11-30" }),
  task("upcoming soon", { dueDate: "2026-11-20" }),
  task("upcoming high", { dueDate: "2026-12-30", priority: "high" }),
  task("overdue", { dueDate: "2026-11-10" }),
  task("today low", { dueDate: today, priority: "low" }),
  task("today normal", { dueDate: today }),
  task("today high", { dueDate: today, priority: "high" }),
  task("done first", { completedAt: "2026-11-17T08:00:00.000Z", dueDate: today }),
  task("done last", { completedAt: "2026-11-17T09:00:00.000Z" }),
];
const groups = groupTasks(tasks, today);
const names = (list: HomeTask[]) => list.map(t => t.name);
assert.deepEqual(names(groups.anytime), ["high", "new normal", "old normal", "old low"]);
assert.deepEqual(names(groups.upcoming), ["upcoming high", "upcoming soon", "upcoming later"]);
assert.deepEqual(names(groups.today), ["today high", "today normal", "today low"]);
assert.deepEqual(names(groups.overdue), ["overdue"]);
assert.deepEqual(names(groups.completed), ["done last", "done first"], "completed are not in open sections");
assert.deepEqual(names(homePreview(tasks, today)).slice(0, 3), ["overdue", "today high", "today normal"]);
assert.deepEqual(names(homePreview([task("anytime"), task("soon", { dueDate: nextDay(today) })], today)), ["soon", "anytime"], "Home shows every open task: Upcoming before Anytime");

const valid = { name: "  Fold laundry ", dueDate: null, priority: "normal", image: null, completedAt: null };
assert.equal(homeTaskInput.parse(valid).name, "Fold laundry");
for (const bad of [{ ...valid, name: "   " }, { ...valid, dueDate: "2026-02-30" }, { ...valid, priority: "urgent" },
  { ...valid, ownerId: "x" }, { ...valid, image: "https://example.com/a.jpg" }]) {
  assert.equal(homeTaskInput.safeParse(bad).success, false, JSON.stringify(bad));
}
const parsed = homeTaskInput.parse(valid);
assert.equal(parsed.origin, null, "older clients and tasks: origin unknown");
assert.equal(parsed.timeSpentSeconds, null, "never started: time spent empty");
assert.equal(homeTaskInput.safeParse({ ...valid, origin: "settings" }).success, false);
assert.equal(homeTaskInput.safeParse({ ...valid, timeSpentSeconds: -1 }).success, false);

// Timer: Start, Pause, Resume, Done; only active intervals count.
const t0 = Date.parse("2026-11-29T10:00:00Z");
const never = { timerStartedAt: null, timeSpentSeconds: null };
assert.equal(timeSpent(never, t0), null);
assert.deepEqual(stopTimer(never, t0), never, "Done without Start leaves time spent empty");
const started = startTimer(never, t0);
assert.equal(timeSpent(started, t0 + 90_000), 90, "running interval counts, also after a reload (stored start)");
const paused = stopTimer(started, t0 + 90_000);
assert.deepEqual(paused, { timerStartedAt: null, timeSpentSeconds: 90 });
assert.equal(timeSpent(paused, t0 + 999_000), 90, "a pause does not count");
const resumed = startTimer(paused, t0 + 200_000);
assert.equal(stopTimer(resumed, t0 + 230_000).timeSpentSeconds, 120);
assert.equal(formatSpent(65), "1:05");
assert.equal(formatSpent(3725), "1:02:05");

assert.equal(musicLink("https://open.spotify.com/"), "https://open.spotify.com/");
for (const bad of ["http://music.example", "javascript:alert(1)", "spotify", 5, null]) assert.equal(musicLink(bad), null, String(bad));
console.log("home tasks: ok");
