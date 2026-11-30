// My Basic Settings: persistence/migration, device AND/OR requirements, household restrictions, ranking, week filling.
// Pure checks, no browser or database. Run: npx tsx script/test-basic-settings.ts   (UI: script/test-basic-settings-browser.mjs)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultSettings, emptyMember, householdServings, loadSettings, methodChoices, availableDevices, missingAnswers, planKey, sanitizeSettings, settingsKey, updateSettings,
  type BasicSettings } from "../client/src/lib/basic-settings";
import { inferDeviceRequirements, satisfiesDevices, deviceRequirementsOf } from "../client/src/lib/device-requirements";
import { checkEligibility, mealReasons, personalize, rankRecipe, suggestReplacement, type EngineRecipe } from "../client/src/lib/preference-engine";
import { restrictionText, settingsText } from "../client/src/lib/settings-copy";
import { evaluateMeat } from "../shared/food-rules";
import { toPlannerRecipes } from "../client/src/lib/planner-recipes";
import { cookNowOptions, dishOptions, proposeCookingPlan } from "../client/src/lib/week-suggestions";
import { emptyPlan } from "../client/src/lib/meal-plan";
import { preferenceSummary } from "../client/src/lib/household-copy";
import { matchesPlannerFilters } from "../client/src/lib/planner-filters";
import { evaluateAllergen } from "../shared/food-rules";
import { activePreferenceChips, limitingReasons, matchCounts } from "../client/src/lib/active-preferences";
import { evaluateDiet } from "../shared/food-rules";
import { servingNutrition } from "../shared/recipe-nutrition";
import { mainCookingTool } from "../client/src/lib/recipe-tools";

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log(`PASS ${name}`); };
const memory = (initial: Record<string, string> = {}) => {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; }, failing: false };
};
// Default tags carry the catalog's explicit gluten-free and dairy-free marks, so these tests exercise the ingredient rules.
const recipe = (patch: Partial<EngineRecipe> & { steps?: string[] }): EngineRecipe => ({
  id: patch.id ?? "r", title: patch.title ?? "Recipe", ingredients: patch.ingredients ?? ["400 g potatoes"], tags: patch.tags ?? ["Dinner", "Gluten-free", "Dairy-free"],
  mealType: patch.mealType ?? "Dinner", prepTime: patch.prepTime ?? 10, cookTime: patch.cookTime ?? 20,
  deviceRequirements: patch.deviceRequirements ?? inferDeviceRequirements(patch.steps ?? []), equipment: patch.equipment, proteinType: patch.proteinType, verifiedNoCook: patch.verifiedNoCook,
});
/** A full kitchen unless the test says otherwise: unanswered devices are no device since 2026-11-21. */
const full = (): BasicSettings => ({ ...defaultSettings(), kitchen: { devices: ["Oven", "Air fryer", "Stovetop", "Microwave"] } });
const withSettings = (patch: (s: BasicSettings) => BasicSettings) => patch(full());

// ---------- Persistence ----------
test("unconfigured devices are no device (asked before suggesting), never every device; an explicit empty selection is preserved", () => {
  const store = memory();
  assert.equal(loadSettings(store).kitchen.devices, null);
  assert.deepEqual(availableDevices(loadSettings(store)), []);
  updateSettings(s => ({ ...s, kitchen: { devices: [] } }), store);
  assert.deepEqual(loadSettings(store).kitchen.devices, []);
  assert.deepEqual(availableDevices(loadSettings(store)), []);
  assert.deepEqual(methodChoices([]), ["No-cook"]);
});
test("v1 device settings migrate without loss (including an empty list); corrupt data falls back safely", () => {
  assert.deepEqual(loadSettings(memory({ [settingsKey]: JSON.stringify({ devices: ["Stovetop", "Microwave", "Toaster"] }) })).kitchen.devices, ["Stovetop", "Microwave"]);
  assert.deepEqual(loadSettings(memory({ [settingsKey]: JSON.stringify({ devices: [] }) })).kitchen.devices, []);
  assert.deepEqual(loadSettings(memory({ [settingsKey]: "{not json" })), defaultSettings());
  const partial = sanitizeSettings({ version: 2, dietary: { allergies: ["milk", "unicorn"] }, planning: { cookingDays: 99 } });
  assert.deepEqual(partial.dietary.allergies, ["milk"]);
  assert.equal(partial.planning.cookingDays, 7);
});
test("settings survive a reload and each write merges onto the latest stored copy (two tabs)", () => {
  const store = memory();
  updateSettings(s => ({ ...s, cooking: { ...s.cooking, weekday: { ...s.cooking.weekday, quick: true } } }), store);              // tab A
  updateSettings(s => ({ ...s, shopping: { ...s.shopping, pantry: ["rice"] } }), store);      // tab B, after A
  const reloaded = loadSettings(store);
  assert.equal(reloaded.cooking.weekday.quick, true);
  assert.deepEqual(reloaded.shopping.pantry, ["rice"]);
  assert.equal(reloaded.rev, 2);
});
test("weekday and weekend preferences are stored separately; an older shared set seeds both", () => {
  const old = sanitizeSettings({ version: 2, cooking: { weekdayMax: 30, quick: true, onePot: true } });
  assert.deepEqual(old.cooking.weekday, { quick: true, minimalCleanup: false, onePot: true, batch: false });
  assert.deepEqual(old.cooking.weekend, old.cooking.weekday);
  const split = sanitizeSettings({ version: 2, cooking: { weekday: { quick: true }, weekend: { batch: true } } });
  assert.equal(split.cooking.weekday.quick && !split.cooking.weekday.batch, true);
  assert.equal(split.cooking.weekend.batch && !split.cooking.weekend.quick, true);
});
test("a failed write throws and leaves stored settings unchanged (the page shows Unable to save — Retry)", () => {
  const store = memory();
  updateSettings(s => ({ ...s, cooking: { ...s.cooking, weekday: { ...s.cooking.weekday, quick: true } } }), store);
  const before = store.data[settingsKey];
  const broken = { getItem: store.getItem, setItem: () => { throw new Error("QuotaExceededError"); } };
  assert.throws(() => updateSettings(s => ({ ...s, cooking: { ...s.cooking, weekday: { ...s.cooking.weekday, batch: true } } }), broken));
  assert.equal(store.data[settingsKey], before);
});
test("household members have stable ids and can be added, edited and removed", () => {
  const store = memory();
  const a = emptyMember("adult", "Dana"), b = emptyMember("child", "Leo");
  updateSettings(s => ({ ...s, household: { ...s.household, members: [a, b] } }), store);
  updateSettings(s => ({ ...s, household: { ...s.household, members: s.household.members.map(m => m.id === b.id ? { ...m, allergies: ["milk"] } : m) } }), store);
  let saved = loadSettings(store).household.members;
  assert.deepEqual(saved.map(m => m.id), [a.id, b.id]);
  assert.deepEqual(saved[1].allergies, ["milk"]);
  updateSettings(s => ({ ...s, household: { ...s.household, members: s.household.members.filter(m => m.id !== a.id) } }), store);
  saved = loadSettings(store).household.members;
  assert.deepEqual(saved.map(m => m.name), ["Leo"]);
  assert.notEqual(a.id, b.id);
});
test("household servings: automatic from members and portion sizes, or fixed", () => {
  const s = withSettings(s => ({ ...s, household: { ...s.household, members: [emptyMember("adult", "A"), { ...emptyMember("adult", "B"), portion: "large" }, emptyMember("child", "C")] } }));
  assert.equal(householdServings(defaultSettings()), null);
  assert.equal(householdServings(s), 4); // 1 + 1.5 + 1 → 3.5 → 4
  assert.equal(householdServings({ ...s, household: { ...s.household, servingsMode: "fixed", fixedServings: 6 } }), 6);
});

// ---------- Device requirements ----------
const ovenOrAir = ["Heat the oven to 200°C or the air fryer to 180°C.", "Cook the wedges for 20 minutes until crisp."];
const ovenAndStove = ["Heat the oven to 180°C.", "Fry the onion in a frying pan over medium heat for 5 minutes.", "Bake for 25 minutes."];
const combined = ["Fry the chicken in a pan over medium-high heat until it reaches 74°C.", "Roast the potatoes in the oven or air fryer until golden."];
test("Oven OR Air fryer works with either device", () => {
  const req = inferDeviceRequirements(ovenOrAir);
  assert.deepEqual(req, [["Oven", "Air fryer"]]);
  assert.ok(satisfiesDevices(req, ["Oven"]) && satisfiesDevices(req, ["Air fryer"]) && !satisfiesDevices(req, ["Stovetop", "Microwave"]));
});
test("Oven AND Stovetop requires both", () => {
  const req = inferDeviceRequirements(ovenAndStove);
  assert.deepEqual(req, [["Oven"], ["Stovetop"]]);
  assert.ok(satisfiesDevices(req, ["Oven", "Stovetop"]) && !satisfiesDevices(req, ["Oven"]) && !satisfiesDevices(req, ["Stovetop"]));
});
test("(Oven OR Air fryer) AND Stovetop evaluates correctly", () => {
  const req = inferDeviceRequirements(combined);
  assert.deepEqual(req, [["Stovetop"], ["Oven", "Air fryer"]]);
  assert.ok(satisfiesDevices(req, ["Stovetop", "Air fryer"]) && satisfiesDevices(req, ["Stovetop", "Oven"]));
  assert.ok(!satisfiesDevices(req, ["Oven", "Air fryer"]) && !satisfiesDevices(req, ["Stovetop", "Microwave"]));
});
test("no-cook recipes need nothing; incidental and optional mentions are not requirements", () => {
  assert.deepEqual(inferDeviceRequirements(["Mix the oats and milk in a jar.", "Chill overnight. Leftovers keep in the fridge; reheat in the microwave if you like."]), []);
  assert.deepEqual(inferDeviceRequirements(["Pour boiling water over the couscous and cover for 5 minutes."]), []);
  assert.deepEqual(inferDeviceRequirements(["Line a baking tray with baking paper.", "Chill the bark until firm."]), []);
  assert.deepEqual(inferDeviceRequirements(["Bake in the oven for 20 minutes.", "Alternatively, air fry at 180°C for 12 minutes."]), [["Oven", "Air fryer"]]);
  assert.ok(satisfiesDevices([], []));
});
test("a required device stays required when it is also offered as an alternative elsewhere (conservative)", () => {
  const req = inferDeviceRequirements(["Fry the chicken in a frying pan until it reaches 74°C.", "Warm the tortillas in a dry frying pan or the microwave."]);
  assert.deepEqual(req, [["Stovetop"]]);
});
test("explicit recipe metadata overrides inference", () => {
  assert.deepEqual(deviceRequirementsOf({ steps: ovenAndStove, deviceRequirements: [["Air fryer"]] }), [["Air fryer"]]);
});

// ---------- Household restrictions & ranking ----------
const dana = { ...emptyMember("adult", "Dana"), diets: ["glutenFree" as const] };
const leo = { ...emptyMember("child", "Leo"), allergies: ["milk" as const], dislikes: ["mushrooms"] };
const family = withSettings(s => ({ ...s, household: { ...s.household, members: [emptyMember("adult", "Parent"), dana, leo] } }));
test("shared meals respect every member's hard restrictions; member-specific ones name the member", () => {
  const pasta = recipe({ ingredients: ["400 g dried pasta", "200 ml double cream", "1 onion"] });
  const result = checkEligibility(pasta, family);
  assert.equal(result.eligible, false);
  const kinds = result.reasons.map(r => r.kind === "diet" ? `${r.diet}:${r.members}` : r.kind === "allergy" ? `${r.allergen}:${r.members}` : r.kind);
  assert.deepEqual(kinds.sort(), [`glutenFree:${dana.id}`, `milk:${leo.id}`].sort());
  const safe = recipe({ ingredients: ["400 g potatoes", "2 tbsp olive oil", "1 tsp salt"], tags: ["Dinner", "Gluten-free", "Dairy-free"] });
  assert.equal(checkEligibility(safe, family).eligible, true);
  // Clean wording is not enough: without the catalog's explicit tag a recipe is never treated as gluten- or dairy-free.
  const untagged = checkEligibility({ ...safe, tags: ["Dinner"] }, family);
  assert.deepEqual(untagged.reasons.map(r => r.kind === "diet" || r.kind === "allergy" ? r.status : r.kind), ["uncertain", "uncertain"]);
  // Planning for Dana only: Leo's milk allergy no longer applies.
  const forDana = checkEligibility(recipe({ ingredients: ["400 g potatoes", "100 g cheddar cheese"], tags: ["Gluten-free"] }), family, [dana.id]);
  assert.equal(forDana.eligible, true);
});
test("unknown or ambiguous allergen information is never treated as safe", () => {
  assert.equal(evaluateAllergen("milk", ["200 g dark chocolate"]).status, "violates"); // chocolate counts as dairy unless dairy-free
  assert.equal(evaluateAllergen("milk", ["2 tbsp basil pesto"]).status, "uncertain");
  assert.equal(evaluateAllergen("milk", ["150 g dairy-free dark chocolate"]).status, "ok");
  assert.equal(evaluateAllergen("peanuts", []).status, "uncertain");
  const settings = withSettings(s => ({ ...s, dietary: { ...s.dietary, allergies: ["milk"] } }));
  const pesto = checkEligibility(recipe({ ingredients: ["2 tbsp basil pesto", "400 g potatoes"] }), settings);
  assert.equal(pesto.eligible, false);
  assert.equal(pesto.reasons[0].kind === "allergy" && pesto.reasons[0].status, "uncertain");
  const custom = withSettings(s => ({ ...s, dietary: { ...s.dietary, customAllergies: ["kiwi"] } }));
  assert.equal(checkEligibility(recipe({ ingredients: ["2 kiwis, sliced"] }), custom).eligible, false);
});
test("disliked ingredients lower the ranking but never hide a recipe", () => {
  const withMushrooms = recipe({ id: "m", ingredients: ["250 g mushrooms", "400 g potatoes"] });
  const plain = recipe({ id: "p", ingredients: ["400 g potatoes", "1 tbsp olive oil"] });
  assert.equal(checkEligibility(withMushrooms, family).eligible, true);
  assert.ok(rankRecipe(withMushrooms, family).score < rankRecipe(plain, family).score);
  assert.deepEqual(personalize([withMushrooms, plain], family).eligible.map(e => e.recipe.id), ["p", "m"]);
});
test("a soft time limit only lowers ranking; a hard maximum excludes", () => {
  const long = recipe({ prepTime: 30, cookTime: 90 });
  const soft = withSettings(s => ({ ...s, cooking: { ...s.cooking, weekdayMax: 30, weekendMax: 60 } }));
  assert.equal(checkEligibility(long, soft).eligible, true);
  assert.ok(rankRecipe(long, soft).concerns.includes("overTime"));
  assert.equal(checkEligibility(long, { ...soft, cooking: { ...soft.cooking, hardMax: true } }).eligible, false);
});
test("each day type ranks with its own preferences (list = weekday)", () => {
  const quickOne = recipe({ id: "quick", prepTime: 5, cookTime: 15, steps: ["Simmer in a saucepan for 15 minutes."] });
  const batchOne = recipe({ id: "batch", prepTime: 20, cookTime: 70, tags: ["Dinner", "Batch cooking"], steps: ["Simmer in a saucepan for an hour."] });
  const s = withSettings(s => ({ ...s, cooking: { ...s.cooking, weekday: { ...s.cooking.weekday, quick: true }, weekend: { ...s.cooking.weekend, batch: true } } }));
  assert.ok(rankRecipe(quickOne, s).score > rankRecipe(batchOne, s).score, "list uses weekday preferences");
  assert.ok(rankRecipe(batchOne, s, { day: "weekend" }).score > rankRecipe(quickOne, s, { day: "weekend" }).score);
});
test("an incompatible selected recipe gets a compatible replacement of the same meal type", () => {
  const oven = recipe({ id: "oven", steps: ["Bake in the oven for 30 minutes."] });
  const hob = recipe({ id: "hob", steps: ["Simmer in a saucepan for 20 minutes."] });
  const breakfast = recipe({ id: "b", mealType: "Breakfast", steps: [] });
  const noOven = withSettings(s => ({ ...s, kitchen: { devices: ["Stovetop"] } }));
  assert.equal(checkEligibility(oven, noOven).eligible, false);
  assert.equal(suggestReplacement(oven, [oven, hob, breakfast], ["oven"], noOven)?.id, "hob");
});

// ---------- Catalog: Weekly Meals filtering and My Recipes ----------
const catalog = JSON.parse(readFileSync("data/catalog/tablewise-recipes-v1.json", "utf8")).recipes as { id: string; steps: string[]; title: string }[];
const planner = toPlannerRecipes(catalog.map(r => ({ ...r, createdAt: "", updatedAt: "" })) as never);
test("incompatible recipes are excluded from Weekly Meals (list and name search); My Recipes data is untouched", () => {
  const microwaveOnly = withSettings(s => ({ ...s, kitchen: { devices: ["Microwave"] } }));
  const { eligible, excluded } = personalize(planner, microwaveOnly);
  // The catalog has no microwave recipe yet (a real gap): a microwave-only kitchen gets the verified no-cook dishes only.
  assert.ok(eligible.length > 0 && excluded.length > 0);
  assert.ok(eligible.every(e => e.recipe.verifiedNoCook || (e.recipe.deviceRequirements.length && satisfiesDevices(e.recipe.deviceRequirements, ["Microwave"]))));
  const search = eligible.map(e => e.recipe).filter(r => /pancake/i.test(r.title));
  assert.ok(search.every(r => satisfiesDevices(r.deviceRequirements, ["Microwave"])));
  const none = personalize(planner, withSettings(s => ({ ...s, kitchen: { devices: [] } })));
  assert.equal(none.eligible.length, 11, "No cooking appliances: the 11 reviewed no-cook recipes");
  assert.ok(none.eligible.every(e => e.recipe.verifiedNoCook && e.recipe.deviceRequirements.length === 0));
  assert.ok(planner.every(r => !r.verifiedNoCook || r.deviceRequirements.length === 0), "a verified no-cook recipe names no device");
  const pulledPork = planner.find(r => /slow-cooker-pulled-pork/.test(r.id))!;
  assert.deepEqual(pulledPork.deviceRequirements, [], "steps name no selectable device…");
  assert.ok(!none.eligible.some(e => e.recipe.id === pulledPork.id), "…but missing metadata is not no-cook");
  // My Recipes reads the API list directly and never imports the engine.
  assert.ok(!/preference-engine|basic-settings/.test(readFileSync("client/src/pages/recipe-list.tsx", "utf8")));
  // Default settings hide nothing and keep the original order.
  assert.deepEqual(personalize(planner, full()).eligible.map(e => e.recipe.id), planner.map(r => r.id));
});
test("meal-type and dietary filters still work on top of personalization", () => {
  const none = { maxMinutes: null, dietary: [], mealType: ["Breakfast"], cookingMethod: [], source: [], proteinType: [], withNotes: false,
    modifiedByMe: false, myPicks: false, minRating: null, servings: null, mustInclude: [], mustExclude: [] };
  const vegetarian = withSettings(s => ({ ...s, dietary: { ...s.dietary, diets: ["vegetarian"] } }));
  const shown = personalize(planner, vegetarian).eligible.map(e => e.recipe).filter(r => matchesPlannerFilters(r, none, "total", { isMyPick: false, rating: null }));
  assert.ok(shown.length > 0 && shown.every(r => r.mealType === "Breakfast" && !/\b(bacon|chicken|ham|salmon|sausages?)\b/i.test(r.ingredients.join(" "))));
});

test("Weekly Meals filters work on top of saved restrictions; clearing them keeps the restrictions", () => {
  const glutenFree = withSettings(s => ({ ...s, dietary: { ...s.dietary, diets: ["glutenFree"] } }));
  const baseline = personalize(planner, glutenFree).eligible.map(e => e.recipe);
  const none = { maxMinutes: null, dietary: [], mealType: [], cookingMethod: [], source: [], proteinType: [], withNotes: false,
    modifiedByMe: false, myPicks: false, minRating: null, servings: null, mustInclude: [], mustExclude: [] };
  const meta = { isMyPick: false, rating: null };
  const withChicken = baseline.filter(r => matchesPlannerFilters(r, { ...none, proteinType: ["Chicken"] }, "total", meta));
  assert.ok(withChicken.length > 0 && withChicken.every(r => r.proteinType === "Chicken" && checkEligibility(r, glutenFree).eligible));
  const cleared = baseline.filter(r => matchesPlannerFilters(r, none, "total", meta));
  assert.equal(cleared.length, baseline.length, "Clear filters returns to the saved baseline");
  assert.ok(cleared.length < planner.length, "…which still excludes non-gluten-free recipes");
});
test("active preference chips show exactly the saved values (none for defaults) in three languages", () => {
  const meal = (m: string) => m;
  assert.deepEqual(activePreferenceChips(defaultSettings(), "en", meal), []);
  const leo = { ...emptyMember("child", "Leo"), allergies: ["milk" as const] };
  const s = withSettings(s => ({ ...s, household: { ...s.household, members: [emptyMember("adult", "Dana"), leo] },
    dietary: { ...s.dietary, diets: ["glutenFree"], dislikes: ["mushrooms"], preferredCuisines: ["Italian"] },
    kitchen: { devices: ["Stovetop", "Microwave"] }, cooking: { ...s.cooking, weekdayMax: 30, weekend: { ...s.cooking.weekend, batch: true } },
    planning: { ...s.planning, meals: ["Dinner"], cookingDays: 4 } }));
  const en = activePreferenceChips(s, "en", meal);
  const text = (group: string) => en.filter(c => c.group === group).map(c => c.text);
  assert.deepEqual(text("hard"), ["Gluten-free", "Allergy: milk (Child 1)", "Devices: Stovetop · Microwave"]);
  assert.deepEqual(text("planning"), ["Adults: 1 · Children: 1", "2 servings", "Plans: Dinner", "4 cooking days"]);
  assert.deepEqual(text("soft"), ["Weekdays: up to 30 min", "Weekend: batch cooking", "Likes: Italian", "Dislikes: mushrooms"]);
  assert.ok(activePreferenceChips(s, "ru", meal).some(c => c.text === "Аллергия: молоко (Leo)"));
  assert.ok(activePreferenceChips(s, "he", meal).some(c => c.text === "ללא גלוטן"));
  const hard = activePreferenceChips({ ...s, cooking: { ...s.cooking, hardMax: true } }, "en", meal);
  assert.ok(hard.some(c => c.group === "hard" && c.text === "Never over 30 min") && !hard.some(c => c.id === "weekday-time"));
  assert.deepEqual(activePreferenceChips(withSettings(s => ({ ...s, kitchen: { devices: [] } })), "en", meal).map(c => c.text), ["No cooking devices"]);
});
test("when nothing matches, the most limiting restrictions are named", () => {
  const s = withSettings(s => ({ ...s, kitchen: { devices: [] }, dietary: { ...s.dietary, allergies: ["eggs"] } }));
  const { excluded } = personalize(planner, s);
  const reasons = limitingReasons(excluded, "en", () => null);
  assert.ok(reasons.length > 0 && reasons.length <= 3);
  assert.match(reasons[0], /^needs Stovetop — \d+ recipes$/);
});
test("audit regressions: gluten in buns, muffins, rolls, pasta shapes, broth and wheat sauces is caught", () => {
  for (const line of ["6 burger buns, split", "4 English muffins, split", "2 sandwich rolls", "8 oz fettuccine", "2 cups chicken broth", "4 flatbreads", "1 pizza base", "2 croissants"]) {
    assert.equal(evaluateAllergen("gluten", [line]).status, "violates", line);
    assert.equal(evaluateDiet("glutenFree", [line]).status, "violates", line);
  }
  for (const line of ["2 tbsp fish sauce", "1 tbsp oyster sauce", "2 tbsp mustard or sauce", "4 pork sausages"]) assert.equal(evaluateAllergen("gluten", [line]).status, "uncertain", line);
  for (const line of ["250 g flat rice noodles", "2 tbsp tamari (gluten-free soy sauce)", "1 tbsp cornflour", "500 ml gluten-free vegetable stock"]) assert.equal(evaluateAllergen("gluten", [line]).status, "ok", line);
  assert.equal(evaluateDiet("vegetarian", ["300 g rump steak"]).status, "violates");
  assert.equal(evaluateAllergen("shellfish", ["200 g crawfish tails"]).status, "violates");
  assert.equal(evaluateAllergen("milk", ["4 pork sausages"]).status, "uncertain");
  assert.equal(evaluateAllergen("eggs", ["4 brioche buns"]).status, "uncertain");
});
test("every recipe that matches really passes each hard rule (independent re-check on the catalog)", () => {
  const strict = withSettings(s => ({ ...s, dietary: { ...s.dietary, diets: ["glutenFree", "vegetarian"], allergies: ["gluten", "milk", "peanuts"] },
    kitchen: { devices: ["Stovetop", "Microwave"] } }));
  const { eligible } = personalize(planner, strict);
  assert.ok(eligible.length > 0);
  for (const { recipe: r } of eligible) {
    for (const d of ["glutenFree", "vegetarian"] as const) assert.equal(evaluateDiet(d, r.ingredients).status, "ok", `${r.title}: ${d}`);
    for (const a of ["gluten", "milk", "peanuts"] as const) assert.equal(evaluateAllergen(a, r.ingredients).status, "ok", `${r.title}: ${a}`);
    assert.ok(satisfiesDevices(r.deviceRequirements, ["Stovetop", "Microwave"]), `${r.title}: devices`);
  }
  for (const title of ["Slow cooker pulled pork", "Homemade beef burgers", "Eggs Benedict", "Prawn pad thai"]) {
    assert.ok(!eligible.some(e => e.recipe.title === title), `${title} must not match a gluten allergy`);
  }
});
test("match counts are unique and consistent; page filters move recipes from matching to 'additional filters'", () => {
  const s = withSettings(s => ({ ...s, dietary: { ...s.dietary, diets: ["glutenFree"], allergies: ["gluten"] }, kitchen: { devices: ["Stovetop"] } }));
  const p = personalize(planner, s);
  const all = p.eligible.map(e => e.recipe);
  const c = matchCounts(p, all);
  assert.equal(c.total, planner.length);
  assert.equal(c.matching + c.bySettings + c.byFilters, c.total);
  assert.equal(c.byFilters, 0);
  assert.equal(c.bySettings, new Set(p.excluded.map(e => e.recipe.id)).size);
  const multi = p.excluded.filter(e => new Set(e.eligibility.reasons.map(r => r.kind)).size > 1).length;
  assert.ok(multi > 0, "some recipes fail several rules");
  assert.ok(Object.values(c.breakdown).reduce((a, b) => a + b, 0) > c.bySettings, "breakdown may list a recipe twice, the total never does");
  assert.equal(c.breakdown.devices, p.excluded.filter(e => e.eligibility.reasons.some(r => r.kind === "device")).length);
  const chicken = all.filter(r => r.proteinType === "Chicken");
  const filtered = matchCounts(p, [...chicken, ...chicken]); // duplicates must not double-count
  assert.equal(filtered.matching, chicken.length);
  assert.equal(filtered.byFilters, all.length - chicken.length);
  assert.equal(filtered.bySettings, c.bySettings, "page filters never change the settings count");
  assert.equal(matchCounts(p, [planner.find(r => !all.includes(r))!]).matching, 0, "an excluded recipe can never count as matching");
});
test("filter order never changes results: every application order of the same filters gives the same recipes", () => {
  const glutenFree = withSettings(s => ({ ...s, dietary: { ...s.dietary, diets: ["glutenFree"] } }));
  const baseline = personalize(planner, glutenFree).eligible.map(e => e.recipe);
  const empty = { maxMinutes: null, dietary: [], mealType: [], cookingMethod: [], source: [], proteinType: [], withNotes: false,
    modifiedByMe: false, myPicks: false, minRating: null, servings: null, mustInclude: [], mustExclude: [], cuisine: [] as string[] };
  type F = typeof empty;
  // The sidebar order (meal type, time, protein, ingredients, dietary, method, source, cuisine) as edits.
  const edits: ((f: F) => F)[] = [
    f => ({ ...f, mealType: [...f.mealType, "Dinner"] }), f => ({ ...f, maxMinutes: 60 }), f => ({ ...f, proteinType: [...f.proteinType, "Chicken"] }),
    f => ({ ...f, mustExclude: [...f.mustExclude, "mushroom"] }), f => ({ ...f, dietary: [...f.dietary, "Kid friendly"] }),
    f => ({ ...f, cookingMethod: [...f.cookingMethod, "Stovetop"] }),
  ];
  const meta = { isMyPick: false, rating: null };
  const run = (order: number[]) => {
    const filters = order.reduce((f, i) => edits[i](f), empty);
    return baseline.filter(r => matchesPlannerFilters(r, filters, "total", meta)).map(r => r.id);
  };
  const reference = run([0, 1, 2, 3, 4, 5]);
  assert.ok(reference.length > 0 && reference.length < baseline.length);
  for (const order of [[5, 4, 3, 2, 1, 0], [2, 0, 5, 1, 3, 4], [4, 2, 0, 3, 5, 1], [3, 5, 1, 4, 0, 2]]) assert.deepEqual(run(order), reference, `order ${order}`);
  // Cuisine (under More filters) refines the saved baseline; removing it keeps the restriction.
  const italian = baseline.filter(r => matchesPlannerFilters(r, { ...empty, cuisine: ["Italian"] }, "total", meta));
  assert.ok(italian.length > 0 && italian.every(r => r.tags.includes("Italian") && checkEligibility(r, glutenFree).eligible));
  assert.equal(baseline.filter(r => matchesPlannerFilters(r, empty, "total", meta)).length, baseline.length);
  // Older saved filters without the cuisine field still work.
  const { cuisine: _drop, ...legacy } = empty;
  assert.equal(baseline.filter(r => matchesPlannerFilters(r, legacy, "total", meta)).length, baseline.length);
});
// ---------- Meal-specific recipe type and cooking time ----------
type Rules = BasicSettings["planning"]["mealRules"];
const withRules = (rules: Partial<Rules>, patch: (s: BasicSettings) => BasicSettings = s => s) =>
  withSettings(s => patch({ ...s, planning: { ...s.planning, mealRules: { ...s.planning.mealRules, ...rules } } }));
const acceptance = { Breakfast: { type: "meatless", max: 15 }, Lunch: { type: "meat", max: 30 }, Dinner: { type: "both", max: 45 } } as const;
const fits = (r: EngineRecipe, s: BasicSettings, meal: "Breakfast" | "Lunch" | "Dinner") => checkEligibility(r, s, undefined, meal).eligible;

test("Breakfast, Lunch and Dinner rules are independent, persist, and sanitize field by field", () => {
  const store = memory();
  updateSettings(s => ({ ...s, planning: { ...s.planning, mealRules: acceptance } }), store);
  assert.deepEqual(loadSettings(store).planning.mealRules, acceptance);
  updateSettings(s => ({ ...s, planning: { ...s.planning, mealRules: { ...s.planning.mealRules, Lunch: { type: "both", max: "none" } } } }), store);
  const after = loadSettings(store).planning.mealRules;
  assert.deepEqual([after.Breakfast, after.Dinner], [acceptance.Breakfast, acceptance.Dinner], "changing Lunch leaves the others alone");
  assert.deepEqual(after.Lunch, { type: "both", max: "none" });
  const bad = sanitizeSettings({ version: 2, planning: { mealRules: { Breakfast: { type: "vegan", max: 17 }, Lunch: "x", Snack: { type: "meat" } } } });
  assert.deepEqual(bad.planning.mealRules, defaultSettings().planning.mealRules);
  assert.ok(!("Snack" in bad.planning.mealRules));
});
test("existing users keep their settings: no meal rules = Both and their weekday/weekend times", () => {
  const old = sanitizeSettings({ version: 2, cooking: { weekdayMax: 30, weekendMax: 60 }, planning: { cookingDays: 5 } });
  assert.deepEqual(old.planning.mealRules, { Breakfast: { type: "both", max: null }, Lunch: { type: "both", max: null }, Dinner: { type: "both", max: null } });
  assert.equal(old.cooking.weekdayMax, 30); assert.equal(old.cooking.weekendMax, 60); assert.equal(old.planning.cookingDays, 5);
  assert.deepEqual(loadSettings(memory({ [settingsKey]: JSON.stringify({ devices: ["Oven"] }) })).planning.mealRules, defaultSettings().planning.mealRules);
});
test("meatless excludes meat, poultry and seafood; meat includes them; both accepts either; eggs and dairy are meatless", () => {
  const meats = [["2 chicken breasts"], ["400 g beef mince"], ["4 rashers bacon"], ["2 salmon fillets"], ["200 g prawns"], ["1 tin tuna"], ["300 g mussels"]];
  const meatless = [["3 eggs", "50 g cheddar", "100 ml milk"], ["400 g potatoes", "1 onion"], ["200 g Greek yogurt", "honey"]];
  const s = withRules({ Breakfast: { type: "meatless", max: null }, Lunch: { type: "meat", max: null }, Dinner: { type: "both", max: null } });
  for (const ingredients of meats) {
    const r = recipe({ ingredients });
    assert.equal(evaluateMeat(ingredients), "violates", ingredients[0]);
    assert.equal(fits(r, s, "Breakfast"), false, `meatless rejects ${ingredients[0]}`);
    assert.equal(fits(r, s, "Lunch"), true, `meat accepts ${ingredients[0]}`);
    assert.equal(fits(r, s, "Dinner"), true);
  }
  for (const ingredients of meatless) {
    const r = recipe({ ingredients });
    assert.equal(fits(r, s, "Breakfast"), true, `meatless accepts ${ingredients.join(", ")}`);
    assert.equal(fits(r, s, "Lunch"), false, `meat rejects ${ingredients.join(", ")}`);
    assert.equal(fits(r, s, "Dinner"), true);
  }
  // Classification reads ingredients, not titles or tags.
  assert.equal(fits(recipe({ title: "Chicken-style vegetable pie", tags: ["vegetarian"], ingredients: ["2 carrots", "1 sheet puff pastry"] }), s, "Breakfast"), true);
  assert.equal(fits(recipe({ title: "Garden salad", tags: ["vegetarian"], ingredients: ["1 lettuce", "100 g anchovies"] }), s, "Breakfast"), false);
});
test("time limits use total time (prep + cook); unknown time or ingredients never pass a meal rule", () => {
  const s = withRules({ Breakfast: { type: "both", max: 15 }, Dinner: { type: "both", max: "none" } });
  assert.equal(fits(recipe({ prepTime: 5, cookTime: 10 }), s, "Breakfast"), true);
  assert.equal(fits(recipe({ prepTime: 10, cookTime: 10 }), s, "Breakfast"), false, "20 min total is over 15 even though cook time alone is 10");
  assert.equal(fits(recipe({ prepTime: 20, cookTime: 0 }), s, "Breakfast"), false, "prep-only time counts");
  const unknown: EngineRecipe = { ...recipe({}), prepTime: null, cookTime: null, minutes: undefined };
  assert.deepEqual(mealReasons(unknown, s, "Breakfast"), [{ kind: "mealTime", meal: "Breakfast", minutes: null, max: 15 }], "missing time is not 0");
  assert.equal(fits(unknown, s, "Dinner"), true, "No limit accepts unknown time");
  assert.equal(fits(unknown, s, "Lunch"), true, "Lunch (not set) is unaffected");
  const typed = withRules({ Breakfast: { type: "meatless", max: null }, Lunch: { type: "meat", max: null } });
  for (const ingredients of [[], ["500 ml stock", "2 leeks"]]) {
    assert.equal(fits(recipe({ ingredients }), typed, "Breakfast"), false, `unverifiable is not meatless: ${ingredients}`);
    assert.equal(fits(recipe({ ingredients }), typed, "Lunch"), false, `unverifiable is not meat: ${ingredients}`);
  }
  assert.equal(mealReasons(recipe({ ingredients: [] }), typed, "Breakfast")[0].kind, "mealType");
});
test("global restrictions still apply: a meal setting never overrides allergies, diets or devices", () => {
  const s = withRules({ Lunch: { type: "meat", max: 60 }, Dinner: { type: "both", max: "none" } }, s => ({ ...s, dietary: { ...s.dietary, allergies: ["shellfish"], diets: ["porkFree"] } }));
  assert.equal(fits(recipe({ ingredients: ["200 g prawns"] }), s, "Lunch"), false);
  assert.equal(fits(recipe({ ingredients: ["4 rashers bacon"] }), s, "Lunch"), false);
  assert.equal(fits(recipe({ ingredients: ["2 chicken thighs"] }), s, "Lunch"), true);
  const hard = withRules({ Dinner: { type: "both", max: "none" } }, s => ({ ...s, cooking: { ...s.cooking, weekdayMax: 30, hardMax: true } }));
  assert.equal(fits(recipe({ prepTime: 30, cookTime: 30 }), hard, "Dinner"), false, "the global hard time limit still applies");
  const oven = withRules({ Breakfast: { type: "both", max: 60 } }, s => ({ ...s, kitchen: { devices: [] } }));
  assert.equal(fits(recipe({ steps: ["Bake in the oven for 20 minutes."] }), oven, "Breakfast"), false);
});
test("the general list keeps global rules only; a meal's rules apply to that meal's recipes when it is selected", () => {
  const s = withRules(acceptance);
  const bacon = recipe({ id: "bacon-bkf", mealType: "Breakfast", ingredients: ["4 rashers bacon", "2 eggs"] });
  const steak = recipe({ id: "steak", mealType: "Dinner", ingredients: ["2 steaks"], prepTime: 10, cookTime: 20 });
  const oats = recipe({ id: "oats", mealType: "Breakfast", ingredients: ["80 g oats", "200 ml milk"], prepTime: 2, cookTime: 5 });
  const all = [bacon, steak, oats];
  const ids = (ctx = {}) => personalize(all, s, ctx).eligible.map(e => e.recipe.id).sort();
  assert.deepEqual(ids(), ["bacon-bkf", "oats", "steak"], "no meal selected: nothing hidden by meal rules");
  assert.deepEqual(ids({ meals: ["Breakfast"] }), ["oats", "steak"], "Breakfast rules only touch Breakfast recipes");
  assert.deepEqual(ids({ meals: ["Dinner"] }), ["bacon-bkf", "oats", "steak"]);
  // A Breakfast recipe that fails Breakfast is still eligible as Dinner.
  assert.equal(fits(bacon, s, "Dinner"), true);
});
test("per-meal recipe counts equal the rendered results for that meal (settings + meal rules + manual filters)", () => {
  const s = withRules(acceptance, s => ({ ...s, dietary: { ...s.dietary, allergies: ["fish"] } }));
  const pool = [
    recipe({ id: "b1", mealType: "Breakfast", ingredients: ["2 eggs", "toast"], prepTime: 5, cookTime: 5 }),
    recipe({ id: "b2", mealType: "Breakfast", ingredients: ["2 eggs", "bacon"], prepTime: 5, cookTime: 5 }),
    recipe({ id: "b3", mealType: "Breakfast", ingredients: ["oats", "milk"], prepTime: 10, cookTime: 10 }),
    recipe({ id: "b4", mealType: "Breakfast", ingredients: ["2 eggs", "smoked salmon"], prepTime: 5, cookTime: 0 }),
    recipe({ id: "l1", mealType: "Lunch", ingredients: ["chicken", "bread"], prepTime: 10, cookTime: 15 }),
    recipe({ id: "l2", mealType: "Lunch", ingredients: ["chickpeas", "bread"], prepTime: 10, cookTime: 0 }),
    recipe({ id: "l3", mealType: "Lunch", ingredients: ["tuna", "bread"], prepTime: 5, cookTime: 0 }),
    recipe({ id: "d1", mealType: "Dinner", ingredients: ["beef"], prepTime: 15, cookTime: 30 }),
    recipe({ id: "d2", mealType: "Dinner", ingredients: ["lentils"], prepTime: 15, cookTime: 40 }),
  ];
  const filters = { maxMinutes: null, dietary: [], mealType: [] as string[], cookingMethod: [], source: [], proteinType: [], withNotes: false, modifiedByMe: false,
    myPicks: false, minRating: null, servings: null, mustInclude: [] as string[], mustExclude: [] as string[] };
  const meta = { isMyPick: false, rating: null };
  const mealEligible = personalize(pool, s, { meals: ["Breakfast", "Lunch", "Dinner"] }).eligible.map(e => e.recipe);
  const count = (meal: string, f = filters) => mealEligible.filter(r => r.mealType === meal && matchesPlannerFilters({ ...r, tools: [], sourceType: "", proteinType: "",
    hasNotes: false, modifiedByMe: false, servingsRange: "" }, { ...f, mealType: [meal] }, "total", meta)).length;
  const shown = (meal: string, f = filters) => personalize(pool, s, { meals: [meal as "Breakfast"] }).eligible.map(e => e.recipe).filter(r => matchesPlannerFilters({ ...r, tools: [],
    sourceType: "", proteinType: "", hasNotes: false, modifiedByMe: false, servingsRange: "" }, { ...f, mealType: [meal] }, "total", meta));
  for (const meal of ["Breakfast", "Lunch", "Dinner"]) assert.equal(count(meal), shown(meal).length, meal);
  assert.deepEqual(shown("Breakfast").map(r => r.id), ["b1"], "meatless, 15 min, no fish");
  assert.deepEqual(shown("Lunch").map(r => r.id), ["l1"], "meat, 30 min; tuna excluded by the fish allergy");
  assert.deepEqual(shown("Dinner").map(r => r.id), ["d1"], "both, 45 min");
  const withExclude = { ...filters, mustExclude: ["toast"] };
  assert.equal(count("Breakfast", withExclude), 0); assert.equal(shown("Breakfast", withExclude).length, 0);
  const c = matchCounts(personalize(pool, s, { meals: ["Breakfast"] }), shown("Breakfast"));
  assert.equal(c.matching, 1); assert.equal(c.breakdown.meal, 3, "b2 (meat), b3 (20 min), b4 (salmon) fail Breakfast settings"); assert.equal(c.breakdown.allergies, 2, "b4 and l3 (fish)");
});
test("Fill my week uses each meal's own rules for each slot; replacements respect the meal's rules", () => {
  const s = withRules(acceptance, s => ({ ...s, planning: { ...s.planning, cookingDays: 1 }, cooking: { ...s.cooking, weekdayMax: 10 } }));
  const selected = [
    recipe({ id: "bacon", mealType: "Breakfast", ingredients: ["bacon", "eggs"], prepTime: 5, cookTime: 5 }),
    recipe({ id: "porridge", mealType: "Breakfast", ingredients: ["oats", "milk"], prepTime: 2, cookTime: 8 }),
    recipe({ id: "salad", mealType: "Lunch", ingredients: ["lettuce", "feta"], prepTime: 10, cookTime: 0 }),
    recipe({ id: "wrap", mealType: "Lunch", ingredients: ["chicken", "tortilla"], prepTime: 10, cookTime: 15 }),
    recipe({ id: "stew", mealType: "Dinner", ingredients: ["beans", "tomatoes"], prepTime: 10, cookTime: 30 }),
    recipe({ id: "roast", mealType: "Dinner", ingredients: ["lamb"], prepTime: 20, cookTime: 60 }),
  ];
  const pool = [selected[0], recipe({ id: "yogurt", mealType: "Breakfast", ingredients: ["yogurt", "berries"], prepTime: 5, cookTime: 0 }),
    recipe({ id: "ham", mealType: "Breakfast", ingredients: ["ham", "bread"], prepTime: 5, cookTime: 0 })];
  assert.equal(suggestReplacement(pool[0], pool, ["bacon"], s)?.id, "yogurt");
});
test("meal settings read correctly in English, Russian and Hebrew", () => {
  for (const lang of ["en", "ru", "he"]) {
    for (const key of ["mealRulesTitle", "recipeType", "mealType_both", "mealType_meatless", "mealType_meat", "mealMaxTime", "mealTimeDefault", "bd_meal", "mealCount", "pickOthers", "meal_Breakfast"]) {
      const text = settingsText(lang, key);
      assert.ok(text && text !== key, `${lang}.${key}`);
      if (lang !== "en") assert.notEqual(text, settingsText("en", key), `${lang}.${key} is translated`);
    }
    const reasons = mealReasons(recipe({ ingredients: ["bacon"], prepTime: 10, cookTime: 10 }), withRules({ Breakfast: { type: "meatless", max: 15 } }), "Breakfast");
    for (const r of reasons) assert.ok(!/[{}]/.test(restrictionText(lang, r, () => null)), `${lang} ${r.kind}`);
  }
  assert.equal(restrictionText("en", { kind: "mealTime", meal: "Breakfast", minutes: null, max: 15 }, () => null), "total time unknown (Breakfast: up to 15)");
  assert.equal(restrictionText("ru", { kind: "mealType", meal: "Lunch", type: "meat", status: "violates" }, () => null), "нет мяса, птицы или морепродуктов (Обед)");
  assert.equal(restrictionText("he", { kind: "mealType", meal: "Dinner", type: "meatless", status: "violates" }, () => null), "מכיל בשר, עוף או פירות ים (ארוחת ערב)");
  const chips = activePreferenceChips(withRules(acceptance), "en", m => m);
  assert.deepEqual(chips.filter(c => c.id.startsWith("meal-")).map(c => c.text), ["Breakfast: Meatless · 15 min", "Lunch: Meat · 30 min", "Dinner: 45 min"]);
});
// ---------- Individual food preferences (likes / dislikes per member) ----------
const kid = (name: string, favorites: string[] = [], dislikes: string[] = []) => ({ ...emptyMember("child", name), favorites, dislikes });
const withKids = (...members: ReturnType<typeof kid>[]) => withSettings(s => ({ ...s, household: { ...s.household, members } }));
const muffin = recipe({ id: "muffin", title: "Blueberry Muffins", mealType: "Breakfast", tags: ["Breakfast", "Baking"], ingredients: ["200 g flour", "150 g blueberries", "2 eggs"] });
const eggs = recipe({ id: "eggs", title: "Scrambled Eggs on Toast", mealType: "Breakfast", tags: ["Breakfast"], ingredients: ["4 eggs", "2 slices bread"] });
test("likes and dislikes are stored per member, persist, and keep the person's own words", () => {
  const store = memory();
  const mia = kid("Mia", ["muffins", "custom:strawberries"], ["mushrooms"]), sam = kid("Sam", ["pizza"], ["onions"]);
  updateSettings(s => ({ ...s, household: { ...s.household, members: [mia, sam] } }), store);
  const [a, b] = loadSettings(store).household.members;
  assert.deepEqual([a.id, a.favorites, a.dislikes], [mia.id, ["muffins", "custom:strawberries"], ["mushrooms"]]);
  assert.deepEqual([b.favorites, b.dislikes], [["pizza"], ["onions"]]);
  // Older members without likes, and unknown ids, sanitize safely.
  const old = sanitizeSettings({ version: 2, household: { members: [{ id: "abcd1234", name: "Old", favorites: ["unicorns", "muffins"] }, { id: "efgh5678", name: "Older" }] } });
  assert.deepEqual(old.household.members.map(m => m.favorites), [["muffins"], []]);
});
test("a dish like (muffins) matches by recipe title, an ingredient like (strawberries) by ingredient lines", () => {
  const s = withKids(kid("Mia", ["muffins"]));
  assert.ok(rankRecipe(muffin, s).matches.includes("favorite:muffins"));
  assert.ok(!rankRecipe(recipe({ title: "Pancakes", ingredients: ["1 leftover muffin, crumbled"] }), s).matches.length, "dishes don't match ingredient lines");
  const berries = withKids(kid("Mia", ["custom:strawberries"]));
  assert.ok(rankRecipe(recipe({ title: "Yogurt Pots", ingredients: ["200 g strawberries"] }), berries).matches.includes("favorite:custom:strawberries"));
  assert.ok(!rankRecipe(recipe({ title: "Strawberry-free Toast", ingredients: ["bread"] }), withKids(kid("Mia", ["custom:straw"]))).matches.length, "no naive substring match");
  assert.ok(rankRecipe(muffin, withKids(kid("Mia", ["custom:blueberry muffins"]))).matches.length, "free text matches the dish name");
});
test("the more members like a recipe, the higher it ranks; one long list can't outweigh everyone else", () => {
  const one = rankRecipe(muffin, withKids(kid("Mia", ["muffins"]), kid("Sam"))).score;
  const two = rankRecipe(muffin, withKids(kid("Mia", ["muffins"]), kid("Sam", ["muffins"]))).score;
  assert.ok(two > one && one > 0);
  const greedy = withKids(kid("Mia", ["muffins", "custom:blueberries", "custom:flour", "eggs"]), kid("Sam", ["omelette"]), kid("Ana", ["omelette"]));
  assert.ok(rankRecipe(eggs, greedy).score > rankRecipe(muffin, greedy).score, "two people's likes beat one person's four");
  // Only the members eating count.
  const twoKids = withKids(kid("Mia", ["muffins"]), kid("Sam", ["muffins"]));
  assert.equal(rankRecipe(muffin, twoKids, { memberIds: [twoKids.household.members[0].id] }).score, one);
  assert.deepEqual(rankRecipe(muffin, twoKids).matches.filter(m => m.startsWith("likedBy:")).length, 2);
});
test("dislikes lower a recipe but never hide it; an allergy always wins over a like", () => {
  const s = withKids(kid("Mia", [], ["muffins"]));
  const { eligible } = personalize([muffin, eggs], s);
  assert.deepEqual(eligible.map(e => e.recipe.id), ["eggs", "muffin"]);
  const allergic = { ...kid("Mia", ["muffins"]), allergies: ["eggs" as const] };
  const r = personalize([muffin, eggs], withKids(allergic, kid("Sam", ["muffins"])));
  assert.deepEqual([r.eligible.length, r.excluded.length], [0, 2], "a liked recipe with an allergen is still excluded");
});
test("breakfast on the real catalog: liked muffins come first, nothing is hidden, pagination comes after ranking", () => {
  const s = withKids(kid("Mia", ["muffins"]), kid("Sam", ["muffins"]));
  const breakfasts = planner.filter(r => r.mealType === "Breakfast");
  const plain = personalize(breakfasts, full(), { meals: ["Breakfast"] }).eligible.map(e => e.recipe.id);
  const ranked = personalize(breakfasts, s, { meals: ["Breakfast"] }).eligible.map(e => e.recipe);
  assert.equal(ranked.length, plain.length, "same recipes, only the order changes");
  const muffins = breakfasts.filter(r => /muffin/i.test(r.title));
  assert.ok(muffins.length >= 2);
  const firstPage = ranked.slice(0, muffins.length);
  assert.ok(firstPage.every(r => /muffin/i.test(r.title)), firstPage.map(r => r.title).join(", "));
  assert.deepEqual(personalize(breakfasts, withKids(kid("Mia"), kid("Sam")), { meals: ["Breakfast"] }).eligible.map(e => e.recipe.id), plain, "empty likes keep today's order");
});
test("lunch and dinner use the same likes", () => {
  const s = withKids(kid("Mia", ["pizza", "soup"]));
  const lunch = [recipe({ id: "wrap", title: "Chicken Wrap", mealType: "Lunch" }), recipe({ id: "soup", title: "Tomato Soup", mealType: "Lunch", tags: ["Lunch", "Soup"] })];
  assert.equal(personalize(lunch, s, { meals: ["Lunch"] }).eligible[0].recipe.id, "soup");
  const dinner = [recipe({ id: "stew", title: "Beef Stew" }), recipe({ id: "pizza", title: "Margherita Pizza" })];
  assert.equal(personalize(dinner, s, { meals: ["Dinner"] }).eligible[0].recipe.id, "pizza");
});
test("food preference copy is translated in English, Russian and Hebrew", () => {
  for (const lang of ["en", "ru", "he"]) for (const key of ["foodPrefs", "foodPrefsHint", "memberLikes", "memberDislikes", "ing_muffins", "ing_pizza", "likedByMember", "likedByMany"]) {
    const text = settingsText(lang, key);
    assert.ok(text && text !== key, `${lang}.${key}`);
    if (lang !== "en" && !["ing_pizza"].includes(key)) assert.notEqual(text, settingsText("en", key), `${lang}.${key} is translated`);
  }
  assert.equal(settingsText("he", "likedByMany", { count: 2 }), "אהוב על 2 מבני הבית");
});
test("Recipe View: defaults, kept choices, legacy Week switch, per-serving nutrition", () => {
  assert.deepEqual(defaultSettings().recipeView, { showNutrition: true, nutrients: ["calories", "protein", "fat", "fiber"], details: ["prepTime", "cookTime", "mainTool"] });
  // Nutrient choices survive nutrition off; unknown values are dropped; an empty choice stays empty.
  const kept = sanitizeSettings({ ...defaultSettings(), recipeView: { showNutrition: false, nutrients: ["sodium", "bogus", "fat"], details: ["mainTool", "x"] } });
  assert.deepEqual(kept.recipeView, { showNutrition: false, nutrients: ["fat", "sodium"], details: ["mainTool"] });
  assert.deepEqual(sanitizeSettings({ ...defaultSettings(), recipeView: { showNutrition: true, nutrients: [] } }).recipeView.nutrients, []);
  // Settings saved before Recipe View keep the Week's earlier browser switch.
  const old = { ...defaultSettings() } as Partial<BasicSettings>; delete old.recipeView;
  const g = globalThis as { localStorage?: unknown };
  g.localStorage = memory({ "tablewise:nutrition-details:v1": "true" });
  try {
    assert.equal(sanitizeSettings(old).recipeView.showNutrition, true);
    assert.equal(sanitizeSettings(null).recipeView.showNutrition, true);
    assert.equal(sanitizeSettings({ ...defaultSettings(), recipeView: { showNutrition: false } }).recipeView.showNutrition, false, "a saved choice wins");
  } finally { delete g.localStorage; }
  assert.equal(sanitizeSettings(old).recipeView.showNutrition, true, "no old switch: the default");
  g.localStorage = memory({ "tablewise:nutrition-details:v1": "false" });
  try { assert.equal(sanitizeSettings(old).recipeView.showNutrition, false, "old switch off is kept"); } finally { delete g.localStorage; }

  const totals = { caloriesKcal: 2000, proteinG: 128, carbsG: 0, fatG: 60, fiberG: 10, sugarG: 0 };
  const nutrition = { version: 1 as const, source: "ai-estimate" as const, model: "gpt", analyzedAt: new Date(0).toISOString(), inputHash: "a".repeat(64), assumptions: ["x"], totals };
  assert.deepEqual(servingNutrition({ nutrition, servings: "4" }), { estimated: true,
    values: { calories: 500, protein: 32, carbs: 0, fat: 15, sugars: 0, fiber: 2.5 } }, "totals ÷ servings; a recorded 0 stays; sodium unknown");
  for (const servings of [null, "", "0", "4-6", "12 muffins"]) assert.equal(servingNutrition({ nutrition, servings }), null, `no single serving count: ${servings}`);
  assert.equal(servingNutrition({ servings: "4", nutrition: { ...nutrition, model: "mock-data" } }), null, "placeholder values never shown");
  assert.equal(servingNutrition({ servings: "4" }), null, "imported recipe without nutrition");
  assert.deepEqual(servingNutrition({ nutrition, servings: "4", perServing: { sodium: 610, protein: Number.NaN } }), { estimated: false, values: { sodium: 610 } }, "stored per-serving wins");
  assert.equal(mainCookingTool({ steps: ["Chop on a cutting board with a knife.", "Roast in the oven."] }), "toolOven");
  assert.equal(mainCookingTool({ steps: ["Mix in a bowl."] }), null);
});
// ---------- Guided setup (2026-11-21): devices, missing answers, legacy households ----------
test("microwave-only: oven-only and oven-plus-stovetop are out; an alternative the microwave can do and verified no-cook are in", () => {
  const microwave = withSettings(s => ({ ...s, kitchen: { devices: ["Microwave"] } }));
  const fits = (steps: string[], extra: Partial<EngineRecipe> = {}) => checkEligibility(recipe({ steps, ...extra }), microwave).eligible;
  assert.equal(fits(["Bake in the oven for 30 minutes."]), false, "oven only");
  assert.equal(fits(["Bake in the oven for 30 minutes.", "Meanwhile simmer the sauce in a saucepan."]), false, "oven and stovetop");
  assert.equal(fits(["Heat in the microwave or a saucepan until hot."]), true, "Microwave OR Stovetop");
  assert.equal(fits(["Mix in a bowl and serve."], { verifiedNoCook: true }), true, "verified no-cook");
  const unknown = checkEligibility(recipe({ steps: ["Mix in a bowl and serve."] }), microwave);
  assert.equal(unknown.eligible, false, "no device named and not verified: unknown, not no-cook");
  assert.deepEqual(unknown.reasons, [{ kind: "device", missing: [], unknown: true }]);
  assert.equal(restrictionText("en", unknown.reasons[0], () => null), "kitchen equipment not recorded");
  assert.equal(checkEligibility(recipe({ steps: ["Mix in a bowl and serve."] }), withSettings(s => s)).eligible, true, "a full kitchen can cook it");
});
test("no cooking appliances admits verified no-cook only; unanswered devices are never every device", () => {
  const none = withSettings(s => ({ ...s, kitchen: { devices: [] } }));
  assert.equal(checkEligibility(recipe({ steps: ["Mix."], verifiedNoCook: true }), none).eligible, true);
  assert.equal(checkEligibility(recipe({ steps: ["Mix."] }), none).eligible, false);
  assert.equal(checkEligibility(recipe({ steps: ["Simmer in a saucepan."] }), none).eligible, false);
  assert.equal(checkEligibility(recipe({ steps: ["Simmer in a saucepan."] }), defaultSettings()).eligible, false, "null devices: nothing assumed");
});
test("missing answers: only what a household has not given; legacy settings keep what they have", () => {
  assert.deepEqual(missingAnswers(defaultSettings()), ["people", "restrictions", "kitchen"]);
  const answered = withSettings(s => ({ ...s, household: { ...s.household, members: [emptyMember("adult", "A")] }, setup: { ...s.setup, noRestrictions: true } }));
  assert.deepEqual(missingAnswers(answered), []);
  assert.deepEqual(missingAnswers({ ...answered, kitchen: { devices: null } }), ["kitchen"], "a legacy household with devices: null is asked My kitchen only");
  assert.deepEqual(missingAnswers({ ...answered, kitchen: { devices: [] } }), [], "no appliances is an answer");
  assert.deepEqual(missingAnswers(withSettings(s => ({ ...s, household: { ...s.household, servingsMode: "fixed" }, dietary: { ...s.dietary, allergies: ["milk"] } }))), [], "a fixed number and an allergy answer both");
  const memberRule = withSettings(s => ({ ...s, household: { ...s.household, members: [{ ...emptyMember("child", "Leo"), allergies: ["peanuts"] }] } }));
  assert.deepEqual(missingAnswers(memberRule), [], "member requirements count as answered");
});
test("setup progress, schedule and the store offer are saved but never ask the Week to update", () => {
  const s = defaultSettings();
  assert.equal(planKey({ ...s, setup: { ...s.setup, step: 3, scheduled: true }, shopping: { ...s.shopping, storesAsked: true } }), planKey(s));
  assert.notEqual(planKey({ ...s, setup: { ...s.setup, evenings: 4 } }), planKey(s), "the schedule itself changes dishes");
  const kept = sanitizeSettings({ ...s, setup: { ...s.setup, step: 4, scheduled: true }, shopping: { ...s.shopping, storesAsked: true } });
  assert.equal(kept.setup.step, 4); assert.equal(kept.setup.scheduled, true); assert.equal(kept.shopping.storesAsked, true);
  // Saved before 2026-11-21: a finished Your household already answered the cooking days; a skipped one did not.
  const legacy = (status: string) => { const raw = JSON.parse(JSON.stringify({ ...s, setup: { ...s.setup, status } })); delete raw.setup.scheduled; delete raw.setup.step; return sanitizeSettings(raw).setup; };
  assert.equal(legacy("done").scheduled, true); assert.equal(legacy("skipped").scheduled, false); assert.equal(legacy("done").step, 0);
});
test("Cook now: this time of day's meal first, then dinners; restrictions are never relaxed", () => {
  const list = [recipe({ id: "d", steps: ["Simmer in a saucepan."] }), recipe({ id: "b", mealType: "Breakfast", steps: ["Simmer in a saucepan."] }),
    recipe({ id: "o", steps: ["Bake in the oven."] })];
  const hob = withSettings(s => ({ ...s, kitchen: { devices: ["Stovetop"] } }));
  assert.deepEqual(cookNowOptions(list, hob, new Date(2026, 10, 19, 8)).map(r => r.id), ["b", "d"], "morning: breakfast first");
  assert.deepEqual(cookNowOptions(list, hob, new Date(2026, 10, 19, 19)).map(r => r.id), ["d", "b"], "evening: dinner first; the oven dish never");
  assert.deepEqual(cookNowOptions(list, withSettings(s => ({ ...s, kitchen: { devices: [] } })), new Date(2026, 10, 19, 19)), [], "nothing fits: empty, never relaxed");
});
test("Kid-friendly meals: lunch and dinner rank kid-friendly first, never as a restriction; saved and off by default", () => {
  assert.equal(defaultSettings().household.kidFriendly, false);
  assert.equal(sanitizeSettings({ ...defaultSettings(), household: { ...defaultSettings().household, kidFriendly: true } }).household.kidFriendly, true);
  const hob = ["Simmer in a saucepan."];
  const plain = recipe({ id: "plain", steps: hob }), kid = recipe({ id: "kid", steps: hob, tags: ["Dinner", "Kid friendly", "Gluten-free", "Dairy-free"] });
  const kidOven = recipe({ id: "kidOven", steps: ["Bake in the oven."], tags: ["Dinner", "Kid friendly"] });
  const kidBreakfast = recipe({ id: "kb", mealType: "Breakfast", steps: hob, tags: ["Breakfast", "Kid friendly"] });
  const off = withSettings(s => ({ ...s, kitchen: { devices: ["Stovetop"] } }));
  const on = { ...off, household: { ...off.household, kidFriendly: true } };
  assert.deepEqual(personalize([plain, kid], off).eligible.map(e => e.recipe.id), ["plain", "kid"], "off: unchanged order");
  assert.deepEqual(personalize([plain, kid, kidOven], on).eligible.map(e => e.recipe.id), ["kid", "plain"], "on: kid-friendly first; an incompatible one never appears");
  assert.equal(rankRecipe(kidBreakfast, on).score, rankRecipe(kidBreakfast, off).score, "breakfast is not affected");
  assert.deepEqual(personalize([plain], on).eligible.map(e => e.recipe.id), ["plain"], "no kid-friendly dish: others still appear");
  assert.equal(cookNowOptions([plain, kid], on, new Date(2026, 10, 19, 19))[0].id, "kid", "Cook now uses it too");
});
test("Favorite cuisines: broad Asian maps to the catalog's Asian cuisines, counts once, and ranks without hiding", () => {
  const dish = (id: string, cuisine: string) => recipe({ id, steps: ["Simmer in a saucepan."], tags: ["Dinner", cuisine, "Gluten-free", "Dairy-free"] });
  const thai = dish("thai", "Thai"), chinese = dish("chinese", "Chinese"), italian = dish("italian", "Italian");
  const asian = withSettings(s => ({ ...s, dietary: { ...s.dietary, preferredCuisines: ["Asian"] } }));
  assert.deepEqual(personalize([italian, thai], asian).eligible.map(e => e.recipe.id), ["thai", "italian"], "Asian first, others still shown");
  const both = withSettings(s => ({ ...s, dietary: { ...s.dietary, preferredCuisines: ["Asian", "Chinese"] } }));
  assert.equal(rankRecipe(chinese, both).score, rankRecipe(chinese, asian).score, "overlapping choices count once");
  assert.deepEqual(sanitizeSettings({ ...defaultSettings(), dietary: { ...defaultSettings().dietary, preferredCuisines: ["Asian", "Thai", "Martian"] } }).dietary.preferredCuisines, ["Asian", "Thai"]);
  assert.deepEqual(personalize([italian], asian).eligible.map(e => e.recipe.id), ["italian"], "no Asian match: another eligible recipe");
});
test("preference summary in plain words, in three languages", () => {
  const s = withSettings(x => ({ ...x, dietary: { ...x.dietary, diets: ["vegetarian"], allergies: ["sesame"], preferredCuisines: ["Asian"] }, household: { ...x.household, kidFriendly: true } }));
  const meal = (m: string) => m;
  assert.equal(preferenceSummary(s, "en", meal), "Only Vegetarian recipes. No Sesame. Asian dishes first. Kid-friendly lunches and dinners first.");
  assert.equal(preferenceSummary(withSettings(x => ({ ...x, setup: { ...x.setup, noRestrictions: true } })), "en", meal), "No food requirements.");
  for (const lang of ["ru", "he"]) assert.ok(!/[A-Za-z]{4,}/.test(preferenceSummary(s, lang, () => "x").replace(/Asian|Vegetarian|Sesame/g, "")), `${lang} is translated`);
});
test("Paleo and Carnivore: ingredient rules plus the explicit tag; unknown never satisfies a strict diet", () => {
  assert.equal(evaluateDiet("paleo", ["400 g chicken thighs", "2 tbsp olive oil"]).status, "ok");
  for (const line of ["200 g basmati rice", "100 g cheddar cheese", "1 tbsp sugar", "400 g canned chickpeas", "2 slices bread"])
    assert.equal(evaluateDiet("paleo", [line]).status, "violates", line);
  assert.equal(evaluateDiet("paleo", ["300 ml chicken stock"]).status, "violates", "stock may hold gluten");
  assert.equal(evaluateDiet("paleo", ["1 tbsp curry paste"]).status, "uncertain");
  assert.equal(evaluateDiet("carnivore", ["2 ribeye steaks", "1 tsp salt", "40 g butter"]).status, "ok");
  for (const line of ["1 tsp black pepper", "2 cloves garlic", "1 tbsp olive oil", "1 onion"]) assert.equal(evaluateDiet("carnivore", [line]).status, "violates", line);
  const paleo = withSettings(s => ({ ...s, dietary: { ...s.dietary, diets: ["paleo"] } }));
  const clean = recipe({ steps: ["Simmer in a saucepan."], ingredients: ["400 g chicken thighs"], tags: ["Dinner"] });
  assert.equal(checkEligibility(clean, paleo).eligible, false, "clean wording without the Paleo tag is unknown, never Paleo");
  assert.equal(checkEligibility({ ...clean, tags: ["Dinner", "Paleo"] }, paleo).eligible, true);
});
test("acceptance: Paleo + Asian gets an Asian dish first; Carnivore + Asian still gets a Carnivore dish; nothing fits → empty — Cook now, Show another, draft, swap", () => {
  const hob = ["Fry in a frying pan over a high heat."];
  const d = (id: string, diet: string, cuisine: string, ingredients: string[]) => recipe({ id, steps: hob, ingredients, tags: ["Dinner", diet, cuisine] });
  const fixtures = [
    d("paleo-british", "Paleo", "British", ["400 g chicken thighs", "1 tbsp olive oil"]), d("paleo-thai", "Paleo", "Thai", ["400 g minced chicken", "1 lime"]),
    d("carni-american", "Carnivore", "American", ["2 ribeye steaks", "1 tsp salt"]), d("carni-french", "Carnivore", "French", ["8 lamb chops", "20 g butter"]),
    d("pasta-thai", "Dinner", "Thai", ["200 g rice noodles", "1 tbsp soy sauce"]),
  ];
  const household = (diet: "paleo" | "carnivore") => withSettings(s => ({ ...s, kitchen: { devices: ["Stovetop"] }, household: { ...s.household, servingsMode: "fixed" as const, fixedServings: 2 },
    dietary: { ...s.dietary, diets: [diet], preferredCuisines: ["Asian"] }, setup: { ...s.setup, style: "everyday" as const, evenings: 2 } }));
  const evening = new Date(2026, 10, 18, 19);
  // Cook now and Show another (the same list): Asian Paleo first, then the other Paleo dish; never the non-Paleo Thai dish.
  assert.deepEqual(cookNowOptions(fixtures, household("paleo"), evening).map(r => r.id), ["paleo-thai", "paleo-british"]);
  assert.deepEqual(cookNowOptions(fixtures, household("carnivore"), evening).map(r => r.id).sort(), ["carni-american", "carni-french"], "no Asian Carnivore: Carnivore dishes still come");
  // Week draft and swap (dishOptions is the picker for + Add dish, Swap and Try another).
  const paleoWeek = proposeCookingPlan(emptyPlan("2026-11-16"), fixtures, household("paleo"), "2026-11-16");
  assert.ok(paleoWeek.plan.batches.length > 0 && paleoWeek.plan.batches.every(b => b.recipeId.startsWith("paleo-")), "draft: Paleo only");
  assert.equal(dishOptions(fixtures, household("paleo"), 3)[0].id, "paleo-thai", "swap: Asian Paleo first");
  assert.ok(dishOptions(fixtures, household("carnivore"), 3).every(r => r.id.startsWith("carni-")), "swap: Carnivore only");
  // Both strict diets at once: no recipe satisfies both, so nothing is offered (never relaxed).
  const both = { ...household("paleo"), dietary: { ...household("paleo").dietary, diets: ["paleo", "carnivore"] as ("paleo" | "carnivore")[] } };
  assert.deepEqual(cookNowOptions(fixtures, both, evening), []);
  assert.deepEqual(dishOptions(fixtures, both, 3), []);
  assert.equal(proposeCookingPlan(emptyPlan("2026-11-16"), fixtures, both, "2026-11-16").plan.batches.length, 0);
});
console.log(`All ${passed} My Basic Settings tests passed.`);
