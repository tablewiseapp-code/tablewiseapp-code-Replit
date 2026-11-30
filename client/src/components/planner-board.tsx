// The Week's cooking days (docs/cooking-plan.md): one group per date, Monday to Sunday. A dish appears once, on the day it
// is cooked; its card shows how much to make and the dates it serves. Every action is a visible, labelled button.
import { dayNutrition, type NutritionGoals } from "@/lib/day-nutrition";
import { useRef, useState } from "react";
import { Link } from "wouter";
import { ArrowLeftRight, ChevronDown, Minus, MoveDown, MoveUp, PenLine, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import { addBatch, addNamedBatch, cookedOn, moveConflicts, moveCookingDay, moveToMeal, removeBatch, restoreBatch, servingDateChoices, setServes, swapBatch, type Batch, type PlanState, type Serve } from "@/lib/meal-plan";
import { batchTotal, batchYield, dateRuns, halfServings, isNamed, mealOf, mealSlots, serveAmount, shiftDate, weekdayOf, type HouseholdCounts, type MealSlot } from "@shared/cooking-plan";
import { baseServings } from "@/lib/ingredient-scale";
import { recipeNameMatches } from "@/lib/planner-filters";
import { usePlannerCopy } from "@/lib/planner-copy";
import { useI18n } from "@/lib/i18n";
import type { PlannerRecipe } from "@/lib/planner-recipes";
import { RecipeMeta } from "@/components/recipe-summary";
import { useRecipeDisplay } from "@/components/recipe-display";
import { recipeStageMinutes } from "@/lib/recipe-time";
import { RecipeCard } from "@/components/recipe-card";
import { TimePicker } from "@/components/time-picker";
import { timeText } from "@/lib/time-copy";
import type { TimeLimit } from "@/lib/recipe-time";

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const pill = `inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-medium ${focus}`;
const primary = `${pill} bg-primary text-white hover:bg-primary-hover disabled:opacity-50`;
const secondary = `${pill} border border-border bg-white text-foreground hover:bg-accent`;
const text = `inline-flex min-h-11 items-center rounded-full px-2 text-sm font-medium text-primary hover:bg-accent ${focus}`;
const choice = (active: boolean) =>
  `min-h-11 rounded-lg border px-2 text-sm ${focus} ${active ? "border-primary bg-primary text-white" : "border-border bg-white text-foreground"}`;

type Modal =
  | { kind: "add"; date: string; meal: MealSlot }
  | { kind: "swap"; batch: Batch }
  | { kind: "servings"; batch: Batch }
  | { kind: "move"; date: string }
  | { kind: "time"; date: string };

/** The Week's time budget for one cooking day (weekly-meals.tsx computes it; planner-board only shows it). */
export type DayTime = {
  /** The day's limit, null while Mon–Fri meal limits are the rule; `label` names it ("Hands-on time · 15 min"). */
  limit: TimeLimit | null; label: string; overridden: boolean; weekly: string | null;
  /** The two headline times of the day's dishes together, when known. */
  planned: string; problem: string | null;
};

type Props = {
  plan: PlanState;
  week: string;
  /** Today's date when the shown week is the current one. */
  today: string | null;
  lang: string;
  recipes: Map<string, PlannerRecipe>;
  /** Applies an edit and saves it. Returns false when nothing was saved (the page shows the error). */
  commit: (edit: (plan: PlanState) => PlanState) => boolean;
  recipeHref: (batch: Batch) => string;
  /** Eligible recipes for a date, best first, `meal`'s own first (+ Add breakfast, Swap dish); with the date's other
   * dishes (all but `replacing`) within the day's time limit. */
  options: (date: string, meal?: MealSlot, replacing?: string) => PlannerRecipe[];
  /** A cooking day's time budget line; `setDayTime` saves that weekday's override (null = the weekly default). */
  dayTime?: (date: string, dishes: Batch[]) => DayTime | null;
  /** Daily nutrition goals (Basic Settings); a day with dishes eaten shows its estimated total against them. */
  goals?: NutritionGoals;
  setDayTime?: (date: string, limit: TimeLimit | null) => void;
  /** Why the dishes of `from` cannot move to `to` (the destination day's time limit), else null. */
  moveProblem?: (from: string, to: string) => string | null;
  onPicked?: (recipeId: string) => void;
  /** A dish that no longer meets the household's requirements (after Personalize my recipes): why, else null. */
  warning?: (batch: Batch) => string | null;
  household: HouseholdCounts | null;
  /** Weekdays (0 = Sunday) the household cooks on (cookingEvenings) and the meals it plans (Basic Settings → Meals to plan). */
  cookingDays: number[];
  meals: MealSlot[];
};

export function useDateText(lang: string) {
  const day = new Intl.DateTimeFormat(lang, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const long = new Intl.DateTimeFormat(lang, { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
  const weekday = new Intl.DateTimeFormat(lang, { weekday: "short", timeZone: "UTC" });
  const list = new Intl.ListFormat(lang, { style: "short", type: "conjunction" });
  const at = (date: string) => new Date(`${date}T12:00:00Z`);
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  return { short: (date: string) => day.format(at(date)), weekday: (date: string) => weekday.format(at(date)), long: (date: string) => long.format(at(date)),
    list: (dates: string[]) => list.format(dates.map(d => day.format(at(d)))), number: (n: number) => number.format(n),
    /** "Mon–Wed & Fri": the days a dish covers, null when that is only its cooking day. Weekdays alone while every date is
     * within a week of cooking; full dates otherwise, so next week's Monday is not read as this one. */
    covered: (cookDate: string, served: string[]) => {
      if (served.length === 1 && served[0] === cookDate) return null;
      const name = served.every(d => d < shiftDate(cookDate, 7)) ? (d: string) => weekday.format(at(d)) : (d: string) => day.format(at(d));
      return list.format(dateRuns(served).map(run => run.length === 1 ? name(run[0]) : `${name(run[0])}–${name(run.at(-1)!)}`));
    } };
}
const yieldOf = (batch: Batch, recipe: PlannerRecipe | undefined) => batchYield(batch, baseServings(recipe?.servings));
/** A dish's name: its recipe's title, or the name it was added with. */
const dishTitle = (batch: Batch, recipes: Map<string, PlannerRecipe>) => recipes.get(batch.recipeId)?.title ?? batch.name ?? "";
const shown = (batch: Batch, recipes: Map<string, PlannerRecipe>) => recipes.has(batch.recipeId) || isNamed(batch);

/** `stacked`: a day with three or more dishes shows them as cards with the photo on top (product owner, 2026-11-21). */
function DishCard({ batch, props, onOpen, stacked }: { batch: Batch; props: Props; onOpen: (modal: Modal) => void; stacked: boolean }) {
  const t = usePlannerCopy();
  const toastApi = useToast();
  const { recipeView } = useRecipeDisplay();
  const { plan, recipes, lang, commit } = props;
  const dates = useDateText(lang);
  // Recipes "Try another" already showed on this dish, so repeated taps move on instead of going back and forth.
  const tried = useRef(new Set<string>());
  const removeDish = useRemoveDish(props);
  const recipe = recipes.get(batch.recipeId);
  // Hooks run before the early return below.
  const { target, move: moveMeal } = useMoveMeal(props, batch, recipe?.title ?? "");
  const meal = mealOf(batch);
  if (!recipe) return isNamed(batch) ? <NamedDishCard batch={batch} props={props} onOpen={onOpen} /> : null;
  const recipeYield = yieldOf(batch, recipe);
  const total = batchTotal(batch, baseServings(recipe.servings));
  const minutes = recipeStageMinutes(recipe, "total");
  const covered = dates.covered(batch.cookDate, batch.serves.map(s => s.date));
  const remove = () => removeDish(batch, recipe.title);
  // One tap: the next eligible recipe for that weekday and meal not already in the Week; dates and portions stay (as Swap).
  const tryAnother = () => {
    tried.current.add(recipe.id);
    const inPlan = new Set(plan.batches.map(b => b.recipeId));
    const options = props.options(batch.cookDate, mealOf(batch), batch.id).filter(r => r.id !== recipe.id && !inPlan.has(r.id));
    let next = options.find(r => !tried.current.has(r.id));
    if (!next && options.length) { tried.current = new Set([recipe.id]); next = options[0]; } // all shown: start again
    if (!next) { toastApi.toast({ title: t("noOther") }); return; }
    const pick = next;
    if (!commit(p => swapBatch(p, batch.id, pick.id))) return;
    props.onPicked?.(pick.id);
    toastApi.toast({ title: t("swapped", { title: pick.title }), action: <ToastAction altText={t("undo")} data-testid="undo-try-another"
      onClick={() => commit(p => swapBatch(p, batch.id, recipe.id))}>{t("undo")}</ToastAction> });
  };
  // Each later part carries its "·", so a wrapped line never starts or ends with one.
  const part = "inline-flex items-center gap-1.5 before:content-['·'] before:text-muted-foreground";
  // One line: total time · servings (opens Edit servings) · the other days it covers. The meal is the heading above.
  const meta = (
    <p className="relative z-10 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground" data-testid={`dish-meta-${batch.id}`}>
      {batch.cookDate === props.today && <span className="font-medium text-primary" data-testid={`dish-cook-today-${batch.id}`}>{t(meal === "Dinner" ? "cookTonight" : "cookToday")}</span>}
      {minutes !== null && <span className={batch.cookDate === props.today ? part : ""}>{t("minutes", { count: minutes })}</span>}
      <span className={minutes !== null || batch.cookDate === props.today ? part : ""}><button type="button" onClick={() => onOpen({ kind: "servings", batch })} aria-label={t("editServingsFor", { title: recipe.title })}
        className={`-my-2 inline-flex min-h-11 items-center rounded px-1 font-medium text-primary underline decoration-dotted underline-offset-4 hover:bg-accent ${focus}`}
        data-testid={`edit-servings-${batch.id}`}>
        <span data-testid={`dish-make-${batch.id}`}>{recipeYield === null && total === 0 ? t("yieldNeeded") : t("servings", { count: dates.number(total) })}</span>
      </button></span>
      {covered && <span className={part} data-testid={`dish-dates-${batch.id}`}>{t("forDates", { dates: covered })}</span>}
    </p>
  );
  const icon = `inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent ${focus}`;
  // Recipe View nutrition, prep and cook time and Dietary tags as chosen in Settings; the cooking tool stays on the recipe page.
  const view = { ...recipeView, details: recipeView.details.filter(d => d !== "mainTool") };
  return (
    <div className="flex h-full flex-col gap-1.5" data-testid={`dish-${batch.id}`} data-recipe={recipe.id} data-meal={mealOf(batch)} role="group"
      aria-label={t("dishActions", { title: recipe.title, date: dates.long(batch.cookDate) })}>
      <div className="flex-1">
      <RecipeCard recipe={recipe} compact={!stacked} href={props.recipeHref(batch)} meta={meta} view={view}
        titleTestId={`dish-link-${batch.id}`} ids={{ view: `dish-view-${batch.id}` }}>
        {props.warning?.(batch) && <p className="text-sm font-medium text-warning" data-testid={`dish-warning-${batch.id}`}>{props.warning(batch)}</p>}
        <div className="-ms-2 -mt-2 flex items-center gap-1">
          <button type="button" className={`${icon} hover:text-foreground`} onClick={() => onOpen({ kind: "swap", batch })}
            aria-label={t("swapFor", { title: recipe.title })} title={t("swap")} data-testid={`swap-${batch.id}`}>
            <ArrowLeftRight className="h-5 w-5" aria-hidden="true" />
          </button>
          <button type="button" className={`${icon} hover:text-foreground`} onClick={tryAnother}
            aria-label={t("tryAnotherFor", { title: recipe.title })} title={t("tryAnother")} data-testid={`try-another-${batch.id}`}>
            <RefreshCw className="h-5 w-5" aria-hidden="true" />
          </button>
          {target && <MoveMealButton batch={batch} title={recipe.title} target={target} onClick={moveMeal} />}
          <button type="button" className={`${icon} hover:text-destructive`} onClick={remove}
            aria-label={t("removeDishFor", { title: recipe.title })} title={t("removeDish")} data-testid={`remove-${batch.id}`}>
            <Trash2 className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </RecipeCard>
      </div>
    </div>
  );
}

/** Move to lunch / Move to dinner: same cooking day, even when the other meal is not planned in Settings (this plan only).
 * `target` is null for a breakfast. */
function useMoveMeal(props: Props, batch: Batch, title: string) {
  const t = usePlannerCopy();
  const toastApi = useToast();
  const meal = mealOf(batch);
  const target: MealSlot | null = meal === "Lunch" ? "Dinner" : meal === "Dinner" ? "Lunch" : null;
  const move = () => {
    if (!target) return;
    if (!props.commit(p => moveToMeal(p, batch.id, target))) {
      // The plan was not changed, so the dish stays where it was; Try again repeats the move.
      toastApi.toast({ title: t("saveFailed"), variant: "destructive", action: <ToastAction altText={t("retry")} data-testid="retry-move-meal" onClick={move}>{t("retry")}</ToastAction> });
      return;
    }
    toastApi.toast({ title: t(target === "Lunch" ? "movedToLunch" : "movedToDinner", { title }) });
  };
  return { target, move };
}

/** A Move to lunch / Move to dinner icon button, labelled with the dish's name. */
function MoveMealButton({ batch, title, target, onClick }: { batch: Batch; title: string; target: MealSlot; onClick: () => void }) {
  const t = usePlannerCopy();
  return <button type="button" className={`inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground ${focus}`} onClick={onClick}
    aria-label={t(target === "Lunch" ? "moveToLunchFor" : "moveToDinnerFor", { title })} title={t(target === "Lunch" ? "moveToLunch" : "moveToDinner")}
    data-testid={`move-meal-${batch.id}`}>
    {target === "Lunch" ? <MoveUp className="h-5 w-5" aria-hidden="true" /> : <MoveDown className="h-5 w-5" aria-hidden="true" />}
  </button>;
}

/** Remove dish with Undo, the same for every dish card. */
function useRemoveDish(props: Props) {
  const t = usePlannerCopy();
  const toastApi = useToast();
  return (batch: Batch, title: string) => {
    const index = props.plan.batches.findIndex(b => b.id === batch.id);
    if (!props.commit(p => removeBatch(p, batch.id))) return;
    toastApi.toast({ title: t("removed", { title }), action: <ToastAction altText={t("undo")} data-testid="undo-remove-dish"
      onClick={() => props.commit(p => restoreBatch(p, batch, index))}>{t("undo")}</ToastAction> });
  };
}

/** A dish added by name, with no recipe yet (2026-11-29): Choose a recipe (the picker) or Write the recipe (Import, with
 * the name filled in; saving puts the new recipe on this dish). Servings and Remove work as on any dish. */
function NamedDishCard({ batch, props, onOpen }: { batch: Batch; props: Props; onOpen: (modal: Modal) => void }) {
  const t = usePlannerCopy();
  const dates = useDateText(props.lang);
  const remove = useRemoveDish(props);
  const name = batch.name ?? "";
  const { target, move } = useMoveMeal(props, batch, name);
  const total = batchTotal(batch, null);
  const covered = dates.covered(batch.cookDate, batch.serves.map(s => s.date));
  const write = `/import?${new URLSearchParams({ name, dish: batch.id, week: props.week })}`;
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-dashed border-border bg-white p-3" data-testid={`dish-${batch.id}`} data-named="" data-meal={mealOf(batch)}
      role="group" aria-label={t("dishActions", { title: name, date: dates.long(batch.cookDate) })}>
      <p className="break-words text-base font-semibold" data-testid={`dish-name-${batch.id}`}>{name}</p>
      <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
        <span>{t("noRecipeYet")}</span>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={() => onOpen({ kind: "servings", batch })} aria-label={t("editServingsFor", { title: name })}
          className={`-my-2 inline-flex min-h-11 items-center rounded px-1 font-medium text-primary underline decoration-dotted underline-offset-4 hover:bg-accent ${focus}`}
          data-testid={`edit-servings-${batch.id}`}>{total === 0 ? t("yieldNeeded") : t("servings", { count: dates.number(total) })}</button>
        {covered && <span>· {t("forDates", { dates: covered })}</span>}
      </p>
      <div className="-ms-2 flex flex-wrap items-center gap-1">
        <button type="button" className={text} onClick={() => onOpen({ kind: "swap", batch })} aria-label={t("chooseRecipeFor", { title: name })}
          data-testid={`choose-recipe-${batch.id}`}><ArrowLeftRight className="me-1.5 h-4 w-4" aria-hidden="true" />{t("chooseRecipe")}</button>
        <Link href={write} className={text} aria-label={t("writeRecipeFor", { title: name })} data-testid={`write-recipe-${batch.id}`}>
          <PenLine className="me-1.5 h-4 w-4" aria-hidden="true" />{t("writeRecipe")}</Link>
        {target && <MoveMealButton batch={batch} title={name} target={target} onClick={move} />}
        <button type="button" className={`inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-destructive ${focus}`}
          onClick={() => remove(batch, name)} aria-label={t("removeDishFor", { title: name })} title={t("removeDish")} data-testid={`remove-${batch.id}`}>
          <Trash2 className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function PlannerBoard(props: Props) {
  const { plan, week, today, lang, recipes, commit, options, onPicked, household, cookingDays, meals, goals } = props;
  const t = usePlannerCopy();
  const { t: ti, dir } = useI18n();
  const { toast } = useToast();
  const dates = useDateText(lang);
  const mealName = (meal: MealSlot) => ti(`meals.${meal.toLowerCase()}`);
  const [modal, setModal] = useState<Modal | null>(null);
  const close = () => setModal(null);
  // A day with dishes folds under its date. In the current week only today starts open; other weeks start open
  // (product owner, 2026-11-21). Dates are unique across weeks, so the days a person flipped need no reset.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const isOpen = (date: string) => (today === null || date === today) !== flipped.has(date);
  const flip = (date: string) => setFlipped(prev => { const next = new Set(prev); if (!next.delete(date)) next.add(date); return next; });
  // Adding a dish or moving a day there opens that day, so the change stays in sight.
  const show = (date: string) => { if (!isOpen(date)) flip(date); };
  const days = Array.from({ length: 7 }, (_, i) => shiftDate(week, i));

  return (
    <>
      <div className="divide-y divide-border border-y border-border" data-testid="week-calendar">
        {days.map(date => {
          // Dishes cooked this day, breakfast → lunch → dinner; two dinners keep the order they were added.
          const dishes = cookedOn(plan, date).filter(b => shown(b, recipes))
            .sort((a, b) => mealSlots.indexOf(mealOf(a)) - mealSlots.indexOf(mealOf(b)));
          const isToday = date === today;
          const open = isOpen(date);
          // A scheduled cooking day shows a row per planned meal, empty or not; a meal with dishes always shows.
          const scheduled = dishes.length > 0 || cookingDays.includes(weekdayOf(date));
          const rows = mealSlots.filter(m => (scheduled && meals.includes(m)) || dishes.some(b => mealOf(b) === m));
          const stacked = dishes.length >= 3;
          // Dishes cooked earlier and eaten this day: "Tacos · Ready from Mon".
          const nutrition = goals && (goals.calories || goals.protein) ? dayNutrition(plan.batches, date, recipes, meals) : null;
          const ready = plan.batches.filter(b => b.cookDate < date && b.serves.some(s => s.date === date) && shown(b, recipes));
          const time = scheduled ? props.dayTime?.(date, dishes) ?? null : null;
          const add = (
            <DropdownMenu dir={dir} modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" className={`${text} -ms-2`} aria-label={t("addDishTo", { date: dates.long(date) })} data-testid={`add-dish-${date}`}>{t("addDish")}</button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {mealSlots.map(meal => <DropdownMenuItem key={meal} className="min-h-11" onSelect={() => setModal({ kind: "add", date, meal })}
                  data-testid={`add-dish-${date}-${meal.toLowerCase()}`}>{mealName(meal)}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          );
          // A cooking day lists its meals; a day without cooking is one line with + Add dish.
          return (
            <section key={date} aria-labelledby={`day-${date}`} data-testid={`day-${date}`} data-today={isToday || undefined}
              className={`py-3 ${isToday ? "-mx-2 bg-accent/40 px-2" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <h2 id={`day-${date}`} className={`min-w-0 flex-1 text-base font-semibold ${isToday ? "text-primary" : dishes.length ? "text-foreground" : "font-normal text-muted-foreground"}`}>
                  {dishes.length > 0 ? (
                    <button type="button" onClick={() => flip(date)} aria-expanded={open} aria-controls={`day-body-${date}`} data-testid={`day-toggle-${date}`}
                      className={`-ms-2 flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-start hover:bg-accent ${focus}`}>
                      <ChevronDown className={`h-4 w-4 shrink-0 ${open ? "" : "-rotate-90 rtl:rotate-90"}`} aria-hidden="true" />
                      <span className="shrink-0">{dates.long(date)}</span>
                      {isToday && <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-white">{t("today")}</span>}
                      {/* Folded: the day's dishes on one line, cut short when long. */}
                      {!open && <span className="min-w-0 truncate text-sm font-normal text-muted-foreground" data-testid={`day-summary-${date}`}>
                        {dishes.map(b => dishTitle(b, recipes)).join(" · ")}</span>}
                    </button>
                  ) : <>{dates.long(date)}{isToday && <span className="ms-2 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-white">{t("today")}</span>}</>}
                </h2>
                {dishes.length > 0 ? <button type="button" className={text} onClick={() => setModal({ kind: "move", date })}
                  aria-label={t("moveDayFor", { date: dates.long(date) })} data-testid={`move-day-${date}`}>{t("moveDay")}</button> : !scheduled && add}
              </div>
              {ready.length > 0 && <ul className="text-sm text-muted-foreground" data-testid={`day-ready-${date}`}>
                {ready.map(b => <li key={b.id} data-testid={`ready-${date}-${b.id}`}>{dishTitle(b, recipes)} · {t("readyFrom", { day: dates.weekday(b.cookDate) })}</li>)}
              </ul>}
              {nutrition && <p className="text-sm text-muted-foreground" data-testid={`day-nutrition-${date}`}>
                {t("nutritionDay", { values: [
                  ...(goals?.calories ? [t("kcalOf", { value: dates.number(nutrition.calories), goal: dates.number(goals.calories) })] : []),
                  ...(goals?.protein ? [t("proteinOf", { value: dates.number(nutrition.protein), goal: dates.number(goals.protein) })] : []),
                ].join(" · ") })}
                {nutrition.partial && <span className="block" data-testid={`day-nutrition-partial-${date}`}>
                  {nutrition.missing ? t("partialMissing", { count: nutrition.missing }) : t("partialMeals")}</span>}
              </p>}
              {time && <div className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground" data-testid={`day-time-${date}`}>
                <button type="button" className={`${text} -ms-2 text-start`} onClick={() => setModal({ kind: "time", date })} data-testid={`day-time-button-${date}`}
                  aria-label={timeText(lang, "dayTime", { date: dates.long(date), limit: time.label })}>{time.label}</button>
                {time.planned && <span data-testid={`day-time-planned-${date}`}>{timeText(lang, "planned", { times: time.planned })}</span>}
                {time.problem && <p className="w-full font-medium text-warning" data-testid={`day-time-problem-${date}`}>{time.problem}{" "}
                  <button type="button" className="font-medium text-primary underline underline-offset-4" onClick={() => setModal({ kind: "time", date })}
                    data-testid={`day-time-change-${date}`}>{timeText(lang, "changeTime")}</button></p>}
              </div>}
              {scheduled && (open || !dishes.length) && <div id={`day-body-${date}`}>
                {rows.map(meal => {
                  const group = dishes.filter(b => mealOf(b) === meal);
                  return (
                    <div key={meal} className="mt-2" role="group" aria-labelledby={`meal-${date}-${meal}`} data-testid={`meal-${date}-${meal.toLowerCase()}`}>
                      <h3 id={`meal-${date}-${meal}`} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{mealName(meal)}</h3>
                      {group.length ? (
                        <div className={`mt-1.5 grid gap-3 ${stacked ? "sm:grid-cols-2 lg:grid-cols-3" : "lg:grid-cols-2"}`} data-layout={stacked ? "stacked" : "row"}>
                          {group.map(batch => <DishCard key={batch.id} batch={batch} props={props} onOpen={setModal} stacked={stacked} />)}
                        </div>
                      ) : (
                        <button type="button" className={`${text} -ms-2`} onClick={() => setModal({ kind: "add", date, meal })}
                          aria-label={t("addMealOn", { meal: mealName(meal), date: dates.long(date) })} data-testid={`add-meal-${date}-${meal.toLowerCase()}`}>
                          {t(meal === "Breakfast" ? "addBreakfast" : meal === "Lunch" ? "addLunch" : "addDinner")}</button>
                      )}
                    </div>
                  );
                })}
                {/* + Add dish adds another dish to a meal, or a meal that is not planned. */}
                {(dishes.length > 0 || rows.length < mealSlots.length) && <div className="mt-1">{add}</div>}
              </div>}
            </section>
          );
        })}
      </div>

      <Dialog open={!!modal} onOpenChange={open => !open && close()}>
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto" data-testid="planner-dialog">
          {modal?.kind === "add" && (
            <PickForm title={t("addMealTitle", { meal: mealName(modal.meal), date: dates.long(modal.date) })} options={options(modal.date, modal.meal)} currentId={null} onClose={close}
              onAddName={name => {
                if (!commit(p => addNamedBatch(p, name, modal.date, household, modal.meal))) return;
                show(modal.date);
                toast({ title: t("added", { title: name, date: dates.short(modal.date) }) });
                close();
              }}
              onPick={recipe => {
                if (!commit(p => addBatch(p, recipe.id, modal.date, household, undefined, modal.meal))) return;
                show(modal.date);
                onPicked?.(recipe.id);
                toast({ title: t("added", { title: recipe.title, date: dates.short(modal.date) }) });
                close();
              }} />
          )}
          {modal?.kind === "swap" && (
            <PickForm title={t(isNamed(modal.batch) ? "chooseRecipeFor" : "swapTitle", { title: dishTitle(modal.batch, recipes) })} options={options(modal.batch.cookDate, mealOf(modal.batch), modal.batch.id)}
              currentId={modal.batch.recipeId} onClose={close}
              onPick={recipe => {
                if (!commit(p => swapBatch(p, modal.batch.id, recipe.id))) return;
                onPicked?.(recipe.id);
                toast({ title: t("swapped", { title: recipe.title }) });
                close();
              }} />
          )}
          {modal?.kind === "servings" && (
            <ServingsForm batch={modal.batch} recipe={recipes.get(modal.batch.recipeId)} week={week} lang={lang} household={household} onClose={close}
              onSubmit={(serves, recipeYield) => commit(p => setServes(p, modal.batch.id, serves, recipeYield)) && close()} />
          )}
          {modal?.kind === "move" && (
            <MoveForm plan={plan} from={modal.date} days={days} recipes={recipes} lang={lang} onClose={close} problem={props.moveProblem}
              onSubmit={next => { if (commit(() => next)) { show(next.batches.at(-1)!.cookDate); toast({ title: t("moved", { date: dates.short(next.batches.at(-1)!.cookDate) }) }); close(); } }} />
          )}
          {modal?.kind === "time" && props.dayTime && props.setDayTime && (
            <DayTimeForm date={modal.date} lang={lang} time={props.dayTime(modal.date, cookedOn(plan, modal.date))!} onClose={close}
              onSubmit={limit => { props.setDayTime!(modal.date, limit); close(); }} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The recipe picker for a day: eligible recipes, best first, with a name search. Cancel changes nothing. */
/** `onAddName` (+ Add only): a typed name that is not a recipe title can be added as a dish with no recipe yet. */
function PickForm({ title, currentId, options, onPick, onClose, onAddName }: {
  title: string; currentId: string | null; options: PlannerRecipe[]; onPick: (recipe: PlannerRecipe) => void; onClose: () => void;
  onAddName?: (name: string) => void;
}) {
  const t = usePlannerCopy();
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const shown = options.filter(r => r.id !== currentId && (!typed || recipeNameMatches(r.title, typed)));
  const exact = shown.some(r => r.title.trim().toLocaleLowerCase() === typed.toLocaleLowerCase());
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">{t("search")}</DialogDescription>
      </DialogHeader>
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label={t("search")} placeholder={t("search")} maxLength={120}
          className="min-h-11 w-full rounded-full border border-border bg-white ps-9 pe-3 text-base" data-testid="pick-search" />
      </div>
      {onAddName && typed && !exact && <button type="button" className={`${primary} w-full justify-start`} onClick={() => onAddName(typed)} data-testid="pick-add-name">
        <Plus className="me-1.5 h-4 w-4 shrink-0" aria-hidden="true" /><span className="min-w-0 truncate">{t("addName", { name: typed })}</span></button>}
      <ul className="max-h-[50vh] space-y-2 overflow-y-auto" data-testid="pick-list">
        {shown.length === 0 && <li className="text-sm text-muted-foreground">{t("noOptions")}</li>}
        {shown.map(recipe => (
          <li key={recipe.id}>
            <button type="button" onClick={() => onPick(recipe)} data-testid={`pick-${recipe.id}`}
              className={`flex min-h-11 w-full items-center gap-3 rounded-lg border border-border bg-white p-2 text-start text-sm hover:bg-accent ${focus}`}>
              <span className="min-w-0 flex-1 break-words font-medium">{recipe.title}</span>
              <RecipeMeta recipe={{ ...recipe, servings: null }} className="shrink-0 text-xs" />
            </button>
          </li>
        ))}
      </ul>
      <DialogFooter><button type="button" className={secondary} onClick={onClose} data-testid="pick-cancel">{t("cancel")}</button></DialogFooter>
    </>
  );
}

function Stepper({ value, onChange, label, fewer, more, testId }: { value: number; onChange: (value: number) => void; label: string; fewer: string; more: string; testId: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex items-center gap-1">
      <span className="w-14 text-xs text-muted-foreground">{label}</span>
      <span className="inline-flex items-center rounded-full border border-border">
        <button type="button" aria-label={fewer} disabled={value <= 0} onClick={() => onChange(value - 1)} className={`flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40 ${focus}`}><Minus className="h-4 w-4" aria-hidden="true" /></button>
        <span className="min-w-6 text-center text-sm font-medium" aria-live="polite" data-testid={testId}>{value}</span>
        <button type="button" aria-label={more} disabled={value >= 20} onClick={() => onChange(value + 1)} className={`flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40 ${focus}`}><Plus className="h-4 w-4" aria-hidden="true" /></button>
      </span>
    </div>
  );
}

type Row = { on: boolean; mode: "counts" | "amount"; adults: number; kids: number; amount: string };
/** Edit servings: pick serving dates (any, from the cooking day to the end of next week) and, per date, adults and kids or
 * a direct amount in half servings. The total updates as you go; Cancel discards everything. */
function ServingsForm({ batch, recipe, week, lang, household, onSubmit, onClose }: {
  batch: Batch; recipe: PlannerRecipe | undefined; week: string; lang: string; household: HouseholdCounts | null;
  onSubmit: (serves: Serve[], recipeYield?: number) => void; onClose: () => void;
}) {
  const t = usePlannerCopy();
  const dates = useDateText(lang);
  const original = baseServings(recipe?.servings);
  const known = batchYield(batch, original);
  const [yieldText, setYieldText] = useState(known ? String(known) : "");
  const recipeYield = known ?? (Number(yieldText) > 0 ? halfServings(Number(yieldText)) : null);
  const fresh = (): Row => household ? { on: true, mode: "counts", adults: household.adults, kids: household.kids, amount: "" }
    : { on: true, mode: "amount", adults: 0, kids: 0, amount: recipeYield ? String(recipeYield) : "" };
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(batch.serves.map(s => [s.date,
    s.servings === undefined && (s.adults !== undefined || s.kids !== undefined)
      ? { on: true, mode: "counts", adults: s.adults ?? 0, kids: s.kids ?? 0, amount: "" }
      : { on: true, mode: "amount", adults: household?.adults ?? 0, kids: household?.kids ?? 0, amount: s.servings !== undefined ? String(s.servings) : known ? String(known) : "" }])));
  const set = (date: string, patch: Partial<Row>) => setRows(r => ({ ...r, [date]: { ...(r[date] ?? fresh()), ...patch } }));
  const amountOf = (row: Row) => row.mode === "counts" ? row.adults + row.kids * 0.5 : Number(row.amount) > 0 ? halfServings(Number(row.amount)) : 0;
  const selected = Object.entries(rows).filter(([, row]) => row.on).sort(([a], [b]) => a.localeCompare(b));
  const total = selected.reduce((sum, [, row]) => sum + amountOf(row), 0);
  // A dish with no recipe yet has no yield to ask for; its servings are only what it is planned for.
  const named = isNamed(batch);
  const error = !named && !known && !recipeYield ? t("errYield") : !selected.length ? t("errNoDates") : !(total > 0) || selected.some(([, r]) => r.mode === "amount" && !(amountOf(r) > 0)) ? t("errTotal") : null;
  const save = () => {
    if (error) return;
    const serves: Serve[] = selected.map(([date, row]) => row.mode === "counts" ? { date, adults: row.adults, kids: row.kids } : { date, servings: amountOf(row) });
    onSubmit(serves, known ? undefined : recipeYield ?? undefined);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("servingsTitle", { title: recipe?.title ?? batch.name ?? "" })}</DialogTitle>
        <DialogDescription className="sr-only">{t("servingDates")}</DialogDescription>
      </DialogHeader>
      {!known && !named && <label className="grid gap-1 text-sm">
        <span>{t("yieldAsk")}</span>
        <input type="number" inputMode="decimal" min={0.5} step={0.5} value={yieldText} onChange={e => setYieldText(e.target.value)} aria-label={t("yieldLabel")}
          className="min-h-11 w-28 rounded-lg border border-border bg-white px-3 text-base" data-testid="servings-yield" />
      </label>}
      <fieldset>
        <legend className="mb-2 text-xs font-medium text-muted-foreground">{t("servingDates")}</legend>
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
          {servingDateChoices(batch.cookDate, week).map(date => (
            <button key={date} type="button" aria-pressed={!!rows[date]?.on} aria-label={dates.long(date)} data-testid={`serve-date-${date}`}
              onClick={() => set(date, { on: !rows[date]?.on })} className={`${choice(!!rows[date]?.on)} text-xs`}>{dates.short(date)}</button>
          ))}
        </div>
      </fieldset>
      <ul className="space-y-3">
        {selected.map(([date, row]) => (
          <li key={date} className="rounded-lg bg-foreground/5 p-2" data-testid={`serve-row-${date}`}>
            <p className="text-sm font-medium">{dates.long(date)} · {dates.number(amountOf(row))}</p>
            {row.mode === "counts" ? <div className="flex flex-wrap gap-x-4">
              <Stepper label={t("adults")} value={row.adults} onChange={v => set(date, { adults: v })} fewer={t("fewer", { who: t("adults") })} more={t("more", { who: t("adults") })} testId={`adults-${date}`} />
              <Stepper label={t("kids")} value={row.kids} onChange={v => set(date, { kids: v })} fewer={t("fewer", { who: t("kids") })} more={t("more", { who: t("kids") })} testId={`kids-${date}`} />
            </div> : <input type="number" inputMode="decimal" min={0.5} max={100} step={0.5} value={row.amount} onChange={e => set(date, { amount: e.target.value })}
              aria-label={t("amountFor", { date: dates.long(date) })} className="min-h-11 w-28 rounded-lg border border-border bg-white px-3 text-base" data-testid={`amount-${date}`} />}
            <button type="button" className={`${text} -ms-2`} data-testid={`mode-${date}`}
              onClick={() => set(date, row.mode === "counts" ? { mode: "amount", amount: String(amountOf(row) || "") } : { mode: "counts" })}>
              {row.mode === "counts" ? t("setAmount") : t("useCounts")}</button>
          </li>
        ))}
      </ul>
      <p className="text-base font-semibold" aria-live="polite" data-testid="servings-total">{t("total", { count: dates.number(total) })}</p>
      {error && <p role="alert" className="text-sm text-destructive" data-testid="servings-error">{error}</p>}
      <DialogFooter className="gap-2 sm:gap-2">
        <button type="button" className={secondary} onClick={onClose} data-testid="servings-cancel">{t("cancel")}</button>
        <button type="button" className={primary} onClick={save} disabled={!!error} data-testid="button-save-servings">{t("save")}</button>
      </DialogFooter>
    </>
  );
}

/** Move cooking day: every dish of the day moves together. Portions that would come before the new cooking day are listed
 * by dish, date and amount; each is moved to the new day or removed before Move is enabled. Applied as one change. */
/** One cooking day's time: its own limit, or back to the weekly default. Save applies it to that weekday. */
function DayTimeForm({ date, lang, time, onSubmit, onClose }: { date: string; lang: string; time: DayTime; onSubmit: (limit: TimeLimit | null) => void; onClose: () => void }) {
  const dates = useDateText(lang);
  const [limit, setLimit] = useState<TimeLimit | null>(time.limit);
  return <>
    <DialogHeader>
      <DialogTitle>{timeText(lang, "dayTitle", { date: dates.long(date) })}</DialogTitle>
      <DialogDescription>{timeText(lang, time.limit ? "dayBudgetHint" : "legacyNote")}</DialogDescription>
    </DialogHeader>
    <TimePicker value={limit} onChange={setLimit} title={timeText(lang, "dayBudget")} testid="day-time-picker" />
    {time.overridden && time.weekly && <button type="button" className={`${text} -ms-2 justify-self-start`} onClick={() => onSubmit(null)} data-testid="day-time-weekly">
      {timeText(lang, "useWeekly", { limit: time.weekly })}</button>}
    <DialogFooter className="gap-2 sm:gap-2">
      <button type="button" className={secondary} onClick={onClose} data-testid="day-time-cancel">{timeText(lang, "cancel")}</button>
      <button type="button" className={primary} disabled={!limit} onClick={() => limit && onSubmit(limit)} data-testid="day-time-save">{timeText(lang, "save")}</button>
    </DialogFooter>
  </>;
}

function MoveForm({ plan, from, days, recipes, lang, onSubmit, onClose, problem: problemOf }: {
  plan: PlanState; from: string; days: string[]; recipes: Map<string, PlannerRecipe>; lang: string; problem?: (from: string, to: string) => string | null;
  onSubmit: (next: PlanState) => void; onClose: () => void;
}) {
  const t = usePlannerCopy();
  const dates = useDateText(lang);
  const [to, setTo] = useState<string | null>(null);
  const [resolve, setResolve] = useState<Record<string, "move" | "remove">>({});
  const amount = (batch: Batch, serve: Serve) => serveAmount(serve, yieldOf(batch, recipes.get(batch.recipeId)));
  const conflicts = to ? moveConflicts(plan, from, to) : [];
  const over = to ? problemOf?.(from, to) ?? null : null;
  const next = to && !over ? moveCookingDay(plan, from, to, resolve, amount) : null;
  const unresolved = conflicts.some(c => !resolve[`${c.batchId}:${c.date}`]);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("moveTitle", { date: dates.long(from) })}</DialogTitle>
        <DialogDescription className="sr-only">{t("moveTo")}</DialogDescription>
      </DialogHeader>
      <fieldset>
        <legend className="mb-2 text-xs font-medium text-muted-foreground">{t("moveTo")}</legend>
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
          {days.filter(d => d !== from).map(d => (
            <button key={d} type="button" aria-pressed={to === d} aria-label={dates.long(d)} data-testid={`move-to-${d}`}
              onClick={() => { setTo(d); setResolve({}); }} className={`${choice(to === d)} text-xs`}>{dates.short(d)}</button>
          ))}
        </div>
      </fieldset>
      {to && conflicts.length > 0 && <div className="space-y-2" data-testid="move-conflicts">
        <p className="text-sm">{t("moveConflicts")}</p>
        {conflicts.map(c => {
          const batch = plan.batches.find(b => b.id === c.batchId)!;
          const key = `${c.batchId}:${c.date}`;
          return <div key={key} role="group" aria-label={t("conflictRow", { title: dishTitle(batch, recipes), date: dates.short(c.date), count: "" })}
            className="rounded-lg bg-foreground/5 p-2" data-testid={`conflict-${key}`}>
            <p className="text-sm font-medium">{t("conflictRow", { title: dishTitle(batch, recipes), date: dates.long(c.date),
              count: dates.number(amount(batch, batch.serves.find(s => s.date === c.date)!)) })}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <button type="button" aria-pressed={resolve[key] === "move"} className={choice(resolve[key] === "move")} data-testid={`conflict-move-${key}`}
                onClick={() => setResolve(r => ({ ...r, [key]: "move" }))}>{t("conflictMove", { date: dates.short(to) })}</button>
              <button type="button" aria-pressed={resolve[key] === "remove"} className={choice(resolve[key] === "remove")} data-testid={`conflict-remove-${key}`}
                onClick={() => setResolve(r => ({ ...r, [key]: "remove" }))}>{t("conflictRemove")}</button>
            </div>
          </div>;
        })}
      </div>}
      {to && !next && <p role="status" className="text-sm text-muted-foreground" data-testid="move-problem">{over ?? (unresolved ? t("moveUnresolved") : t("moveEmpty"))}</p>}
      <DialogFooter className="gap-2 sm:gap-2">
        <button type="button" className={secondary} onClick={onClose} data-testid="move-cancel">{t("cancel")}</button>
        <button type="button" disabled={!next} onClick={() => next && onSubmit(next)} data-testid="button-confirm-move" className={primary}>{t("moveBtn")}</button>
      </DialogFooter>
    </>
  );
}
