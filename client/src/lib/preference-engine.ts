// Household preference engine. Pure and deterministic: no network, no AI, no storage.
// Eligibility (hard restrictions) is separate from ranking (soft preferences).
import { evaluateAllergen, evaluateDiet, evaluateMeat, likesCuisine, matchesFoodPref, mentionsTerm, recipeCuisine,
  type Allergen, type DietPattern, type RuleStatus } from "@shared/food-rules";
import { selectableDevices, satisfiesDevices, unmetGroups, type DeviceId, type DeviceRequirements } from "./device-requirements";
import { availableDevices, type BasicSettings, type Member } from "./basic-settings";
import { mealSlots, type MealSlot } from "./meal-plan";
import type { RecipeToolKey } from "./recipe-tools";
import { defaultTimeLimit, type TimeLimit } from "./recipe-time";

export type EngineRecipe = {
  id: string; title: string; ingredients: string[]; tags: string[]; mealType: string;
  prepTime?: number | null; cookTime?: number | null; minutes?: number;
  deviceRequirements: DeviceRequirements; equipment?: RecipeToolKey[]; proteinType?: string; stepCount?: number;
  /** Reviewed as needing no cooking device (verified-no-cook.ts). Steps that name no device are not proof of that. */
  verifiedNoCook?: boolean;
};
export type Restriction =
  /** unknown: the steps name no device and the recipe is not a verified no-cook dish (it could need any of them). */
  | { kind: "device"; missing: DeviceId[][]; unknown?: true }
  | { kind: "diet"; diet: DietPattern; status: Exclude<RuleStatus, "ok">; members: string[]; lines: string[] }
  | { kind: "allergy"; allergen: Allergen; status: Exclude<RuleStatus, "ok">; members: string[]; lines: string[] }
  | { kind: "customAllergy"; term: string; members: string[] }
  | { kind: "time"; minutes: number; max: number }
  /** Your household: a meal's Mon–Fri time limit, on a given day. Unknown time never passes. */
  | { kind: "dayTime"; day: number; minutes: number | null; max: number }
  /** Meal-specific rules (My Basic Settings → Weekly Meal Planning); only when a meal is being evaluated. */
  | { kind: "mealType"; meal: MealSlot; type: "meatless" | "meat"; status: Exclude<RuleStatus, "ok"> }
  | { kind: "mealTime"; meal: MealSlot; minutes: number | null; max: number };
export type Eligibility = {
  eligible: boolean;
  /** Hard restrictions that failed. Status "uncertain" means the wording could not be verified: still ineligible. */
  reasons: Restriction[];
  /** Household member ids the evaluation covered ("household" = the household-wide rules). */
  members: string[];
};
export type Ranking = { score: number; matches: string[]; concerns: string[] };

/** Recorded total time, or null. PlannerRecipe.minutes is an estimate (steps × 10) and never counts as a known time. */
export const total = (r: EngineRecipe) => (r.prepTime != null || r.cookTime != null ? (r.prepTime ?? 0) + (r.cookTime ?? 0) : null);
const HOUSEHOLD = "household";

/** The people a shared meal is for: everyone by default, or a chosen subset (future per-meal selection). */
export function diners(settings: BasicSettings, memberIds?: readonly string[]): Member[] {
  const all = settings.household.members;
  return memberIds ? all.filter(m => memberIds.includes(m.id)) : all;
}

const isMealSlot = (meal: string): meal is MealSlot => (mealSlots as readonly string[]).includes(meal);

/** A meal's own recipe-type and time rules. Unknown time or unverifiable ingredients never pass a rule (not treated as 0 / meatless). */
export function mealReasons(recipe: EngineRecipe, settings: BasicSettings, meal: MealSlot): Restriction[] {
  const rule = settings.planning.mealRules[meal];
  const reasons: Restriction[] = [];
  if (rule.type !== "both") {
    const meat = evaluateMeat(recipe.ingredients);
    const status = meat === "uncertain" ? "uncertain" : (meat === "violates") === (rule.type === "meatless") ? "violates" : null;
    if (status) reasons.push({ kind: "mealType", meal, type: rule.type, status });
  }
  const minutes = total(recipe);
  if (typeof rule.max === "number" && (minutes == null || minutes > rule.max)) reasons.push({ kind: "mealTime", meal, minutes, max: rule.max });
  return reasons;
}

// Restrictions the catalog marks with an explicit, build-verified tag. These need that tag as well as clean ingredient
// wording: a recipe without the tag (an import, an AI recipe, missing data) is never treated as suitable.
/** Larger than every other preference together, so a kid-friendly dish comes first whenever one is eligible. */
const KID_FIRST = 50;
const tagKey = (tag: string) => tag.toLowerCase().replace(/[\s_-]+/g, "");
const dietTags: Partial<Record<DietPattern, string[]>> = { vegetarian: ["vegetarian", "vegan"], vegan: ["vegan"], glutenFree: ["glutenfree"], dairyFree: ["dairyfree", "vegan"], paleo: ["paleo"], carnivore: ["carnivore"] };
const allergenTags: Partial<Record<Allergen, string[]>> = { gluten: ["glutenfree"], milk: ["dairyfree", "vegan"] };
const hasTag = (recipe: EngineRecipe, wanted: string[] | undefined) => !wanted || recipe.tags.some(tag => wanted.includes(tagKey(tag)));

/** A Mon–Fri meal limit is saved (the rule before the day budget, 2026-11-24). */
export const hasWeeknightLimits = (settings: BasicSettings) => mealSlots.some(m => settings.setup.weeknightMax[m] !== null);
/** The Week's time limit for all dishes cooked on a weekday (0 = Sunday): that day's override, else the weekly default.
 * Never chosen: Hands-on time · 15 min, unless Mon–Fri meal limits are saved; those stay the rule (null here) until the
 * person chooses a day budget. The two rules never apply together. */
export function dayLimit(settings: BasicSettings, day: number): TimeLimit | null {
  const b = settings.setup.timeBudget;
  if (!b) return hasWeeknightLimits(settings) ? null : defaultTimeLimit;
  return b.days[day] ?? b.week;
}

/** Your household's weekday limit for one meal, Mon–Fri; the chosen chef challenge evening's dinner is not limited.
 * None once a day budget is chosen (dayLimit replaces it). */
export function weeknightLimit(settings: BasicSettings, day: number, meal: MealSlot = "Dinner"): number | null {
  const s = settings.setup;
  if (s.timeBudget) return null;
  const max = s.weeknightMax[meal];
  if (max === null || day === 0 || day === 6) return null;
  return meal === "Dinner" && s.style === "chef" && s.challenge.when === "day" && s.challenge.day === day ? null : max;
}

/** Hard restrictions: devices, every diner's dietary patterns, allergies and custom allergies, excluded ingredients and an
 * explicit hard time limit. With `meal`, that meal's recipe-type and time rules too; with `day` (0 = Sunday), that day's
 * weeknight limit. Global restrictions always apply first and are never relaxed. The one rule for every suggestion. */
export function checkEligibility(recipe: EngineRecipe, settings: BasicSettings, memberIds?: readonly string[], meal?: MealSlot, day?: number): Eligibility {
  const reasons: Restriction[] = [];
  const people = diners(settings, memberIds);
  const devices = availableDevices(settings);
  const missing = unmetGroups(recipe.deviceRequirements, devices);
  if (missing.length) reasons.push({ kind: "device", missing });
  // No device found in the steps is missing data, not "no-cook": only a kitchen with every device can be sure to cook it.
  else if (!recipe.deviceRequirements.length && !recipe.verifiedNoCook && !selectableDevices.every(d => devices.includes(d)))
    reasons.push({ kind: "device", missing: [], unknown: true });

  // Who holds each restriction: household-wide rules apply to everyone.
  const holders = <T extends string>(household: T[], own: (m: Member) => T[]) => {
    const map = new Map<T, string[]>(household.map(x => [x, [HOUSEHOLD]]));
    for (const m of people) for (const x of own(m)) map.set(x, [...(map.get(x) ?? []), m.id]);
    return map;
  };
  for (const [diet, members] of holders(settings.dietary.diets, m => m.diets)) {
    const { status, lines } = evaluateDiet(diet, recipe.ingredients);
    if (status !== "ok") reasons.push({ kind: "diet", diet, status, members, lines });
    else if (!hasTag(recipe, dietTags[diet])) reasons.push({ kind: "diet", diet, status: "uncertain", members, lines: [] });
  }
  for (const [allergen, members] of holders(settings.dietary.allergies, m => m.allergies)) {
    const { status, lines } = evaluateAllergen(allergen, recipe.ingredients);
    if (status !== "ok") reasons.push({ kind: "allergy", allergen, status, members, lines });
    else if (!hasTag(recipe, allergenTags[allergen])) reasons.push({ kind: "allergy", allergen, status: "uncertain", members, lines: [] });
  }
  for (const [term, members] of holders(settings.dietary.customAllergies, m => m.customAllergies)) {
    if (mentionsTerm(term, recipe.ingredients)) reasons.push({ kind: "customAllergy", term, members });
  }
  const { hardMax, weekdayMax, weekendMax } = settings.cooking;
  const limit = Math.max(weekdayMax ?? 0, weekendMax ?? 0);
  const minutes = total(recipe);
  if (hardMax && limit > 0 && minutes != null && minutes > limit) reasons.push({ kind: "time", minutes, max: limit });
  if (meal) reasons.push(...mealReasons(recipe, settings, meal));
  const nightMax = day === undefined ? null : weeknightLimit(settings, day, meal);
  if (nightMax !== null && (minutes == null || minutes > nightMax)) reasons.push({ kind: "dayTime", day: day!, minutes, max: nightMax });
  return { eligible: reasons.length === 0, reasons, members: [HOUSEHOLD, ...people.map(m => m.id)] };
}

const keyIngredients = (r: EngineRecipe) => new Set(r.ingredients.map(line =>
  line.toLowerCase().replace(/^[\d.\/\s]+(g|kg|ml|l|tsp|tbsp|pinch|cloves?|slices?|sprigs?|sheets?)?\s+/, "").split(",")[0].trim())
  .filter(name => name && !/\b(salt|pepper|oil|water|sugar)\b/.test(name)));

export type RankContext = {
  memberIds?: readonly string[];
  /** Recipes already chosen this week (variety, ingredient reuse). */
  selected?: readonly EngineRecipe[];
  meta?: (id: string) => { isMyPick: boolean; rating: number | null };
  day?: "weekday" | "weekend";
  /** Meals being evaluated: a recipe whose meal type is listed must also pass that meal's own rules. Others are unaffected,
   * so a recipe that fails the Breakfast rule is not hidden when Dinner (or no meal) is being looked at. */
  meals?: readonly MealSlot[];
};
const mealFor = (recipe: EngineRecipe, ctx: RankContext) => (isMealSlot(recipe.mealType) && ctx.meals?.includes(recipe.mealType) ? recipe.mealType : undefined);

/** Soft preferences only. Never hides a recipe; returns a score and the reasons behind it. */
export function rankRecipe(recipe: EngineRecipe, settings: BasicSettings, ctx: RankContext = {}): Ranking {
  let score = 0;
  const matches: string[] = [], concerns: string[] = [];
  const people = diners(settings, ctx.memberIds);
  // Likes and dislikes count per person (the household-wide list is one more "person"), so a dish two children like
  // ranks above one only one likes, and a long list can't outweigh everyone else: at most +3 per person.
  const likers = [{ id: HOUSEHOLD, list: settings.dietary.favorites }, ...people.map(m => ({ id: m.id, list: m.favorites }))]
    .map(p => ({ id: p.id, hits: p.list.filter(c => matchesFoodPref(c, recipe)) })).filter(p => p.hits.length);
  for (const p of likers) {
    score += Math.min(3, 1 + p.hits.length);
    matches.push(...p.hits.map(f => `favorite:${f}`), ...(p.id === HOUSEHOLD ? [] : [`likedBy:${p.id}`]));
  }
  const dislikedBy = [settings.dietary.dislikes, ...people.map(m => m.dislikes)].filter(list => list.some(c => matchesFoodPref(c, recipe))).length;
  if (dislikedBy) { score -= 3 * dislikedBy; concerns.push(`disliked:${dislikedBy}`); }
  // Kid-friendly meals: lunch and dinner put "Kid friendly" recipes first (a ranking, never a restriction; 2026-11-21).
  if (settings.household.kidFriendly && (recipe.mealType === "Lunch" || recipe.mealType === "Dinner") && recipe.tags.some(tag => tagKey(tag) === "kidfriendly")) {
    score += KID_FIRST; matches.push("kidFriendly");
  }
  const cuisine = recipeCuisine(recipe.tags);
  if (cuisine && likesCuisine(settings.dietary.preferredCuisines, cuisine)) { score += 2; matches.push(`cuisine:${cuisine}`); }
  if (cuisine && settings.dietary.avoidCuisines.includes(cuisine)) { score -= 3; concerns.push(`avoidCuisine:${cuisine}`); }

  const minutes = total(recipe);
  const { weekdayMax, weekendMax } = settings.cooking;
  // No day given (the Weekly Meals list): weekday preferences, like the weekday time limit.
  const { quick, minimalCleanup, onePot, batch } = settings.cooking[ctx.day === "weekend" ? "weekend" : "weekday"];
  const max = ctx.day === "weekend" ? weekendMax ?? weekdayMax : weekdayMax ?? weekendMax;
  if (minutes != null && max != null && minutes > max) { score -= 2; concerns.push("overTime"); }
  if (quick && minutes != null && minutes <= 30) { score += 1.5; matches.push("quick"); }
  const equipment = recipe.equipment ?? [];
  const vessels = equipment.filter(e => ["toolPot", "toolPan", "toolTray"].includes(e)).length;
  if (minimalCleanup && equipment.length > 0 && equipment.length <= 2) { score += 1; matches.push("minimalCleanup"); }
  if (onePot && vessels === 1 && recipe.deviceRequirements.length <= 1) { score += 1.5; matches.push("onePot"); }
  if (batch && recipe.tags.includes("Batch cooking")) { score += 1.5; matches.push("batch"); }

  const planned = settings.planning.meals;
  // Only once the person has narrowed the meals they plan; the default (all meals) changes nothing.
  if (planned.length && planned.length < mealSlots.length && (mealSlots as readonly string[]).includes(recipe.mealType)) {
    if (planned.includes(recipe.mealType as MealSlot)) score += 1; else { score -= 1; concerns.push("mealNotPlanned"); }
  }
  const meta = ctx.meta?.(recipe.id);
  const liked = !!meta && (meta.isMyPick || (meta.rating ?? 0) >= 4);
  if (settings.planning.repeatFavorites && liked) { score += 2; matches.push("favoriteRecipe"); }
  if (settings.planning.novelty === "familiar" && meta && (meta.isMyPick || meta.rating != null)) score += 1;
  if (settings.planning.novelty === "new" && meta && !meta.isMyPick && meta.rating == null) score += 1;

  const others = (ctx.selected ?? []).filter(r => r.id !== recipe.id);
  const weight = { low: 0, balanced: 0.75, high: 1.5 }[settings.planning.variety];
  const similar = others.filter(r => (r.proteinType && r.proteinType === recipe.proteinType) || (cuisine && recipeCuisine(r.tags) === cuisine)).length;
  if (weight && similar) { score -= weight * similar; concerns.push("similarToSelected"); }
  if (settings.shopping.reuseIngredients && others.length) {
    const mine = keyIngredients(recipe);
    const shared = new Set(others.flatMap(r => [...keyIngredients(r)].filter(x => mine.has(x)))).size;
    if (shared) { score += 0.5 * Math.min(4, shared); matches.push("reusesIngredients"); }
  }
  if (settings.shopping.budgetFriendly && recipe.tags.includes("Budget")) { score += 1.5; matches.push("budget"); }
  return { score: Math.round(score * 100) / 100, matches, concerns };
}

/** Eligible recipes, best match first (stable for ties, so the original order is kept when nothing is set). */
export function personalize<T extends EngineRecipe>(recipes: readonly T[], settings: BasicSettings, ctx: RankContext = {}) {
  const evaluated = recipes.map((recipe, index) => ({ recipe, index, eligibility: checkEligibility(recipe, settings, ctx.memberIds, mealFor(recipe, ctx)) }));
  const eligible = evaluated.filter(e => e.eligibility.eligible).map(e => ({ ...e, ranking: rankRecipe(e.recipe, settings, ctx) }))
    .sort((a, b) => b.ranking.score - a.ranking.score || a.index - b.index);
  return { eligible, excluded: evaluated.filter(e => !e.eligibility.eligible) };
}

/** Best eligible replacement for an incompatible selected recipe: same meal type and that meal's rules, not already selected. */
export function suggestReplacement<T extends EngineRecipe>(target: T, recipes: readonly T[], selectedIds: readonly string[], settings: BasicSettings, ctx: RankContext = {}): T | null {
  const candidates = recipes.filter(r => r.id !== target.id && !selectedIds.includes(r.id) && r.mealType === target.mealType);
  return personalize(candidates, settings, { ...ctx, meals: mealSlots }).eligible[0]?.recipe ?? null;
}

