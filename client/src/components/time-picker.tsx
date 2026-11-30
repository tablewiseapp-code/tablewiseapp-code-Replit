import { useId, type KeyboardEvent } from "react";
import { useI18n } from "@/lib/i18n";
import { durationText, timeLimits, timeModes, type TimeLimit, type TimeMode } from "@/lib/recipe-time";
import { timeText } from "@/lib/time-copy";

/** One single-select row: role radiogroup, arrow keys move and select (reversed in right-to-left), focus stays on the tapped
 * option. `value` undefined = nothing selected yet (a household still on its Mon–Fri limits). */
function Group<T extends string | number | null>({ label, options, value, onChange, text, testid }: {
  label: string; options: readonly T[]; value: T | undefined; onChange: (value: T) => void; text: (value: T) => string; testid: string;
}) {
  const { dir } = useI18n();
  const key = (v: T) => String(v ?? "any");
  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (i + (e.key.startsWith("ArrowL") || e.key.startsWith("ArrowR") ? (dir === "rtl" ? -step : step) : step) + options.length) % options.length;
    onChange(options[next]);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  const selected = options.findIndex(o => o === value);
  return <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2" data-testid={testid}>
    {options.map((o, i) => {
      const on = i === selected;
      return <button key={key(o)} type="button" role="radio" aria-checked={on} tabIndex={on || (selected < 0 && i === 0) ? 0 : -1}
        onClick={() => onChange(o)} onKeyDown={e => move(e, i)} data-testid={`${testid}-${key(o)}`}
        className={`chip whitespace-normal text-start ${on ? "!border-primary !bg-accent font-semibold" : ""}`}>
        {on && <span aria-hidden="true" className="text-xs">✓</span>}{text(o)}</button>;
    })}
  </div>;
}

/** "How much time do you have?": Ready in or Hands-on time, then 15, 30, 45 min or Any time (plus `extra` limits a place
 * already offered). Changing the mode keeps the limit. One helper line explains the selected mode. */
export function TimePicker({ value, onChange, title, extra = [], testid = "time-picker" }: {
  value: TimeLimit | null; onChange: (limit: TimeLimit) => void; title?: string; extra?: readonly number[]; testid?: string;
}) {
  const { lang } = useI18n();
  const id = useId();
  const limits = [...new Set([...timeLimits, ...extra])].sort((a, b) => a - b);
  const mode = value?.mode ?? "handsOn";
  return <div role="group" aria-labelledby={`${id}-q`} aria-describedby={`${id}-help`} className="grid gap-2" data-testid={testid}>
    <p id={`${id}-q`} className="text-sm font-semibold">{title ?? timeText(lang, "question")}</p>
    <Group<TimeMode> label={timeText(lang, "modeLabel")} options={timeModes} value={value?.mode} testid={`${testid}-mode`}
      onChange={m => onChange({ mode: m, max: value ? value.max : 15 })} text={m => timeText(lang, m)} />
    <Group<number | null> label={timeText(lang, "limitLabel")} options={[...limits, null]} value={value ? value.max : undefined} testid={`${testid}-max`}
      onChange={max => onChange({ mode, max })} text={n => (n === null ? timeText(lang, "any") : durationText(lang, n))} />
    <p id={`${id}-help`} className="text-sm text-muted-foreground" data-testid={`${testid}-help`}>{timeText(lang, mode === "handsOn" ? "helpHandsOn" : "helpReady")}</p>
  </div>;
}
