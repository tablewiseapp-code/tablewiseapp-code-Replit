// The Week as a cooking plan (docs/cooking-plan.md): draft, servings math, edits, groceries, deals and legacy plans.
// Pure logic; optional real-catalog pass with CATALOG_URL=http://localhost:5000.
import assert from "node:assert/strict";
import { defaultSettings, householdCounts, type BasicSettings } from "../client/src/lib/basic-settings";
import { addBatch, approvePlan, cookedOn, draftMeal, emptyPlan, moveToMeal, moveConflicts, moveCookingDay, removeBatch, restoreBatch, setServes, statusOf, swapBatch, type PlanState } from "../client/src/lib/meal-plan";
import { checkEligibility, total } from "../client/src/lib/preference-engine";
import { buildRecipeGroceryRows } from "../client/src/lib/grocery-meal-removal";
import { toPlannerRecipes, type PlannerRecipe } from "../client/src/lib/planner-recipes";
import { addLeftoverDays, cookingEvenings, dishOptions, proposeCookingPlan } from "../client/src/lib/week-suggestions";
import { weekDeals, type FoodDeal } from "../client/src/lib/food-deals";
import { batchFactor, batchTotal, fromLegacy, mealOf, planStatus, serveAmount, weekdayOf } from "../shared/cooking-plan";
import { weekPlanInput } from "../server/request-schemas";
import { baseServings } from "../client/src/lib/ingredient-scale";

const WEEK = "2026-11-16"; // Mon 16 … Sun 22
const empty = (): PlanState => emptyPlan(WEEK);
// A full kitchen: unanswered devices (null) are no device since 2026-11-21.
const settingsWith = (change: (s: BasicSettings) => void) => { const s = defaultSettings(); s.kitchen.devices = ["Oven", "Air fryer", "Stovetop", "Microwave"]; change(s); return s; };
let n = 0;
const ids = () => { let i = 0; return () => `b${++i}`; };
const recipe = (title: string, minutes: number, steps: number, tags: string[] = [], ingredients = ["2 carrots", "1 onion", "200 g rice"]) =>
  ({ id: `r${++n}`, title, ingredients, steps: Array.from({ length: steps }, (_, i) => `Step ${i + 1}`), prepTime: Math.round(minutes / 3),
    cookTime: minutes - Math.round(minutes / 3), servings: "4", tags: ["Dinner", ...tags] } as never);
const catalog: PlannerRecipe[] = toPlannerRecipes([
  recipe("Quick rice bowl", 15, 3, ["Gluten-free", "Kid friendly"]), recipe("Veg stir rice", 20, 4, ["Gluten-free"]),
  recipe("Carrot soup", 25, 4, ["Gluten-free", "Vegetarian"]), recipe("Weeknight pilaf", 30, 5, ["Gluten-free"]),
  recipe("Slow braise", 150, 14, ["Gluten-free"], ["1 kg beef", "2 carrots", "1 onion", "500 ml wine", "2 bay leaves", "1 tbsp tomato paste", "200 g rice"]),
  recipe("Untagged soup", 20, 3, [], ["2 carrots", "1 onion", "1 l water"]),
  recipe("Pasta bake", 40, 8, [], ["400 g pasta", "200 g cheese", "1 onion"]),
  recipe("Elaborate risotto", 70, 12, ["Gluten-free"], ["300 g rice", "1 onion", "1 l water", "50 g butter", "1 lemon", "parsley", "2 carrots"]),
  recipe("Teriyaki chicken with rice", 30, 5, [], ["400 g chicken thighs", "200 g rice", "3 tbsp soy sauce"]),
] as never);
const byId = new Map(catalog.map(r => [r.id, r]));
const cookDays = (plan: PlanState) => plan.batches.map(b => weekdayOf(b.cookDate)).sort();
const teriyaki = catalog.find(r => r.title === "Teriyaki chicken with rice")!;

// ---- Acceptance 1: preferred days exceed the target → all are scheduled.
assert.deepEqual(cookingEvenings(settingsWith(s => { s.setup.evenings = 2; s.setup.fixedDays = [1, 3, 5]; })), [1, 3, 5], "target 2, three preferred days → all three");
// ---- Acceptance 2: target 3, Wednesday and Sunday preferred → Friday is added (farthest from both, Sun–Mon adjacent).
assert.deepEqual(cookingEvenings(settingsWith(s => { s.setup.evenings = 3; s.setup.fixedDays = [3, 0]; })), [3, 5, 0], "Wed, Fri, Sun");
// No preferred day: spread across the week; "Not sure yet" means three; more preferred days win.
assert.deepEqual(cookingEvenings(settingsWith(s => { s.setup.evenings = 2; s.setup.fixedDays = []; })), [1, 4], "Mon and Thu");
assert.equal(cookingEvenings(settingsWith(s => { s.setup.evenings = null; })).length, 3);
assert.equal(cookingEvenings(settingsWith(s => { s.setup.evenings = null; s.setup.fixedDays = [1, 2, 3, 4]; })).length, 4);

// ---- The draft: one dish per cooking day, deterministic, at the household's adults and kids.
const quick = settingsWith(s => { s.setup.style = "quick"; s.setup.evenings = 3; s.setup.fixedDays = [5];
  s.household.members = [{ kind: "adult" }, { kind: "adult" }, { kind: "child" }, { kind: "child" }, { kind: "child" }].map((m, i) =>
    ({ id: `m${i}`, name: "", diets: [], allergies: [], customAllergies: [], dislikes: [], favorites: [], portion: null, ...m }) as never); });
assert.deepEqual(householdCounts(quick), { adults: 2, kids: 3 });
assert.deepEqual(householdCounts({ ...quick, household: { ...quick.household, servingsMode: "fixed", fixedServings: 5 } }), { adults: 5, kids: 0 }, "a fixed number wins over members");
const q = proposeCookingPlan(empty(), catalog, quick, WEEK, { newId: ids() });
assert.equal(q.plan.batches.length, 3);
assert.ok(cookDays(q.plan).includes(5), "Friday is scheduled");
assert.ok(q.plan.proposed && q.plan.approved === null);
assert.ok(q.plan.batches.every(b => b.serves.length === 1 && b.serves[0].date === b.cookDate && b.serves[0].adults === 2 && b.serves[0].kids === 3));
assert.equal(batchTotal(q.plan.batches[0], 4), 3.5, "two adults and three kids → 3.5 servings, half kept exactly");
assert.equal(new Set(q.plan.batches.map(b => b.recipeId)).size, 3, "no recipe repeats while others are eligible");
assert.deepEqual(proposeCookingPlan(empty(), catalog, quick, WEEK, { newId: ids() }).plan, q.plan, "stable across refreshes");
// A day that already has a dish keeps it.
const placed = addBatch(empty(), "r7", "2026-11-20", null, "mine");
const kept = proposeCookingPlan(placed, catalog, quick, WEEK, { newId: ids() });
assert.deepEqual(cookedOn(kept.plan, "2026-11-20").map(b => b.id), ["mine"], "a placed dish is never replaced");
// No household counts: a new dish makes the recipe's own yield.
assert.equal(serveAmount(addBatch(empty(), "r1", "2026-11-17", null).batches[0].serves[0], 4), 4);

// ---- Restrictions: one rule (checkEligibility) for the draft and the picker; never relaxed.
const chef = settingsWith(s => { s.setup.style = "chef"; s.setup.evenings = 4; s.setup.challenge = { when: "day", day: 5 }; s.setup.weeknightMax = { Breakfast: 10, Lunch: null, Dinner: 30 }; });
const c = proposeCookingPlan(empty(), catalog, chef, WEEK);
for (const b of c.plan.batches) { const d = weekdayOf(b.cookDate); if (d >= 1 && d <= 4) assert.ok(total(byId.get(b.recipeId)!)! <= 30, `weekday ${d} within 30 min`); }
const friday = byId.get(cookedOn(c.plan, "2026-11-20")[0].recipeId)!;
assert.ok(["Slow braise", "Elaborate risotto", "Pasta bake"].includes(friday.title), `ambitious Friday, got ${friday.title}`);
const gf = settingsWith(s => { s.dietary.diets = ["glutenFree"]; s.setup.evenings = 5; });
const ok = (id: string) => byId.get(id)!.tags.some(t => t.toLowerCase().replace(/[\s_-]/g, "") === "glutenfree");
assert.equal(checkEligibility(catalog.find(r => r.title === "Untagged soup")!, gf).eligible, false, "clean ingredients without the tag are not enough");
assert.ok(proposeCookingPlan(empty(), catalog, gf, WEEK).plan.batches.every(b => ok(b.recipeId)));
assert.ok(dishOptions(catalog, gf, 2).every(r => ok(r.id)), "the picker stays gluten-free");
const vegan = settingsWith(s => { s.dietary.diets = ["vegan"]; s.setup.evenings = 3; });
assert.equal(proposeCookingPlan(empty(), catalog, vegan, WEEK).plan.batches.length, 0, "no eligible recipe → the day stays empty");
// Filters narrow the picker; when nothing passes them, the restrictions alone decide.
assert.deepEqual(dishOptions(catalog, quick, 2, { fits: r => r.title === "Carrot soup" }).map(r => r.title), ["Carrot soup"]);
assert.ok(dishOptions(catalog, quick, 2, { fits: () => false }).length > 1);
assert.deepEqual(dishOptions(catalog, quick, 2, { fits: () => false, fallback: r => r.title === "Carrot soup" }).map(r => r.title), ["Carrot soup"], "the Deal-free fallback before every recipe");

// ---- Acceptance 3: two dishes on a day; swapping one leaves the other; moving onto a day with one dish → three.
let plan = addBatch(addBatch(addBatch(empty(), "r1", "2026-11-18", null, "w1"), "r2", "2026-11-18", null, "w2"), "r3", "2026-11-17", null, "t1");
assert.equal(cookedOn(plan, "2026-11-18").length, 2, "two dishes, one cooking day");
const swapped = swapBatch(plan, "w1", "r4");
assert.deepEqual(cookedOn(swapped, "2026-11-18").map(b => b.recipeId), ["r4", "r2"], "only the chosen dish changes");
assert.deepEqual(swapped.batches.find(b => b.id === "w1")!.serves, plan.batches.find(b => b.id === "w1")!.serves, "dates and portions stay");
const merged = moveCookingDay(swapped, "2026-11-18", "2026-11-17", {}, () => 0)!;
assert.deepEqual(cookedOn(merged, "2026-11-17").map(b => b.id), ["t1", "w1", "w2"], "a group of three, existing dish first");
assert.deepEqual(merged.batches.find(b => b.id === "w1")!.serves.map(s => s.date), ["2026-11-18"], "serving dates that stay valid are kept");
// Later: each dish's own cooking-day portions would come before the new day, so they are resolved first.
const later = moveCookingDay(swapped, "2026-11-18", "2026-11-20", { "w1:2026-11-18": "move", "w2:2026-11-18": "move" }, () => 2)!;
assert.deepEqual(cookedOn(later, "2026-11-20").map(b => b.serves), [[{ date: "2026-11-20", servings: 2 }], [{ date: "2026-11-20", servings: 2 }]]);
// Remove dish touches only that entry, including another batch of the same recipe; Undo restores it in place.
const twice = addBatch(plan, "r1", "2026-11-21", null, "again");
const removed = removeBatch(twice, "w1");
assert.deepEqual(removed.batches.map(b => b.id), ["w2", "t1", "again"]);
assert.deepEqual(restoreBatch(removed, twice.batches[0], 0), twice);

// ---- Acceptance 4: Sunday cooking covers Tuesday (next week). Yield 4, 400 g chicken; 2 adults + 3 kids on both dates.
plan = addBatch(empty(), teriyaki.id, "2026-11-22", householdCounts(quick), "sun");
plan = setServes(plan, "sun", [{ date: "2026-11-22", adults: 2, kids: 3 }, { date: "2026-11-24", adults: 2, kids: 3 }]);
const sun = plan.batches[0];
assert.equal(batchTotal(sun, baseServings(teriyaki.servings)), 7, "Make 7 servings");
assert.equal(statusOf(plan), "draft");
assert.equal(buildRecipeGroceryRows(plan.approved ?? [], catalog).size, 0, "a draft adds nothing to Groceries");
let approved = approvePlan(plan);
assert.equal(statusOf(approved), "approved");
const chicken = (p: PlanState) => [...buildRecipeGroceryRows(p.approved ?? [], catalog).values()].find(r => r.ingredient.endsWith("chicken thighs"))?.ingredient;
assert.equal(chicken(approved), "700 g chicken thighs", "approval contributes 700 g once");
assert.equal(chicken(approvePlan(approvePlan(approved))), "700 g chicken thighs", "approving again changes nothing");
const edited = setServes(approved, "sun", [{ date: "2026-11-22", adults: 2, kids: 3 }]);
assert.equal(statusOf(edited), "changed", "an edit after approval waits for Save changes");
assert.equal(chicken(edited), "700 g chicken thighs", "Groceries keep the approved amount until saved");
approved = approvePlan(edited);
assert.equal(chicken(approved), "350 g chicken thighs", "Save changes → 350 g");
// Another dish's contribution stays when this one changes.
const withRice = approvePlan(addBatch(approved, "r1", "2026-11-17", null, "rice"));
const riceRow = (p: PlanState) => [...buildRecipeGroceryRows(p.approved ?? [], catalog).values()].find(r => r.ingredient.endsWith(" rice"))?.ingredient;
assert.equal(riceRow(withRice), `${200 * 3.5 / 4 + 200} g rice`, "each dish counts with its own scale");
assert.equal(chicken(approvePlan(removeBatch(withRice, "sun"))), undefined, "removing a dish removes only its contribution");
assert.equal(riceRow(approvePlan(removeBatch(withRice, "sun"))), "200 g rice");
// Direct amounts in half servings replace adults and kids; a missing yield is asked for (and then used).
const half = setServes(plan, "sun", [{ date: "2026-11-22", servings: 2.5 }, { date: "2026-11-23", adults: 1, kids: 1 }]);
assert.equal(batchTotal(half.batches[0], 4), 4);
assert.equal(batchFactor({ ...sun }, null), null, "no yield → no scale until asked");
assert.equal(batchFactor({ ...sun, yield: 2 }, null), 3.5);

// ---- Acceptance 5: a move that conflicts with serving dates. Weeks run Monday–Sunday, so "Sunday → Monday" crosses
// into the next week; the same rule shown inside one week: Wednesday cooking for Wed and Fri, moved to Thursday.
let wed = approvePlan(setServes(addBatch(empty(), teriyaki.id, "2026-11-18", null, "wed"), "wed", [{ date: "2026-11-18", adults: 2, kids: 3 }, { date: "2026-11-20", adults: 2, kids: 3 }]));
assert.deepEqual(moveConflicts(wed, "2026-11-18", "2026-11-19"), [{ batchId: "wed", date: "2026-11-18" }], "Wednesday's portions are flagged");
const amount = (b: typeof sun, s: typeof sun.serves[0]) => serveAmount(s, 4);
assert.equal(moveCookingDay(wed, "2026-11-18", "2026-11-19", {}, amount), null, "nothing moves until each portion is resolved");
assert.equal(chicken(wed), "700 g chicken thighs", "cancel: plan and groceries unchanged");
const movedOn = moveCookingDay(wed, "2026-11-18", "2026-11-19", { "wed:2026-11-18": "move" }, amount)!;
assert.deepEqual(movedOn.batches[0].serves, [{ date: "2026-11-19", servings: 3.5 }, { date: "2026-11-20", adults: 2, kids: 3 }]);
const dropped = moveCookingDay(wed, "2026-11-18", "2026-11-19", { "wed:2026-11-18": "remove" }, amount)!;
assert.equal(batchTotal(dropped.batches[0], 4), 3.5);
assert.equal(moveCookingDay(setServes(wed, "wed", [{ date: "2026-11-18", servings: 2 }]), "2026-11-18", "2026-11-19", { "wed:2026-11-18": "remove" }, amount), null,
  "a dish left with no serving date blocks the move");

// ---- Acceptance 6: deals appear only when an offer applies; offers for planned dishes come first.
const deals: FoodDeal[] = [
  { id: "beef", category: "protein", store: "A", price: "$4.99", unit: "lb", terms: ["ground beef"] },
  { id: "thighs", category: "protein", store: "B", price: "$3.49", unit: "lb", terms: ["chicken thigh", "chicken thighs"], expires: "2026-11-30" },
  { id: "old", category: "produce", store: "C", price: "$1", unit: "lb", terms: ["carrot"], expires: "2026-11-01" },
];
assert.deepEqual(weekDeals([], WEEK, []), [], "zero offers → no row");
const offers = weekDeals(deals, WEEK, [teriyaki]);
assert.deepEqual(offers.map(o => [o.deal.id, o.dish]), [["thighs", teriyaki.title], ["beef", null]], "matching offer first; expired one hidden");
assert.deepEqual(weekDeals(deals, WEEK, [teriyaki], ["a"]).map(o => o.deal.id), ["beef"], "only My stores when chosen");
assert.deepEqual(weekDeals(deals, WEEK, [teriyaki], ["Elsewhere"]), [], "no offer from my stores → no row");

// ---- Plans saved before cooking days become dated dishes; a locked one stays approved (server/week-plans.ts).
const legacy = fromLegacy(WEEK, [{ recipeId: "r1", mealType: "Dinner", startDay: 0, spanDays: 1, servings: 4 }, { recipeId: "r2", mealType: "Lunch", startDay: 3, spanDays: 2 }]);
assert.deepEqual(legacy, [
  { id: "legacy-0", recipeId: "r1", cookDate: "2026-11-22", meal: "Dinner", serves: [{ date: "2026-11-22", servings: 4 }] },
  { id: "legacy-1", recipeId: "r2", cookDate: "2026-11-18", meal: "Lunch", serves: [{ date: "2026-11-18" }, { date: "2026-11-19" }] },
]);
assert.equal(planStatus(legacy, JSON.parse(JSON.stringify(legacy))), "approved");

// Three cooking days with Wednesday and Sunday fixed: both and one more (the farthest from them).
assert.deepEqual(cookingEvenings(settingsWith(s => { s.setup.evenings = 3; s.setup.fixedDays = [0, 3]; })), [3, 5, 0]);

if (process.env.CATALOG_URL) {
  const real = toPlannerRecipes(await (await fetch(`${process.env.CATALOG_URL}/api/recipes`)).json());
  const names = new Map(real.map(r => [r.id, r]));
  for (const [label, s] of [["quick", quick], ["chef", chef], ["gluten-free", gf]] as const) {
    const p = proposeCookingPlan(empty(), real, s, WEEK).plan;
    console.log(label, p.batches.map(b => `${b.cookDate}:${names.get(b.recipeId)!.title}`).join(" | "));
  }
}
// Meals (2026-11-20): a dish keeps the meal it was added for; older dishes and the draft's are dinners.
const lunch = addBatch(empty(), "r1", "2026-11-17", null, "l1", "Lunch");
assert.equal(mealOf(lunch.batches[0]), "Lunch");
assert.equal(mealOf(swapBatch(lunch, "l1", "r2").batches[0]), "Lunch", "Swap keeps the meal");
assert.equal(mealOf(addBatch(empty(), "r1", "2026-11-17", null, "d1").batches[0]), "Dinner", "no meal = dinner");
const breakfast = recipe("Oat porridge", 10, 2, ["Gluten-free"]) as { tags: string[] }; breakfast.tags = ["Breakfast", "Gluten-free"];
const withBreakfast = [...catalog, ...toPlannerRecipes([breakfast] as never)];
assert.equal(dishOptions(withBreakfast, settingsWith(() => {}), 2, { meal: "Breakfast" })[0].title, "Oat porridge", "+ Add breakfast offers breakfasts first");
assert.notEqual(dishOptions(withBreakfast, settingsWith(() => {}), 2)[0].title, "Oat porridge", "+ Add a dish still starts with dinners");
const body = (meal: unknown) => ({ weekStart: WEEK, proposed: true, selectedIds: [], batches: [{ id: "x", recipeId: "r1", cookDate: WEEK, serves: [{ date: WEEK }], meal }], approved: null });
assert.ok(weekPlanInput.safeParse(body("Lunch")).success && !weekPlanInput.safeParse(body("Snack")).success, "the server accepts only the three meals");
// ---- Meals to plan: a single suggestion goes under Dinner, else Lunch, else Breakfast; Move to lunch/dinner (2026-11-21).
assert.equal(draftMeal(["Breakfast", "Lunch", "Dinner"]), "Dinner");
assert.equal(draftMeal(["Breakfast", "Lunch"]), "Lunch");
assert.equal(draftMeal(["Breakfast"]), "Breakfast");
assert.equal(draftMeal([]), "Dinner");
{
  const lunchOnly = settingsWith(s => { s.planning.meals = ["Lunch"]; s.setup.evenings = 1; });
  const draft = proposeCookingPlan(empty(), catalog, lunchOnly, WEEK, { newId: ids() }).plan;
  assert.equal(draft.batches.length, 1, "one dish for one cooking day");
  assert.equal(mealOf(draft.batches[0]), "Lunch", "Lunch is the only planned meal: the suggestion is a lunch");
  // Chicken Monday lunch covering Mon–Tue, potatoes Monday dinner; approved. Move chicken to dinner and back.
  const mon = "2026-11-16";
  let p = addBatch(empty(), teriyaki.id, mon, { adults: 2, kids: 0 }, "chicken", "Lunch");
  p = setServes(p, "chicken", [{ date: mon, adults: 2, kids: 0 }, { date: "2026-11-17", adults: 2, kids: 0 }]);
  p = approvePlan(addBatch(p, "r1", mon, { adults: 2, kids: 0 }, "potatoes"));
  const amounts = (q: PlanState) => Object.fromEntries([...buildRecipeGroceryRows(q.approved!, catalog)].map(([k, r]) => [k, r.ingredient]));
  const rows = amounts(p);
  const moved = moveToMeal(p, "chicken", "Dinner");
  const chickenOf = (q: PlanState) => q.batches.find(b => b.id === "chicken")!;
  assert.deepEqual(moved.batches.map(b => [b.id, mealOf(b)]), [["potatoes", "Dinner"], ["chicken", "Dinner"]], "appended after the dinner already there");
  assert.deepEqual({ ...chickenOf(moved), meal: "Lunch" }, chickenOf(p), "recipe, cooking day, servings and dates stay");
  assert.equal(statusOf(moved), "approved", "the status stays");
  assert.deepEqual(amounts(moved), rows, "grocery quantities stay");
  const back = moveToMeal(moved, "chicken", "Lunch");
  assert.equal(mealOf(chickenOf(back)), "Lunch");
  assert.equal(mealOf(back.batches.find(b => b.id === "potatoes")!), "Dinner", "potatoes stay at dinner");
  assert.equal(moveToMeal(back, "chicken", "Lunch"), back, "already there: nothing changes");
  // Only Dinner planned: a manual move to Lunch stays on the plan; the next draft still suggests a dinner.
  const dinnerOnly = settingsWith(s => { s.planning.meals = ["Dinner"]; s.setup.evenings = 1; });
  const d = proposeCookingPlan(empty(), catalog, dinnerOnly, WEEK, { newId: ids() }).plan;
  const manual = moveToMeal(d, d.batches[0].id, "Lunch");
  assert.equal(mealOf(manual.batches[0]), "Lunch");
  assert.equal(mealOf(proposeCookingPlan(empty(), catalog, dinnerOnly, WEEK, { newId: ids() }).plan.batches[0]), "Dinner");
}

console.log("week suggestions: ok");

// ---- planKey: changes with what plans dishes, not with names, stores or the draft bookkeeping.
{
  const { planKey, defaultSettings } = await import("../client/src/lib/basic-settings");
  const base = settingsWith(() => {});
  assert.notEqual(planKey({ ...base, setup: { ...base.setup, evenings: 3 } }), planKey(base), "evenings change the key");
  assert.equal(planKey({ ...base, setup: { ...base.setup, suggested: ["x"], plannedWith: "abc" } }), planKey(base), "bookkeeping does not");
  assert.equal(planKey({ ...base, shopping: { ...base.shopping, stores: [{ id: "walmart", methods: ["delivery"] }] as never } }), planKey(base), "stores do not");
  assert.notEqual(planKey(base, { maxMinutes: 15 }), planKey(base), "changed recipe filters change the key");
  assert.equal(planKey(base, null), planKey(base), "default filters do not");
  console.log("plan key: ok");
}

{ // Cook extra (2026-11-29): each draft dish also feeds the next open day, at most two days later, within the week.
  const week = "2026-11-23", household = { adults: 2, kids: 1 };
  let plan = addBatch(addBatch(addBatch(emptyPlan(), "a", "2026-11-23", household, "mon"), "b", "2026-11-24", household, "tue"), "c", "2026-11-29", household, "sun");
  const next = addLeftoverDays(plan, week, household, new Set(["mon", "tue", "sun"]));
  const dates = (id: string) => next.batches.find(b => b.id === id)!.serves.map(s => s.date);
  assert.deepEqual(dates("mon"), ["2026-11-23", "2026-11-25"], "Tuesday is a cooking day: Wednesday");
  assert.deepEqual(dates("tue"), ["2026-11-24", "2026-11-26"], "Wednesday taken by Monday's dish: Thursday");
  assert.deepEqual(dates("sun"), ["2026-11-29"], "never past the week's Sunday");
  assert.deepEqual(next.batches.find(b => b.id === "mon")!.serves[1], { date: "2026-11-25", adults: 2, kids: 1 }, "household portions");
  plan = next;
  assert.deepEqual(addLeftoverDays(plan, week, household, new Set()).batches, plan.batches, "other dishes untouched");
  console.log("cook extra: ok");
}

{ // Daily nutrition goals (2026-11-29): one serving of each dish eaten that day; partial when data or a meal is missing.
  const { dayNutrition } = await import("../client/src/lib/day-nutrition");
  const household = { adults: 2, kids: 0 };
  let plan = addBatch(emptyPlan(), "soup", "2026-11-23", household, "a");
  plan = setServes(plan, "a", [{ date: "2026-11-23", adults: 2, kids: 0 }, { date: "2026-11-24", adults: 2, kids: 0 }]);
  plan = addBatch(plan, "pasta", "2026-11-24", household, "b");
  plan = addBatch(plan, "unknown", "2026-11-24", household, "c", "Lunch");
  const recipes = new Map<string, never>([
    ["soup", { perServing: { calories: 400.4, protein: 30 } } as never],
    ["pasta", { perServing: { calories: 700, protein: 25.6 } } as never],
    ["unknown", {} as never],
  ]);
  assert.deepEqual(dayNutrition(plan.batches, "2026-11-23", recipes, ["Dinner"]), { calories: 400, protein: 30, dishes: 1, missing: 0, partial: false });
  assert.deepEqual(dayNutrition(plan.batches, "2026-11-24", recipes, ["Dinner"]), { calories: 1100, protein: 56, dishes: 3, missing: 1, partial: true },
    "Monday's soup counts on Tuesday too; a dish without data makes it partial");
  assert.equal(dayNutrition(plan.batches, "2026-11-23", recipes, ["Lunch", "Dinner"])!.partial, true, "an unplanned meal makes it partial");
  assert.equal(dayNutrition(plan.batches, "2026-11-25", recipes, ["Dinner"]), null);
  console.log("day nutrition: ok");
}
