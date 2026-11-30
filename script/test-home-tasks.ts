import assert from "node:assert/strict";
import { formatSpent, groupTasks, homePreview, localDate, nextDay, sectionOf, startTimer, stopTimer, timeSpent, type HomeTask } from "../shared/home-tasks";
import { musicLink } from "../client/src/lib/basic-settings";
import { prepOf, stillToBuy, syncPrepTasks } from "../client/src/lib/recipe-prep";
import { homeTaskInput } from "../server/request-schemas";

const today = "2026-11-17";
let n = 0;
const task = (name: string, extra: Partial<HomeTask> = {}): HomeTask => ({
  id: name, name, dueDate: null, priority: "normal", image: null, completedAt: null, origin: null, timerStartedAt: null, timeSpentSeconds: null, planItem: null,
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
// Prep tasks from approving the Week: once per dish, due the day before, kept in step with Save changes.
const stirFry = "tablewise:catalog:gf-basic:11-8", week = "2026-11-23";
const dish = { id: "d1", recipeId: stirFry, cookDate: "2026-11-25", serves: [{ date: "2026-11-25", servings: 4 }] };
const titles = new Map([[stirFry, "Chicken and rice stir-fry"]]);
let ids = 0;
const first = syncPrepTasks(week, [dish, { ...dish, id: "d2", recipeId: "other" }], titles, "en", [], () => `id${ids++}`);
assert.equal(first.save.length, 1, "only recipes with reviewed prep");
assert.deepEqual([first.save[0].name, first.save[0].dueDate, first.save[0].origin, first.save[0].planItem],
  ["Cook rice for tomorrow’s Chicken and rice stir-fry", "2026-11-24", "week", `${week}/d1/${stirFry}/0`]);
{ const { id: _id, ...body } = first.save[0]; assert.ok(homeTaskInput.safeParse(body).success, "the server accepts it"); }
const saved = first.save.map(w => ({ ...w, createdAt: "2026-11-23T00:00:00.000Z" }));
assert.deepEqual(syncPrepTasks(week, [dish], titles, "en", saved, () => "x"), { save: [], remove: [] }, "approving again: no duplicate");
const moved = syncPrepTasks(week, [{ ...dish, cookDate: "2026-11-27" }], titles, "en", saved, () => "x");
assert.deepEqual([moved.save[0].id, moved.save[0].dueDate], ["id0", "2026-11-26"], "Move day moves the due date, same task");
assert.deepEqual(syncPrepTasks(week, [], titles, "en", saved, () => "x").remove, ["id0"], "a removed dish removes its open prep");
const done = saved.map(task => ({ ...task, completedAt: "2026-11-24T18:00:00.000Z" }));
assert.deepEqual(syncPrepTasks(week, [], titles, "en", done, () => "x").remove, [], "completed prep is kept");
assert.deepEqual(syncPrepTasks(week, [{ ...dish, cookDate: "2026-11-27" }], titles, "en", done, () => "x").save[0].completedAt, done[0].completedAt, "completion survives a move");
assert.deepEqual(syncPrepTasks("2026-11-30", [], titles, "en", saved, () => "x").remove, [], "another week's prep is untouched");
assert.equal(syncPrepTasks(week, [dish], titles, "ru", [], () => "x").save[0].name, "Сварить рис для завтрашнего блюда «Chicken and rice stir-fry»");
assert.deepEqual(prepOf(saved[0])?.ingredients, ["2 cups cooked rice"]);
assert.equal(prepOf(task("plain")), null);

// Grocery reminder: unchecked items only; a recorded purchase of the same item (any amount) clears it.
assert.deepEqual(stillToBuy(["2 cups cooked rice", "1 onion"], new Set()), ["cooked rice", "onion"]);
assert.deepEqual(stillToBuy(["2 cups cooked rice", "1 onion"], new Set(["4 cups cooked rice", "extra:onion"])), ["onion"]);
console.log("home tasks: ok");
