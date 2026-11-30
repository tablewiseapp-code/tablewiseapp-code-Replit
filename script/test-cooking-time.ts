// Cooking time picker (2026-11-24): Hands-on time = prep, Ready in = prep + cook, unknowns, combined daily limits, the
// legacy Mon–Fri limits, the Quick & easy default and the prep time every new recipe needs.
import assert from "node:assert/strict";
import { defaultSettings, planKey, sanitizeSettings, type BasicSettings } from "../client/src/lib/basic-settings";
import { durationText, fitsTime, minutesFor, sessionMinutes } from "../client/src/lib/recipe-time";
import { timesText } from "../client/src/lib/time-copy";
import { dayLimit, weeknightLimit, type EngineRecipe } from "../client/src/lib/preference-engine";
import { dishOptions, proposeCookingPlan } from "../client/src/lib/week-suggestions";
import { findMyDish } from "../client/src/lib/find-my-dish";
import { emptyPlan } from "../client/src/lib/meal-plan";
import { newRecipeInput, recipeInput } from "../server/request-schemas";

const r = (id: string, prepTime: number | null, cookTime: number | null, patch: Partial<EngineRecipe> = {}): EngineRecipe =>
  ({ id, title: id, mealType: "Dinner", ingredients: ["4 potatoes", "1 tbsp oil"], tags: ["Dinner"], prepTime, cookTime, deviceRequirements: [], ...patch });
const full = (patch: (s: BasicSettings) => BasicSettings = s => s) =>
  patch({ ...defaultSettings(), kitchen: { devices: ["Oven", "Air fryer", "Stovetop", "Microwave"] } });

// ---------- Duration semantics ----------
const potatoes = r("baked-potatoes", 5, 60);
assert.equal(minutesFor(potatoes, "handsOn"), 5);
assert.equal(minutesFor(potatoes, "ready"), 65);
assert.equal(fitsTime(potatoes, { mode: "handsOn", max: 15 }), true, "baked potatoes: Hands-on 15");
assert.equal(fitsTime(potatoes, { mode: "ready", max: 15 }), false, "baked potatoes: not Ready in 15");
assert.equal(fitsTime(r("x", 15, 0), { mode: "ready", max: 15 }), true, "exactly 15 fits 15");
assert.equal(fitsTime(r("x", 16, 0), { mode: "ready", max: 15 }), false, "16 does not");
assert.equal(fitsTime(r("x", 15, 9), { mode: "handsOn", max: 15 }), true, "exactly 15 hands-on fits");
assert.equal(fitsTime(r("x", 16, 0), { mode: "handsOn", max: 15 }), false);
const stirred = r("risotto", 5, 20);
assert.equal(minutesFor(stirred, "handsOn"), 5, "5 prep + 20 cook (stirring) is 5 hands-on: the recorded prep");
assert.equal(minutesFor(stirred, "ready"), 25);
// Unknowns: a missing part makes that measure unknown; unknown never passes a finite cap, Any time passes it.
const legacy = r("legacy", null, 40);
assert.equal(minutesFor(legacy, "handsOn"), null);
assert.equal(minutesFor(legacy, "ready"), null, "Ready in needs both parts");
for (const mode of ["handsOn", "ready"] as const) {
  assert.equal(fitsTime(legacy, { mode, max: 45 }), false, `missing prep never matches a finite ${mode} cap`);
  assert.equal(fitsTime(legacy, { mode, max: null }), true, "Any time");
}
const noCook = r("prep-only", 10, null);
assert.equal(fitsTime(noCook, { mode: "handsOn", max: 15 }), true, "prep known, cook unknown: hands-on can match");
assert.equal(fitsTime(noCook, { mode: "ready", max: 45 }), false);
assert.equal(minutesFor(r("zero", 0, 0), "ready"), 0, "explicit zero is a value");
// Combined session: hands-on adds up; Ready in is the sequential sum; one unknown makes it unknown.
assert.equal(sessionMinutes([r("a", 8, 10), r("b", 9, 30)], "handsOn"), 17);
assert.equal(sessionMinutes([r("a", 8, 10), r("b", 9, 30)], "ready"), 57);
assert.equal(sessionMinutes([r("a", 8, 10), legacy], "handsOn"), null);

// ---------- Formatting ----------
assert.equal(timesText("en", { handsOn: 5, ready: 65 }, "handsOn"), "5 min hands-on · Ready in 1 hr 5 min");
assert.equal(timesText("en", { handsOn: 5, ready: 65 }, "ready"), "Ready in 1 hr 5 min · 5 min hands-on", "selected measure first");
assert.equal(timesText("en", { handsOn: null, ready: 40 }, "handsOn"), "Ready in 40 min", "only known measures; unknown is never 0");
assert.equal(timesText("ru", { handsOn: 5, ready: 65 }, "handsOn"), "5 минут активной готовки · Будет готово через 1 ч 5 мин");
assert.equal(timesText("he", { handsOn: 5, ready: 65 }, "handsOn"), "5 דקות עבודה במטבח · מוכן תוך שעה ו־5 דקות");
assert.equal(durationText("ru", 1), "1 минута");
assert.equal(durationText("ru", 22), "22 минуты");
assert.equal(durationText("he", 120), "שעתיים");

// ---------- Cook now (Find my dish) ----------
const catalog = [potatoes, r("quick-pan", 10, 10), legacy];
const base = { leaveOut: [], diets: [], allergies: [] };
const evening = new Date(2026, 10, 18, 19);
const cook = (time: Parameters<typeof findMyDish>[2]["time"]) => findMyDish(catalog, full(), { ...base, time }, evening).map(x => x.id).sort();
assert.deepEqual(cook({ mode: "handsOn", max: 15 }), ["baked-potatoes", "quick-pan"]);
assert.deepEqual(cook({ mode: "ready", max: 15 }), [], "one tap on Ready in with 15 kept: nothing; the picker stays");
assert.deepEqual(cook({ mode: "ready", max: 30 }), ["quick-pan"]);
assert.deepEqual(cook({ mode: "ready", max: null }), ["baked-potatoes", "legacy", "quick-pan"], "Any time keeps unknown times");

// ---------- Style default ----------
assert.equal(defaultSettings().setup.style, "quick", "an unchosen style is Quick & easy");
assert.equal(sanitizeSettings({ version: 2, setup: { style: "everyday" } }).setup.style, "everyday", "a saved Everyday cooking is kept");
assert.equal(sanitizeSettings({ version: 2, setup: { style: "chef" } }).setup.style, "chef");

// ---------- The Week: one limit per cooking day ----------
const SUN = 0, WED = 3;
assert.deepEqual(dayLimit(full(), WED), { mode: "handsOn", max: 15 }, "new, unconfigured: Hands-on time · 15 min");
const legacySettings = full(s => ({ ...s, setup: { ...s.setup, weeknightMax: { Breakfast: null, Lunch: null, Dinner: 30 } } }));
assert.equal(dayLimit(legacySettings, WED), null, "saved Mon–Fri limits stay the rule until a day budget is chosen");
assert.equal(weeknightLimit(legacySettings, WED), 30);
const adopted = { ...legacySettings, setup: { ...legacySettings.setup, timeBudget: { week: { mode: "ready" as const, max: 45 }, days: {} } } };
assert.equal(weeknightLimit(adopted, WED), null, "choosing a day budget ends the Mon–Fri limits: never both");
assert.deepEqual(dayLimit(adopted, WED), { mode: "ready", max: 45 });
assert.deepEqual(adopted.setup.weeknightMax, legacySettings.setup.weeknightMax, "legacy limits stay saved");
const kept = sanitizeSettings(JSON.parse(JSON.stringify(adopted)));
assert.deepEqual(kept.setup.timeBudget, adopted.setup.timeBudget, "the budget survives a save and reload");
assert.equal(planKey(full()), planKey(sanitizeSettings(JSON.parse(JSON.stringify(full())))), "an unchosen budget leaves the key unchanged");

// Two dishes of 8 and 9 hands-on minutes exceed a 15-minute day; raising Sunday admits the pair on Sunday only.
const eight = r("eight", 8, 20), nine = r("nine", 9, 20);
const budget = (days = {}) => full(s => ({ ...s, setup: { ...s.setup, timeBudget: { week: { mode: "handsOn", max: 15 }, days } } }));
assert.deepEqual(dishOptions([eight, nine], budget(), WED, { others: [eight] }).map(x => x.id), [], "8 + 9 > 15");
assert.deepEqual(dishOptions([eight, nine], budget(), WED).map(x => x.id).sort(), ["eight", "nine"], "each alone fits");
const sunday = budget({ [SUN]: { mode: "handsOn", max: 30 } });
assert.deepEqual(dishOptions([eight, nine], sunday, SUN, { others: [eight] }).map(x => x.id).sort(), ["eight", "nine"], "Sunday at 30: the pair fits");
assert.deepEqual(dishOptions([eight, nine], sunday, WED, { others: [eight] }).map(x => x.id), [], "Wednesday stays at 15");
// The draft never places a dish over its day's limit, and a day nothing fits stays empty (the Week says so).
const week = proposeCookingPlan(emptyPlan("2026-11-16"), [potatoes, r("slow", 40, 10), legacy], budget(), "2026-11-16");
assert.ok(week.plan.batches.length > 0 && week.plan.batches.every(b => b.recipeId === "baked-potatoes"), "draft: only dishes within 15 min hands-on");
assert.equal(proposeCookingPlan(emptyPlan("2026-11-16"), [r("slow", 40, 10)], budget(), "2026-11-16").plan.batches.length, 0);

// ---------- Every new recipe needs a prep time ----------
const recipe = { title: "Soup", ingredients: ["1 onion"], steps: ["Cook."] };
assert.equal(newRecipeInput.safeParse(recipe).success, false, "missing prep is refused");
assert.equal(newRecipeInput.safeParse({ ...recipe, prepTime: null }).success, false);
assert.equal(newRecipeInput.safeParse({ ...recipe, prepTime: -1 }).success, false, "negative is refused");
const zero = newRecipeInput.safeParse(JSON.parse(JSON.stringify({ ...recipe, prepTime: 0 })));
assert.ok(zero.success && zero.data.prepTime === 0, "explicit zero survives serialization");
assert.equal(recipeInput.safeParse(recipe).success, true, "a parsed preview may still lack it");

console.log("PASS cooking time: duration semantics, unknowns, formatting, Cook now, style default, daily limits, legacy limits, prep required");
