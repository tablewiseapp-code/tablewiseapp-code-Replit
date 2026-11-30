export type RecipeTimeMode = "preparation" | "total";
export type RecipeTimeData = {
  prepTime?: number | null;
  cookTime?: number | null;
};

export const recipeTimePreferenceKey = "tablewise:time-display:v1";

function validMinutes(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) &&
    value >= 0 && value <= 10080 ? value : null;
}

export function recipeStageMinutes(recipe: RecipeTimeData, mode: RecipeTimeMode | "cooking"): number | null {
  const preparation = validMinutes(recipe.prepTime);
  const cooking = validMinutes(recipe.cookTime);
  if (mode === "total") return preparation === null || cooking === null ? null : preparation + cooking;
  return mode === "preparation" ? preparation : cooking;
}

// Cooking time picker (Cook now, the Week's day budget, Home's meal generator; 2026-11-24). One rule everywhere:
// Hands-on time = recorded prep minutes; Ready in = prep + cook minutes. A missing part makes that measure unknown, and an
// unknown measure never passes a finite limit (Any time passes everything).
export const timeModes = ["handsOn", "ready"] as const;
export type TimeMode = typeof timeModes[number];
/** max null = Any time. */
export type TimeLimit = { mode: TimeMode; max: number | null };
export const timeLimits = [15, 30, 45] as const;
export const defaultTimeLimit: TimeLimit = { mode: "handsOn", max: 15 };

export const minutesFor = (recipe: RecipeTimeData, mode: TimeMode) => recipeStageMinutes(recipe, mode === "handsOn" ? "preparation" : "total");
/** Several dishes cooked in one session: hands-on minutes add up; Ready in is the sequential sum (a conservative estimate:
 * no overlap is assumed). Unknown when any dish is unknown. */
export function sessionMinutes(recipes: readonly RecipeTimeData[], mode: TimeMode): number | null {
  let sum = 0;
  for (const r of recipes) { const m = minutesFor(r, mode); if (m === null) return null; sum += m; }
  return sum;
}
/** Inclusive: exactly 15 minutes fits 15. */
export const fitsTime = (recipes: RecipeTimeData | readonly RecipeTimeData[], limit: TimeLimit | null) => {
  if (!limit || limit.max === null) return true;
  const m = sessionMinutes(Array.isArray(recipes) ? recipes : [recipes as RecipeTimeData], limit.mode);
  return m !== null && m <= limit.max;
};
export const sameLimit = (a: TimeLimit | null | undefined, b: TimeLimit | null | undefined) => a?.mode === b?.mode && a?.max === b?.max;
export const timeLimit = (raw: unknown): TimeLimit | null => {
  const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
  if (!r || !(timeModes as readonly unknown[]).includes(r.mode)) return null;
  return { mode: r.mode as TimeMode, max: typeof r.max === "number" && Number.isInteger(r.max) && r.max > 0 && r.max <= 1440 ? r.max : null };
};

/** A duration in words, with the language's plural rules: "1 hr 5 min", "1 ч 5 мин" / "25 минут", "שעה ו־5 דקות". */
export function durationText(lang: string, minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (lang === "ru") {
    if (h) return m ? `${h} ч ${m} мин` : `${h} ч`;
    const form = new Intl.PluralRules("ru").select(m);
    return `${m} ${form === "one" ? "минута" : form === "few" ? "минуты" : "минут"}`;
  }
  if (lang === "he") {
    const hours = h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`;
    const mins = m === 1 ? "דקה" : `${m} דקות`;
    return h ? (m ? `${hours} ו־${mins}` : hours) : mins;
  }
  return h ? (m ? `${h} hr ${m} min` : `${h} hr`) : `${m} min`;
}
