import { Clock3, Users } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { minutesFor, recipeStageMinutes, type RecipeTimeData, type RecipeTimeMode, type TimeMode } from "@/lib/recipe-time";
import { timesText } from "@/lib/time-copy";
import { nutrientUnit, nutritionAmounts, nutritionBasis, recipeNutrients, servingNutrition, servingRange, usableNutrition, type NutritionFields, type RecipeNutrient } from "@shared/recipe-nutrition";
import { recipeDetails, type RecipeView } from "@/lib/basic-settings";
import { settingsText } from "@/lib/settings-copy";
import { useMvpCopy } from "@/lib/mvp-copy";
import { mainCookingTool } from "@/lib/recipe-tools";
import { useRecipeDisplay } from "./recipe-display";

// Only these tags are meaningful to people choosing a recipe. Everything else (ai-generated, meal:dinner,
// provenance and development markers, cuisines, meal types) stays internal.
const DIETARY: Record<string, string> = {
  vegetarian: "meals.vegetarian", vegan: "card.vegan", glutenfree: "meals.glutenFree",
  dairyfree: "card.dairyFree", kidfriendly: "meals.kidFriendly",
};
const dietKey = (tag: string) => DIETARY[tag.toLowerCase().replace(/[\s_-]+/g, "")];

/** Translation keys for a recipe's dietary labels, deduplicated, in stored order. */
export function dietaryLabelKeys(tags?: readonly string[] | null): string[] {
  return Array.from(new Set((tags ?? []).map(dietKey).filter((key): key is string => Boolean(key))));
}

export function DietaryTags({ tags, testId }: { tags?: readonly string[] | null; testId?: string }) {
  const { t } = useI18n();
  const keys = dietaryLabelKeys(tags);
  if (!keys.length) return null;
  return <ul className="flex flex-wrap gap-1.5" aria-label={t("card.dietary")} data-testid={testId}>
    {keys.map(key => <li key={key} className="tag">{t(key)}</li>)}
  </ul>;
}

/** "4 servings" for plain counts and ranges; a yield such as "12 muffins" is shown as written. */
export function useServingsText() {
  const { t } = useI18n();
  return (servings?: string | null) => {
    const value = servings?.trim();
    if (!value) return null;
    return servingRange(value) ? t("card.servings", { count: value.replace(/\s*(servings?|portions?|people|persons?)$/i, "") }) : value;
  };
}

/** Time and servings on one line; missing values are omitted, never "not specified". */
export function RecipeMeta({ recipe, mode = "total", times, className = "", testId }: {
  recipe: RecipeTimeData & { id: string; servings?: string | null };
  /** `times`: the time picker's two headline times, that measure first ("5 min hands-on · Ready in 1 hr 5 min"), in place of `mode`. */
  mode?: RecipeTimeMode; times?: TimeMode; className?: string; testId?: string;
}) {
  const { t, lang } = useI18n();
  const servingsText = useServingsText()(recipe.servings);
  const minutes = recipeStageMinutes(recipe, mode);
  if (times) {
    const both = timesText(lang, { handsOn: minutesFor(recipe, "handsOn"), ready: minutesFor(recipe, "ready") }, times);
    return <p className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground ${className}`} data-testid={testId}>
      {both && <span className="inline-flex items-center gap-1.5" data-testid={testId ? `${testId}-time` : "recipe-times"}><Clock3 className="h-4 w-4 shrink-0" aria-hidden="true" />{both}</span>}
      {servingsText && <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4" aria-hidden="true" />{servingsText}</span>}
    </p>;
  }
  if (minutes === null && !servingsText) return null;
  return <p className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground ${className}`} data-testid={testId}>
    {minutes !== null && <span className="inline-flex items-center gap-1.5" data-testid={testId ? `${testId}-time` : undefined}>
      <Clock3 className="h-4 w-4" aria-hidden="true" />{t(mode === "preparation" ? "card.prepMinutes" : "card.totalMinutes", { count: minutes })}
    </span>}
    {servingsText && <span className="inline-flex items-center gap-1.5" data-testid={testId ? `${testId}-servings` : undefined}>
      <Users className="h-4 w-4" aria-hidden="true" />{servingsText}
    </span>}
  </p>;
}

/**
 * Compact nutrition: calories, protein, carbs, fat with an explicit basis and estimate label.
 * Missing data reads "Nutrition unavailable"; zero is never substituted and nothing is generated here.
 */
export function NutritionRow({ recipe, testId }: {
  recipe: NutritionFields & { id: string; servings?: string | null }; testId?: string;
}) {
  const { t, lang } = useI18n();
  const id = testId ?? `nutrition-row-${recipe.id}`;
  const nutrition = usableNutrition(recipe.nutrition);
  if (!nutrition) return <p className="text-sm text-muted-foreground" data-testid={id} data-state="unavailable">{t("nutrition.unavailableShort")}</p>;
  const basis = nutritionBasis(recipe.servings);
  const amounts = Object.fromEntries(nutritionAmounts(nutrition, recipe.servings).map(a => [a.key, a]));
  const show = (key: "caloriesKcal" | "proteinG" | "carbsG" | "fatG") => {
    const { min, max } = amounts[key];
    const digits = key === "caloriesKcal" ? 0 : 1;
    const fmt = (n: number) => n.toLocaleString(lang, { maximumFractionDigits: digits });
    const value = fmt(min) === fmt(max) ? fmt(min) : `${fmt(min)}–${fmt(max)}`;
    return t(`card.${key}`, { value });
  };
  const basisText = !basis ? t("nutrition.perRecipe") : basis.unit === "portion" ? t("nutrition.perServing") : t(`nutrition.per.${basis.unit}`);
  return <div className="text-sm" data-testid={id} data-state="available">
    <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-foreground">
      {(["caloriesKcal", "proteinG", "carbsG", "fatG"] as const).map(key =>
        <span key={key} className="tabular-nums" data-testid={`${id}-${key}`}>{show(key)}</span>)}
    </p>
    <p className="text-muted-foreground" data-testid={`${id}-basis`}>{basisText} · {t("nutrition.estimateLabel")}</p>
  </div>;
}

export type RecipeViewData = NutritionFields & RecipeTimeData & {
  id: string; servings?: string | null; tags?: readonly string[] | null; steps?: string[] | null; equipment?: readonly string[] | null;
  /** Stored per-serving values (only the Settings preview has them today); they win over whole-recipe totals. */
  perServing?: Partial<Record<RecipeNutrient, number>> | null;
};

/** Settings → Recipe View nutrition as on the recipe card: "Est. per serving", then name above value. Nothing when none is shown. */
/** How many nutrients Recipe View shows for this recipe (0 when nutrition is off or unknown). */
export function recipeViewNutrients(recipe: RecipeViewData, { showNutrition, nutrients }: RecipeView): number {
  const serving = showNutrition ? servingNutrition(recipe) : null;
  return serving ? recipeNutrients.filter(n => nutrients.includes(n) && serving.values[n] !== undefined).length : 0;
}

/**
 * `small`: no visible heading (kept for screen readers) and values smaller than a dish name, for a collapsed Home meal.
 * `limit`: only the first N nutrients, on one line ("Calories 530 kcal  Protein 25 g").
 */
export function NutritionGrid({ recipe, view, testId, small = false, limit }: { recipe: RecipeViewData; view?: RecipeView; testId: string; small?: boolean; limit?: number }) {
  const { recipeView } = useRecipeDisplay();
  const { lang } = useI18n();
  const { showNutrition, nutrients } = view ?? recipeView;
  const s = (key: string) => settingsText(lang, key);
  const serving = showNutrition ? servingNutrition(recipe) : null;
  const shown = serving ? recipeNutrients.filter(n => nutrients.includes(n) && serving.values[n] !== undefined) : [];
  const amount = (n: RecipeNutrient, value: number) =>
    `${value.toLocaleString(lang, { maximumFractionDigits: nutrientUnit(n) === "g" && value < 10 ? 1 : 0 })} ${s(`unit_${nutrientUnit(n)}`)}`;
  if (!serving || !shown.length) return null;
  if (limit) return <dl className="flex shrink-0 gap-3 whitespace-nowrap" aria-label={s(serving.estimated ? "estPerServing" : "perServing")} data-testid={`${testId}-nutrition`}>
    {shown.slice(0, limit).map(n => <div key={n} className="flex gap-1" data-testid={`${testId}-${n}`}>
      <dt>{s(`nutrient_${n}`)}</dt>
      <dd className="font-semibold tabular-nums text-foreground">{amount(n, serving.values[n]!)}</dd>
    </div>)}
  </dl>;
  const heading = s(serving.estimated ? "estPerServing" : "perServing");
  return <section aria-label={heading} data-testid={`${testId}-nutrition`}>
    {!small && <h4 className="mb-2 text-xs font-medium">{heading}</h4>}
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(48px,1fr))] gap-2">
      {shown.map(n => <div key={n} data-testid={`${testId}-${n}`}>
        <dt>{s(`nutrient_${n}`)}</dt>
        <dd className={`mt-0.5 font-semibold tabular-nums text-foreground ${small ? "text-xs" : "text-[0.93rem]"}`}>{amount(n, serving.values[n]!)}</dd>
      </div>)}
    </dl>
  </section>;
}

/**
 * Settings → Recipe View on any recipe card: the selected nutrition on one line (wraps on a phone), then the selected
 * extra details. A row with nothing to show is left out; so is the whole block. `view` overrides the saved preference (preview).
 */
export function RecipeViewRows({ recipe, view, testId, className = "" }: { recipe: RecipeViewData; view?: RecipeView; testId?: string; className?: string }) {
  const { recipeView } = useRecipeDisplay();
  const { t, lang } = useI18n();
  const { t: tool } = useMvpCopy();
  const { showNutrition, nutrients, details } = view ?? recipeView;
  const s = (key: string, values?: Record<string, string | number>) => settingsText(lang, key, values);
  const id = testId ?? `recipe-view-${recipe.id}`;
  const serving = showNutrition ? servingNutrition(recipe) : null;
  const shown = serving ? recipeNutrients.filter(n => nutrients.includes(n) && serving.values[n] !== undefined) : [];
  const facts = recipeDetails.filter(d => details.includes(d)).flatMap((detail): { detail: string; text: string }[] => {
    if (detail === "prepTime" || detail === "cookTime") {
      const minutes = recipeStageMinutes(recipe, detail === "prepTime" ? "preparation" : "cooking");
      return minutes === null ? [] : [{ detail, text: s(detail === "prepTime" ? "prepValue" : "cookValue", { n: minutes }) }];
    }
    if (detail === "dietaryTags") {
      const tags = dietaryLabelKeys(recipe.tags).map(key => t(key)).join(", ");
      return tags ? [{ detail, text: tags }] : [];
    }
    const main = mainCookingTool(recipe);
    return main ? [{ detail, text: tool(main) }] : [];
  });
  if (!shown.length && !facts.length) return null;
  return <div className={`mt-3.5 space-y-2 border-t border-border pt-3 text-xs text-muted-foreground ${className}`} data-testid={id}>
    {shown.length > 0 && <NutritionGrid recipe={recipe} view={view} testId={id} />}
    {facts.length > 0 && <p className="flex flex-wrap gap-x-1" data-testid={`${id}-details`}>
      {facts.map(({ detail, text }, i) => <span key={detail} data-testid={`${id}-${detail}`}>{i > 0 && <span aria-hidden="true">· </span>}{text}</span>)}
    </p>}
  </div>;
}
