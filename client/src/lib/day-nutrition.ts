// Daily nutrition goals on the Week (2026-11-29): one adult's estimated calories and protein on a date, from one serving
// of each dish eaten that day (cooked that day or earlier). Display only: the draft does not plan around goals.
import { servingNutrition, type NutritionFields } from "@shared/recipe-nutrition";
import { mealOf, type Batch, type MealSlot } from "@shared/cooking-plan";

export type NutritionGoals = { calories: number | null; protein: number | null };
export type DayNutrition = { calories: number; protein: number; dishes: number; missing: number; partial: boolean };
type Recipe = NutritionFields & { servings?: string | null };

/** null when nothing is eaten that day. Partial when a dish has no data or a planned meal has no dish. */
export function dayNutrition(batches: readonly Batch[], date: string, recipes: ReadonlyMap<string, Recipe>, meals: readonly MealSlot[]): DayNutrition | null {
  const eaten = batches.filter(b => b.serves.some(s => s.date === date));
  if (!eaten.length) return null;
  let calories = 0, protein = 0, missing = 0;
  for (const batch of eaten) {
    const recipe = recipes.get(batch.recipeId);
    const values = recipe ? servingNutrition(recipe)?.values : undefined;
    if (values?.calories === undefined || values.protein === undefined) { missing++; continue; }
    calories += values.calories; protein += values.protein;
  }
  const unplanned = meals.some(m => !eaten.some(b => mealOf(b) === m));
  return { calories: Math.round(calories), protein: Math.round(protein), dishes: eaten.length, missing, partial: missing > 0 || unplanned };
}
