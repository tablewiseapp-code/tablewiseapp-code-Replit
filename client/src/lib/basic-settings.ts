import { useCallback, useEffect, useRef, useState } from "react";
import { allergens, cuisineChoices, cuisines, dietPatterns, foodPrefIds, type Allergen, type Cuisine, type CuisineChoice, type DietPattern } from "@shared/food-rules";
import { recipeNutrients, type RecipeNutrient } from "@shared/recipe-nutrition";
import { selectableDevices, type DeviceId } from "./device-requirements";
import { plannerCookingMethods } from "./planner-filters";
import { mealSlots, type MealSlot } from "./meal-plan";
import { sanitizeStores, type StoreChoice } from "./grocery-stores";
import { timeLimit, type TimeLimit } from "./recipe-time";

// My Basic Settings and Your household. Postgres (household_settings, per owner) is the source of truth; localStorage
// is the synchronous copy every page reads, like the Week (meal-plan.ts). The document is versioned and sanitized.
export const settingsKey = "tablewise_basic_settings";
export const portionSizes = ["small", "regular", "large"] as const;
export type PortionSize = typeof portionSizes[number];
export const leftoverOptions = ["none", "sometimes", "often"] as const;
export const varietyOptions = ["low", "balanced", "high"] as const;
export const noveltyOptions = ["familiar", "balanced", "new"] as const;
export const servingLimits = { min: 1, max: 20 } as const;
export const mealRecipeTypes = ["both", "meatless", "meat"] as const;
export type MealRecipeType = typeof mealRecipeTypes[number];
export const mealTimeLimits = [15, 20, 30, 45, 60] as const;
/** Per meal. max: minutes, "none" = explicitly no limit, null = not set (the weekday/weekend cooking time applies). */
export type MealRule = { type: MealRecipeType; max: typeof mealTimeLimits[number] | "none" | null };
const noRule = (): MealRule => ({ type: "both", max: null });

/** Food likes/dislikes: a structured dish or ingredient id from shared/food-rules, or "custom:<the person's own words>". */
export type IngredientChoice = string;
/** Your household (/household): how the weekly dinner suggestions are made. Days are plan days (0 = Sunday). */
export const cookingStyles = ["quick", "everyday", "chef"] as const;
export type CookingStyle = typeof cookingStyles[number];
export const challengeWhen = ["day", "any", "every"] as const;
export const weeknightTimeOptions = [10, 15, 20, 30, 45, 60] as const;
export type HouseholdSetup = {
  /** new = the four setup questions are not finished; skipped = "Skip for now" (before 2026-11-21); done = finished. */
  status: "new" | "skipped" | "done";
  /** The guided setup's last reached step (1–5, 0 = not started), so Back and refresh resume there. */
  step: number;
  /** The Week asked for cooking days (evenings, fixed days) at least once. Settings saved earlier with status done answered it. */
  scheduled: boolean;
  style: CookingStyle;
  /** Cooking evenings per week; null = "Not sure yet" (three, or the number of fixed days if more). */
  evenings: number | null;
  fixedDays: number[];
  /** The person explicitly chose "None" for dietary restrictions and allergies (required before suggesting). */
  noRestrictions: boolean;
  /** Total time limit for Mon–Fri dinners (minutes), except the chef challenge day. Hard. */
  /** Total-time limit per meal on Mon–Fri (minutes, null = no limit), e.g. 10 for breakfast and 40 for dinner. Hard.
   * The chef challenge evening's dinner is not limited. */
  weeknightMax: Record<MealSlot, number | null>;
  challenge: { when: typeof challengeWhen[number]; day: number | null };
  /** The Week's time per cooking day (2026-11-24): a weekly default and per-weekday overrides (0 = Sunday), for all dishes
   * cooked that day. null = never chosen: Hands-on time · 15 min, unless weeknightMax holds a Mon–Fri limit, which then
   * stays the rule until a day budget is chosen (the two never apply together; budget.ts). */
  timeBudget: { week: TimeLimit; days: Partial<Record<number, TimeLimit>> } | null;
  /** Dinners the last suggestion placed and not yet approved, and dinners swapped out of this draft. */
  suggested: string[]; declined: string[];
  /** planKey() of the settings the Week was last planned with (or kept with); null = not recorded yet. */
  plannedWith: string | null;
};
export const defaultSetup = (): HouseholdSetup => ({ status: "new", step: 0, scheduled: false, style: "quick", evenings: null, fixedDays: [], noRestrictions: false, weeknightMax: { Breakfast: null, Lunch: null, Dinner: null },
  challenge: { when: "day", day: null }, timeBudget: null, suggested: [], declined: [], plannedWith: null });

/** Settings → Recipe View: what every recipe card shows besides name, time and servings. */
export const recipeDetails = ["prepTime", "cookTime", "dietaryTags", "mainTool"] as const;
export type RecipeDetail = typeof recipeDetails[number];
export type RecipeView = { showNutrition: boolean; nutrients: RecipeNutrient[]; details: RecipeDetail[] };
/** The Week's earlier browser-only "Show nutrition" switch; read once for settings saved before Recipe View existed. */
export const legacyNutritionKey = "tablewise:nutrition-details:v1";
export const defaultRecipeView = (): RecipeView => ({ showNutrition: true, nutrients: ["calories", "protein", "fat", "fiber"], details: ["prepTime", "cookTime", "mainTool"] });

export type CookingPrefs = { quick: boolean; minimalCleanup: boolean; onePot: boolean; batch: boolean };
export const cookingPrefKeys = ["quick", "minimalCleanup", "onePot", "batch"] as const;
const noPrefs = (): CookingPrefs => ({ quick: false, minimalCleanup: false, onePot: false, batch: false });
export type Member = {
  id: string; name: string; kind: "adult" | "child";
  diets: DietPattern[]; allergies: Allergen[]; customAllergies: string[];
  dislikes: IngredientChoice[]; favorites: IngredientChoice[]; portion: PortionSize | null;
};
export type BasicSettings = {
  version: 2; rev: number;
  /** kidFriendly: Kid-friendly meals (2026-11-21): lunch and dinner suggestions rank "Kid friendly" recipes first. Off by default. */
  household: { members: Member[]; portion: PortionSize; servingsMode: "auto" | "fixed"; fixedServings: number; kidFriendly: boolean };
  dietary: { diets: DietPattern[]; allergies: Allergen[]; customAllergies: string[]; dislikes: IngredientChoice[]; favorites: IngredientChoice[];
    preferredCuisines: CuisineChoice[]; avoidCuisines: Cuisine[] };
  /** null = never answered (asked before the next suggestion; never taken as every device). [] = explicitly none. */
  kitchen: { devices: DeviceId[] | null };
  /** Weekday and weekend each have their own soft preferences; hardMax is one shared rule. */
  cooking: { weekdayMax: number | null; weekendMax: number | null; hardMax: boolean; weekday: CookingPrefs; weekend: CookingPrefs };
  planning: { meals: MealSlot[]; cookingDays: number; leftovers: typeof leftoverOptions[number]; repeatFavorites: boolean;
    variety: typeof varietyOptions[number]; novelty: typeof noveltyOptions[number]; mealRules: Record<MealSlot, MealRule> };
  /** stores: where the person buys groceries and how (delivery, walk-in); see grocery-stores.ts. */
  /** storesAsked: Groceries offered the store picker once ("Maybe later" or Done). */
  shopping: { budgetFriendly: boolean; reuseIngredients: boolean; pantry: string[]; stores: StoreChoice[]; storesAsked: boolean };
  setup: HouseholdSetup;
  recipeView: RecipeView;
  /** Home Tasks' Music shortcut: the provider link chosen on first use (https only); null = not chosen. */
  musicLink: string | null;
  /** Daily goals for one adult (2026-11-29): the Week shows each day's estimated total against them. Display only. */
  nutritionGoals: { calories: number | null; protein: number | null };
};

export const defaultSettings = (): BasicSettings => ({
  version: 2, rev: 0,
  household: { members: [], portion: "regular", servingsMode: "auto", fixedServings: 4, kidFriendly: false },
  dietary: { diets: [], allergies: [], customAllergies: [], dislikes: [], favorites: [], preferredCuisines: [], avoidCuisines: [] },
  kitchen: { devices: null },
  cooking: { weekdayMax: null, weekendMax: null, hardMax: false, weekday: noPrefs(), weekend: noPrefs() },
  planning: { meals: ["Breakfast", "Lunch", "Dinner"], cookingDays: 7, leftovers: "none", repeatFavorites: false, variety: "balanced", novelty: "balanced",
    mealRules: { Breakfast: noRule(), Lunch: noRule(), Dinner: noRule() } },
  shopping: { budgetFriendly: false, reuseIngredients: false, pantry: [], stores: [], storesAsked: false },
  setup: defaultSetup(), recipeView: defaultRecipeView(), musicLink: null, nutritionGoals: { calories: null, protein: null },
});

/** A saved music link: an https URL of at most 500 characters, else null. */
export function musicLink(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try { return new URL(v.trim()).protocol === "https:" ? new URL(v.trim()).href : null; } catch { return null; }
}

/** A daily goal: a whole number in range, else null (no goal). */
export const goal = (v: unknown, min: number, max: number) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? v as number : null);

// ---- Sanitizing: unknown/invalid values are dropped field by field, never the whole document. ----
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => (list.includes(v as T) ? v as T : fallback);
const subset = <T extends string>(list: readonly T[], v: unknown): T[] => (Array.isArray(v) ? list.filter(x => v.includes(x)) : []);
const bool = (v: unknown, fallback = false) => (typeof v === "boolean" ? v : fallback);
const int = (v: unknown, min: number, max: number, fallback: number) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? v as number : fallback);
const minutes = (v: unknown) => (Number.isInteger(v) && (v as number) >= 5 && (v as number) <= 600 ? v as number : null);
const text = (v: unknown, max = 60) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const terms = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(x => text(x, 40).toLowerCase()).filter(Boolean))].slice(0, 30) : []);
const choices = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").filter(x =>
  (foodPrefIds as string[]).includes(x) || (/^custom:.{1,40}$/.test(x) && !!text(x.slice(7), 40))))].slice(0, 30) : []);

/** Earlier saves kept one shared set ({ quick, … } on `cooking`): it becomes the starting point for both day types. */
const prefs = (raw: unknown, shared: Record<string, unknown>): CookingPrefs => {
  const own = obj(raw), source = raw === undefined ? shared : own;
  return { quick: bool(source.quick), minimalCleanup: bool(source.minimalCleanup), onePot: bool(source.onePot), batch: bool(source.batch) };
};

const days = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b) : []);
const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 150))].slice(0, 60) : []);
function timeBudget(raw: unknown): HouseholdSetup["timeBudget"] {
  const week = timeLimit(obj(raw).week);
  if (!week) return null;
  const days = Object.entries(obj(obj(raw).days)).flatMap(([d, v]) => /^[0-6]$/.test(d) && timeLimit(v) ? [[Number(d), timeLimit(v)!] as const] : []);
  return { week, days: Object.fromEntries(days) };
}
function setup(raw: unknown): HouseholdSetup {
  const r = obj(raw), c = obj(r.challenge);
  return {
    status: r.status === "skipped" || r.status === "done" ? r.status : "new", step: int(r.step, 0, 5, 0),
    scheduled: typeof r.scheduled === "boolean" ? r.scheduled : r.status === "done", style: oneOf(cookingStyles, r.style, "quick"),
    evenings: r.evenings === null || r.evenings === undefined ? null : int(r.evenings, 1, 7, 3), fixedDays: days(r.fixedDays),
    noRestrictions: bool(r.noRestrictions),
    // An earlier single limit applied to the suggested dinners, so it becomes the dinner limit.
    weeknightMax: Object.fromEntries(mealSlots.map(meal => {
      const raw = typeof r.weeknightMax === "number" ? (meal === "Dinner" ? r.weeknightMax : null) : obj(r.weeknightMax)[meal];
      return [meal, (weeknightTimeOptions as readonly unknown[]).includes(raw) ? raw as number : null];
    })) as Record<MealSlot, number | null>,
    challenge: { when: oneOf(challengeWhen, c.when, "day"), day: Number.isInteger(c.day) && (c.day as number) >= 0 && (c.day as number) <= 6 ? c.day as number : null },
    timeBudget: timeBudget(r.timeBudget),
    suggested: ids(r.suggested), declined: ids(r.declined),
    plannedWith: typeof r.plannedWith === "string" && /^[0-9a-z]{1,16}$/.test(r.plannedWith) ? r.plannedWith : null,
  };
}

function recipeView(raw: unknown): RecipeView {
  if (raw === undefined) {
    let legacy: string | null | undefined = null;
    try { legacy = globalThis.localStorage?.getItem(legacyNutritionKey); } catch { /* no browser storage */ }
    return { ...defaultRecipeView(), showNutrition: legacy !== "false" };
  }
  const r = obj(raw);
  // Nutrient choices are kept while nutrition is off; an empty choice is a choice.
  return { showNutrition: bool(r.showNutrition), nutrients: Array.isArray(r.nutrients) ? subset(recipeNutrients, r.nutrients) : defaultRecipeView().nutrients,
    details: subset(recipeDetails, r.details) };
}

function mealRule(raw: unknown): MealRule {
  const r = obj(raw);
  return { type: oneOf(mealRecipeTypes, r.type, "both"),
    max: r.max === "none" ? "none" : (mealTimeLimits as readonly unknown[]).includes(r.max) ? r.max as MealRule["max"] : null };
}

function member(raw: unknown, index: number): Member | null {
  const m = obj(raw);
  const id = typeof m.id === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(m.id) ? m.id : null;
  if (!id) return null;
  return {
    id, name: text(m.name, 40) || `#${index + 1}`, kind: m.kind === "child" ? "child" : "adult",
    diets: subset(dietPatterns, m.diets), allergies: subset(allergens, m.allergies), customAllergies: terms(m.customAllergies),
    dislikes: choices(m.dislikes), favorites: choices(m.favorites), portion: m.portion == null ? null : oneOf(portionSizes, m.portion, "regular"),
  };
}

export function sanitizeSettings(raw: unknown): BasicSettings {
  const d = defaultSettings();
  const r = obj(raw);
  // v1 (the first My Basic Settings): { devices: [...] } — an explicit choice, kept even when empty.
  if (r.version === undefined && Array.isArray(r.devices)) {
    return { ...d, kitchen: { devices: subset(selectableDevices, r.devices) }, recipeView: recipeView(undefined) };
  }
  if (r.version !== 2) return { ...d, recipeView: recipeView(undefined) };
  const h = obj(r.household), di = obj(r.dietary), k = obj(r.kitchen), c = obj(r.cooking), p = obj(r.planning), s = obj(r.shopping);
  const members = (Array.isArray(h.members) ? h.members : []).map(member).filter((m): m is Member => !!m);
  return {
    version: 2, rev: int(r.rev, 0, Number.MAX_SAFE_INTEGER, 0),
    household: { members: members.filter((m, i) => members.findIndex(x => x.id === m.id) === i).slice(0, 12),
      portion: oneOf(portionSizes, h.portion, "regular"), servingsMode: h.servingsMode === "fixed" ? "fixed" : "auto",
      fixedServings: int(h.fixedServings, servingLimits.min, servingLimits.max, 4), kidFriendly: bool(h.kidFriendly) },
    dietary: { diets: subset(dietPatterns, di.diets), allergies: subset(allergens, di.allergies), customAllergies: terms(di.customAllergies),
      dislikes: choices(di.dislikes), favorites: choices(di.favorites),
      preferredCuisines: subset(cuisineChoices, di.preferredCuisines), avoidCuisines: subset(cuisines, di.avoidCuisines) },
    kitchen: { devices: k.devices === null || k.devices === undefined ? null : subset(selectableDevices, k.devices) },
    cooking: { weekdayMax: minutes(c.weekdayMax), weekendMax: minutes(c.weekendMax), hardMax: bool(c.hardMax),
      weekday: prefs(c.weekday, c), weekend: prefs(c.weekend, c) },
    planning: { meals: subset(mealSlots, p.meals), cookingDays: int(p.cookingDays, 1, 7, 7), leftovers: oneOf(leftoverOptions, p.leftovers, "none"),
      repeatFavorites: bool(p.repeatFavorites), variety: oneOf(varietyOptions, p.variety, "balanced"), novelty: oneOf(noveltyOptions, p.novelty, "balanced"),
      mealRules: Object.fromEntries(mealSlots.map(m => [m, mealRule(obj(p.mealRules)[m])])) as Record<MealSlot, MealRule> },
    shopping: { budgetFriendly: bool(s.budgetFriendly), reuseIngredients: bool(s.reuseIngredients), pantry: terms(s.pantry), stores: sanitizeStores(s.stores), storesAsked: bool(s.storesAsked) },
    setup: setup(r.setup), recipeView: recipeView(r.recipeView), musicLink: musicLink(r.musicLink),
    nutritionGoals: { calories: goal(obj(r.nutritionGoals).calories, 500, 8000), protein: goal(obj(r.nutritionGoals).protein, 10, 500) },
  };
}

type Store = Pick<Storage, "getItem" | "setItem">;
const browser = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export function loadSettings(store: Store | null = browser()): BasicSettings {
  try { return sanitizeSettings(JSON.parse(store?.getItem(settingsKey) ?? "null")); } catch { return defaultSettings(); }
}

/** Applies `change` to the LATEST stored settings (another tab may have saved since we read), then writes.
 * Throws when the browser refuses the write; nothing is changed in that case. */
export function updateSettings(change: (current: BasicSettings) => BasicSettings, store: Store | null = browser()): BasicSettings {
  if (!store) throw new Error("Storage unavailable");
  const current = loadSettings(store);
  const next = sanitizeSettings({ ...change(current), version: 2, rev: current.rev + 1 });
  store.setItem(settingsKey, JSON.stringify(next));
  if (store === browser()) { pushSettings(); changed(); }
  return next;
}

/** Same-tab change signal ("storage" only fires in other tabs). */
export const settingsChangedEvent = "tablewise:settings-changed";
const changed = () => { try { window.dispatchEvent(new Event(settingsChangedEvent)); } catch { /* not a browser */ } };

// ---- Server copy (same pattern as the Week in meal-plan.ts) ----
let lastQueued = "", queue = Promise.resolve();
/** Sends the browser copy to the server when it changed. Requests go one at a time, in order; a failure retries on the next
 * change (or the next call). Resolves true once the server has this copy, false when saving it failed. */
export function pushSettings(): Promise<boolean> {
  const body = JSON.stringify(loadSettings());
  if (typeof fetch !== "function") return Promise.resolve(false);
  if (body !== lastQueued) {
    lastQueued = body;
    queue = queue.then(() => fetch("/api/household-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: true }))
      .then(r => { if (!r.ok) throw new Error(); })
      .catch(() => { if (lastQueued === body) lastQueued = ""; });
  }
  return queue.then(() => lastQueued === body);
}
/** Run once before pages read settings. The server copy wins; browser settings with no server copy are uploaded once. */
export async function syncSettings() {
  const response = await fetch("/api/household-settings");
  if (!response.ok) return;
  const server: unknown = await response.json();
  const store = browser();
  if (server === null) { if (loadSettings().rev > 0) pushSettings(); return; }
  const remote = sanitizeSettings(server);
  // A newer browser copy: changes made just before a reload that had not reached the server yet. Send them, keep them.
  if (loadSettings().rev > remote.rev) { pushSettings(); return; }
  store?.setItem(settingsKey, JSON.stringify(remote));
  lastQueued = JSON.stringify(loadSettings());
  changed();
}

export type SaveStatus = "idle" | "saving" | "saved" | "error";
/** Autosaving settings hook. On failure the attempted value stays on screen with status "error"; retry() re-applies it. */
export function useBasicSettings() {
  const [settings, setSettings] = useState(loadSettings);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const pending = useRef<((s: BasicSettings) => BasicSettings) | null>(null);
  const failed = useRef<((s: BasicSettings) => BasicSettings) | null>(null);
  const write = useCallback((change: (s: BasicSettings) => BasicSettings) => {
    pending.current = change;
    setStatus("saving");
    setTimeout(() => {
      try {
        const saved = updateSettings(change);
        if (pending.current === change) { pending.current = null; failed.current = null; setSettings(saved); setStatus("saved"); }
      } catch { if (pending.current === change) { failed.current = change; setStatus("error"); } }
    }, 0);
  }, []);
  const save = useCallback((change: (s: BasicSettings) => BasicSettings) => {
    setSettings(s => change(s)); // immediate feedback
    const earlier = failed.current; // an unsaved earlier change is still on screen: save it together with this one
    write(earlier ? s => change(earlier(s)) : change);
  }, [write]);
  const retry = useCallback(() => { if (failed.current) write(failed.current); }, [write]);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === settingsKey && !pending.current && !failed.current) setSettings(loadSettings()); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return { settings, save, status, retry };
}

/** Read-only and live: picks up saves from another tab, and re-reads when this tab becomes visible again. */
export function useSavedSettings() {
  const [settings, setSettings] = useState(loadSettings);
  useEffect(() => {
    const refresh = () => setSettings(previous => {
      const next = loadSettings();
      return JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
    });
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("storage", refresh);
    window.addEventListener(settingsChangedEvent, refresh); // this tab's own saves (a Week day's time limit)
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("storage", refresh); window.removeEventListener(settingsChangedEvent, refresh); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return settings;
}

// ---- Derived values used across pages ----
/** Never answered (null) is no device, not every device: suggestions ask for My kitchen first (missingAnswers). */
export const availableDevices = (s: BasicSettings): DeviceId[] => s.kitchen.devices ?? [];
/** Cooking-method filter choices: the person's devices plus No-cook. */
export const methodChoices = (devices: readonly string[]) =>
  plannerCookingMethods.filter(method => method === "No-cook" || devices.includes(method));
const portionFactor: Record<PortionSize, number> = { small: 0.75, regular: 1, large: 1.5 };
/** Servings to cook for: fixed, or each household member's portion (a member's own size wins). null = no household set up. */
export function householdServings(s: BasicSettings): number | null {
  if (s.household.servingsMode === "fixed") return s.household.fixedServings;
  if (!s.household.members.length) return null;
  const total = s.household.members.reduce((sum, m) => sum + portionFactor[m.portion ?? s.household.portion], 0);
  return Math.min(servingLimits.max, Math.max(1, Math.ceil(total)));
}
/** Who eats one serving date of a dish: adults and kids from the household members; a fixed number (Your household)
 * counts as adults. null = no household set up (a new dish then makes the recipe's own yield). */
export function householdCounts(s: BasicSettings): { adults: number; kids: number } | null {
  // A fixed number (Your household, or Basic Settings → Fixed) wins over members, as in householdServings.
  if (s.household.servingsMode === "fixed") return { adults: s.household.fixedServings, kids: 0 };
  const members = s.household.members;
  if (members.length) return { adults: members.filter(m => m.kind === "adult").length, kids: members.filter(m => m.kind === "child").length };
  return null;
}
/** The guided setup's questions (/household). Style has a default (Everyday cooking), so it is never missing. */
export const setupSteps = ["style", "people", "restrictions", "kitchen"] as const;
export type SetupStep = typeof setupSteps[number];
/** Every requirement the household holds: its own diets, allergies and exclusions, or a member's. */
export const hasRequirements = (s: BasicSettings) => s.dietary.diets.length > 0 || s.dietary.allergies.length > 0 || s.dietary.customAllergies.length > 0
  || s.household.members.some(m => m.diets.length || m.allergies.length || m.customAllergies.length);
/** Required answers a personalized suggestion needs and this household has not given. Asked before Cook now, the Week and
 * + Add, then the action resumes. Legacy settings keep what they have: only what is really missing is asked. */
export function missingAnswers(s: BasicSettings): SetupStep[] {
  return [
    ...(householdCounts(s) ? [] : ["people" as const]),
    ...(s.setup.noRestrictions || hasRequirements(s) ? [] : ["restrictions" as const]),
    ...(s.kitchen.devices === null ? ["kitchen" as const] : []),
  ];
}
export const newMemberId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`).replace(/[^A-Za-z0-9_-]/g, "");
export const emptyMember = (kind: Member["kind"], name: string): Member =>
  ({ id: newMemberId(), name, kind, diets: [], allergies: [], customAllergies: [], dislikes: [], favorites: [], portion: null });

/** A short key of every setting that changes which dishes are planned (not name, stores, Recipe View or the draft
 * bookkeeping). The Week asks to update when it differs from setup.plannedWith. */
/** `filters`: the Week → Plan filters when they differ from the defaults (planFilters() in week-filters.ts); they live in browser storage. */
export function planKey(s: BasicSettings, filters: unknown = null): string {
  // An unchosen time budget is left out, so the key of settings saved before it existed is unchanged.
  const { status: _status, step: _step, scheduled: _scheduled, suggested: _suggested, declined: _declined, plannedWith: _plannedWith, timeBudget, ...rest } = s.setup;
  // A day's own override is a tweak to this week's day, not a reason to ask "Your preferences have been changed".
  const setup = timeBudget ? { ...rest, timeBudget: timeBudget.week } : rest;
  const { stores: _stores, storesAsked: _storesAsked, ...shopping } = s.shopping;
  const text = JSON.stringify([{ ...s.household, members: s.household.members.map(({ name: _name, ...m }) => m) }, s.dietary, s.kitchen, s.cooking, s.planning, shopping, setup, ...(filters ? [filters] : [])]);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
