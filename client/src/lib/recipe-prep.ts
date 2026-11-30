// Prep tasks (2026-11-29): work a recipe needs done before its cooking day, reviewed by hand from the recipe text.
// Only recipes whose own ingredients need it are listed; nothing is guessed for the others. Approving the Week (or
// Save changes) turns each approved dish's prep into a Home task due that many days before cooking.
import { groceryMeasure } from "./grocery-meal-removal";
import { shiftDate, type Batch } from "@shared/cooking-plan";
import type { HomeTask } from "@shared/home-tasks";

type Lang = "en" | "ru" | "he";
export type RecipePrep = { daysBefore: number; name: Record<Lang, string>; ingredients: string[] };

/** Keyed by recipe id. `ingredients` are the recipe's own lines the prep uses (for the grocery reminder). */
export const RECIPE_PREP: Record<string, RecipePrep[]> = {
  // "2 cups cooked rice": cooked the day before, cold rice also fries better.
  "tablewise:catalog:gf-basic:11-8": [{ daysBefore: 1, ingredients: ["2 cups cooked rice"], name: {
    en: "Cook rice for tomorrow’s {dish}", ru: "Сварить рис для завтрашнего блюда «{dish}»", he: "לבשל אורז ל„{dish}” של מחר" } }],
  // "2 cups cooked chickpeas": dried chickpeas need soaking and cooking; canned ones need nothing.
  "tablewise:catalog:gf-basic:4-8": [{ daysBefore: 1, ingredients: ["2 cups cooked chickpeas"], name: {
    en: "Soak and cook chickpeas for tomorrow’s {dish} (skip if canned)", ru: "Замочить и сварить нут для завтрашнего блюда «{dish}» (не нужно, если нут консервированный)",
    he: "להשרות ולבשל חומוס ל„{dish}” של מחר (לא צריך אם משומר)" } }],
};

const planItem = (week: string, batch: Batch, n: number) => `${week}/${batch.id}/${batch.recipeId}/${n}`;
/** The prep a task stands for, from its plan item; null for any other task. */
export function prepOf(task: Pick<HomeTask, "planItem">): RecipePrep | null {
  const [, , recipeId, n] = task.planItem?.split("/") ?? [];
  return (recipeId && RECIPE_PREP[recipeId]?.[Number(n)]) || null;
}

type Write = Omit<HomeTask, "createdAt">;
/** What approving `batches` changes in Home Tasks: new prep tasks, due dates that moved, and open prep tasks of this week
 * whose dish is gone. A task keeps its id, completion and timer, so approving again creates no duplicate and completed
 * prep stays completed. Completed prep of a removed dish is kept as history. */
export function syncPrepTasks(week: string, batches: readonly Batch[], titles: ReadonlyMap<string, string>, lang: string, existing: readonly HomeTask[], newId: () => string) {
  const text = (prep: RecipePrep, dish: string) => (prep.name[lang as Lang] ?? prep.name.en).replace("{dish}", dish);
  const mine = existing.filter(task => task.planItem?.startsWith(`${week}/`));
  const wanted = batches.flatMap(batch => (RECIPE_PREP[batch.recipeId] ?? []).map((prep, n) =>
    ({ item: planItem(week, batch, n), name: text(prep, titles.get(batch.recipeId) ?? ""), dueDate: shiftDate(batch.cookDate, -prep.daysBefore) })));
  const save: Write[] = [];
  for (const want of wanted) {
    const found = mine.find(task => task.planItem === want.item);
    if (!found) save.push({ id: newId(), name: want.name.slice(0, 120), dueDate: want.dueDate, priority: "normal", image: null, completedAt: null,
      origin: "week", timerStartedAt: null, timeSpentSeconds: null, planItem: want.item });
    else if (found.dueDate !== want.dueDate) save.push({ ...found, dueDate: want.dueDate });
  }
  const remove = mine.filter(task => !task.completedAt && !wanted.some(want => want.item === task.planItem)).map(task => task.id);
  return { save, remove };
}

/** Ingredients still unchecked in Groceries (any recorded purchase of the same item counts as checked). */
// ponytail: a partial purchase counts as bought; compare quantities if people ask why a reminder vanished early.
export function stillToBuy(lines: readonly string[], checked: ReadonlySet<string>): string[] {
  const bought = new Set([...checked].filter(key => !key.startsWith("extra:")).map(key => groceryMeasure(key).identity));
  return lines.filter(line => !bought.has(groceryMeasure(line).identity)).map(line => groceryMeasure(line).name);
}
