import { CalendarDays } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import { useI18n } from "@/lib/i18n";
import { homeText } from "@/lib/home-copy";
import { householdCounts, loadSettings } from "@/lib/basic-settings";
import { addBatch, fetchWeek, maxDishes, newBatchId, removeBatch, saveWeek, setServes, type MealSlot } from "@/lib/meal-plan";
import { addDays, calendarDate, currentWeek, parseCalendarDate } from "@/lib/week-plan";

export type DishAdded = { batchId: string; recipeId: string; date: string };

const dayName = (d: string, lang: string) => parseCalendarDate(d)!.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "short" });
const weekOf = (date: string) => currentWeek(parseCalendarDate(date)!);

/** Adds a new dish of `recipeId` cooked on `date`, in whichever Week holds that date (this one or another, on the server).
 * Servings: the household's adults and kids, or `servings` for that date. Throws "full" or on a failed read. */
export async function addDish(recipeId: string, date: string, opts: { meal?: MealSlot; servings?: number | null } = {}): Promise<DishAdded> {
  const week = weekOf(date);
  const before = await fetchWeek(week);
  if (before.batches.length >= maxDishes) throw new Error("full");
  const batchId = newBatchId();
  let next = addBatch(before, recipeId, date, householdCounts(loadSettings()), batchId, opts.meal);
  if (opts.servings) next = setServes(next, batchId, [{ date, servings: opts.servings }]);
  await saveWeek(week, next);
  return { batchId, recipeId, date };
}

/** "Pin to a day" (calendar icon): lists the seven days of next week, each as "Pin to Monday, 7 Dec"; picking one calls
 * onPin with that date. Placed at the top right of a sheet, left of Close. */
export function PinToDay({ onPin, disabled, className = "" }: { onPin: (date: string) => void; disabled?: boolean; className?: string }) {
  const { lang } = useI18n();
  const next = addDays(currentWeek(), 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(next, i));
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button type="button" disabled={disabled} className={`btn btn-text shrink-0 gap-1.5 ${className}`} data-testid="pin-to-day">
        <CalendarDays className="h-4 w-4" aria-hidden="true" />{homeText(lang, "genPin")}</button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {days.map(d => <DropdownMenuItem key={d} className="min-h-11" onSelect={() => onPin(d)} data-testid={`pin-to-day-${d}`}>
        {homeText(lang, "genPinTo", { day: dayName(d, lang) })}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

/** "Added to today" or "Pinned to …", with Undo: removes only that dish, only while it is still that recipe on that date.
 * `changed` runs after the Week changes (Home re-reads its plan). */
export function useDishAddedToast(changed: () => void = () => {}) {
  const { lang } = useI18n();
  const { toast } = useToast();
  const text = (key: Parameters<typeof homeText>[1], values?: Record<string, string>) => homeText(lang, key, values);
  return ({ batchId, recipeId, date }: DishAdded) => {
    changed();
    toast({ title: date === calendarDate(new Date()) ? text("genAdded") : text("genPinned", { day: dayName(date, lang) }),
      action: <ToastAction altText={text("genUndo")} data-testid="home-meal-undo" onClick={async () => {
        try {
          const week = weekOf(date), current = await fetchWeek(week);
          const dish = current.batches.find(b => b.id === batchId);
          if (!dish || dish.recipeId !== recipeId || dish.cookDate !== date) { toast({ title: text("genUndoGone") }); return; }
          await saveWeek(week, removeBatch(current, batchId)); changed();
        } catch { toast({ variant: "destructive", title: text("genSaveError") }); }
      }}>{text("genUndo")}</ToastAction> });
  };
}
