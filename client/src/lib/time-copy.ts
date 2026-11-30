// Cooking time picker copy (Cook now, the Week, Home's meal generator). Durations go through durationText (recipe-time.ts).
import { durationText, type TimeLimit } from "./recipe-time";

const copy = {
  en: {
    question: "How much time do you have?", modeLabel: "Measure", limitLabel: "Time limit",
    handsOn: "Hands-on time", ready: "Ready in", any: "Any time",
    helpHandsOn: "Based on the recipe’s prep time.", helpReady: "Prep time plus cooking time.",
    handsOnValue: "{d} hands-on", readyValue: "Ready in {d}",
    noneHandsOn: "No dishes match {d} of hands-on time with these filters.", noneReady: "No dishes are ready in {d} with these filters.",
    showing: "Showing {title}",
    dayBudget: "Time per cooking day", dayBudgetHint: "The limit covers all dishes cooked that day.",
    legacyNote: "Choosing a daily limit replaces your Mon–Fri meal limits. It covers all dishes cooked that day.",
    legacyKeep: "Using your Mon–Fri meal limits",
    dayTime: "Time for {date}: {limit}", dayTitle: "Time for {date}", useWeekly: "Use the weekly default ({limit})",
    planned: "Planned: {times}", over: "Over this day’s time limit ({limit}).",
    unfilled: "No dish fits this day’s time limit with your other preferences.", changeTime: "Change time",
    moveOver: "These dishes would be over the time limit for {date} ({limit}).", save: "Save", cancel: "Cancel",
  },
  ru: {
    question: "Сколько у вас времени?", modeLabel: "Что считать", limitLabel: "Ограничение времени",
    handsOn: "Активное время", ready: "Будет готово за", any: "Без ограничения",
    helpHandsOn: "По времени подготовки в рецепте.", helpReady: "Время подготовки плюс время готовки.",
    handsOnValue: "{d} активной готовки", readyValue: "Будет готово через {d}",
    noneHandsOn: "Нет блюд с активным временем до {d} при этих фильтрах.", noneReady: "Нет блюд, готовых за {d}, при этих фильтрах.",
    showing: "Показано: {title}",
    dayBudget: "Время на день готовки", dayBudgetHint: "Ограничение действует на все блюда, приготовленные в этот день.",
    legacyNote: "Дневное ограничение заменит ваши ограничения для блюд с пн по пт. Оно действует на все блюда, приготовленные в этот день.",
    legacyKeep: "Действуют ваши ограничения для блюд с пн по пт",
    dayTime: "Время на {date}: {limit}", dayTitle: "Время на {date}", useWeekly: "Как обычно на неделе ({limit})",
    planned: "Запланировано: {times}", over: "Больше ограничения на этот день ({limit}).",
    unfilled: "Ни одно блюдо не укладывается в ограничение времени на этот день с вашими настройками.", changeTime: "Изменить время",
    moveOver: "Эти блюда превысят ограничение времени на {date} ({limit}).", save: "Сохранить", cancel: "Отмена",
  },
  he: {
    question: "כמה זמן יש לך?", modeLabel: "מה למדוד", limitLabel: "מגבלת זמן",
    handsOn: "זמן עבודה במטבח", ready: "מוכן תוך", any: "ללא הגבלה",
    helpHandsOn: "לפי זמן ההכנה במתכון.", helpReady: "זמן הכנה ועוד זמן בישול.",
    handsOnValue: "{d} עבודה במטבח", readyValue: "מוכן תוך {d}",
    noneHandsOn: "אין מנות שמתאימות ל־{d} של עבודה במטבח עם הסינונים האלה.", noneReady: "אין מנות שמוכנות תוך {d} עם הסינונים האלה.",
    showing: "מוצג: {title}",
    dayBudget: "זמן לכל יום בישול", dayBudgetHint: "המגבלה חלה על כל המנות שמבשלים באותו יום.",
    legacyNote: "מגבלה יומית תחליף את מגבלות הארוחות שלכם לימים ב׳–ו׳. היא חלה על כל המנות שמבשלים באותו יום.",
    legacyKeep: "בתוקף מגבלות הארוחות שלכם לימים ב׳–ו׳",
    dayTime: "זמן עבור {date}: {limit}", dayTitle: "זמן עבור {date}", useWeekly: "ברירת המחדל השבועית ({limit})",
    planned: "מתוכנן: {times}", over: "מעבר למגבלת הזמן של היום ({limit}).",
    unfilled: "אין מנה שמתאימה למגבלת הזמן של היום הזה עם שאר ההעדפות שלכם.", changeTime: "שינוי הזמן",
    moveOver: "המנות האלה יחרגו ממגבלת הזמן של {date} ({limit}).", save: "שמירה", cancel: "ביטול",
  },
} satisfies Record<string, Record<string, string>>;
export type TimeKey = keyof typeof copy.en;

export function timeText(lang: string, key: TimeKey, values: Record<string, string | number> = {}): string {
  const text = copy[lang as keyof typeof copy]?.[key] ?? copy.en[key];
  return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}
/** "Hands-on time · 15 min", "Ready in · Any time". */
export const limitText = (lang: string, limit: TimeLimit) =>
  `${timeText(lang, limit.mode)} · ${limit.max === null ? timeText(lang, "any") : durationText(lang, limit.max)}`;
/** The two headline times, the selected measure first; only known ones ("5 min hands-on · Ready in 1 hr 5 min"). */
export function timesText(lang: string, minutes: { handsOn: number | null; ready: number | null }, first: TimeLimit["mode"] = "handsOn"): string {
  const part = (mode: TimeLimit["mode"]) => {
    const m = minutes[mode];
    return m === null ? null : timeText(lang, mode === "handsOn" ? "handsOnValue" : "readyValue", { d: durationText(lang, m) });
  };
  return (first === "handsOn" ? [part("handsOn"), part("ready")] : [part("ready"), part("handsOn")]).filter(Boolean).join(" · ");
}
/** The empty state for a limit ("No dishes match 15 min of hands-on time with these filters."). */
export const noneText = (lang: string, limit: TimeLimit) =>
  timeText(lang, limit.mode === "handsOn" ? "noneHandsOn" : "noneReady", { d: limit.max === null ? timeText(lang, "any") : durationText(lang, limit.max) });
