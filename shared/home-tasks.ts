// Home Tasks: the task record and the pure rules for sections, ordering and the Home preview.
export type HomeTaskPriority = "high" | "normal" | "low";
export type HomeTask = {
  id: string;
  name: string;
  /** Calendar date "YYYY-MM-DD" in the person's time zone, or null for Anytime. */
  dueDate: string | null;
  priority: HomeTaskPriority;
  image: string | null;
  completedAt: string | null;
  createdAt: string;
  /** Where it was created; null when unknown (tasks saved before 2026-11-29). */
  origin: HomeTaskOrigin | null;
  /** Timer: running since (ISO, UTC), and seconds counted before that; null when never started. */
  timerStartedAt: string | null;
  timeSpentSeconds: number | null;
  /** A prep task made by approving the Week: "<week>/<dish id>/<recipe id>/<n>"; null for every other task. */
  planItem: string | null;
};
export const HOME_TASK_ORIGINS = ["home", "home-tasks", "week"] as const;
export type HomeTaskOrigin = typeof HOME_TASK_ORIGINS[number];

type Timer = Pick<HomeTask, "timerStartedAt" | "timeSpentSeconds">;
/** Seconds spent across active intervals, the running one included; null when the timer was never started. */
export function timeSpent(task: Timer, now = Date.now()): number | null {
  if (task.timeSpentSeconds === null && !task.timerStartedAt) return null;
  const running = task.timerStartedAt ? Math.max(0, Math.floor((now - Date.parse(task.timerStartedAt)) / 1000)) : 0;
  return (task.timeSpentSeconds ?? 0) + running;
}
/** Start or Resume. */
export const startTimer = (task: Timer, now = Date.now()): Timer =>
  ({ timerStartedAt: new Date(now).toISOString(), timeSpentSeconds: task.timeSpentSeconds ?? 0 });
/** Pause, and Done: the running interval is added; a timer never started stays empty. */
export const stopTimer = (task: Timer, now = Date.now()): Timer => ({ timerStartedAt: null, timeSpentSeconds: timeSpent(task, now) });
/** "4:05" or "1:02:05". */
export function formatSpent(seconds: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
export type HomeTaskSection = "overdue" | "today" | "upcoming" | "anytime";
export const HOME_TASK_SECTIONS: HomeTaskSection[] = ["overdue", "today", "upcoming", "anytime"];

const pad = (n: number) => String(n).padStart(2, "0");
/** Today's calendar date in the local time zone. */
export const localDate = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
export const nextDay = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return localDate(new Date(y, m - 1, d + 1));
};

export function sectionOf(task: Pick<HomeTask, "dueDate">, today: string): HomeTaskSection {
  if (!task.dueDate) return "anytime";
  return task.dueDate < today ? "overdue" : task.dueDate === today ? "today" : "upcoming";
}

const rank: Record<HomeTaskPriority, number> = { high: 0, normal: 1, low: 2 };
/** Priority (High first), then earliest due date, then newest created. */
export const compareTasks = (a: HomeTask, b: HomeTask) =>
  rank[a.priority] - rank[b.priority] ||
  (a.dueDate ?? "").localeCompare(b.dueDate ?? "") ||
  b.createdAt.localeCompare(a.createdAt);

export function groupTasks(tasks: HomeTask[], today: string) {
  const groups: Record<HomeTaskSection, HomeTask[]> = { overdue: [], today: [], upcoming: [], anytime: [] };
  for (const task of tasks) if (!task.completedAt) groups[sectionOf(task, today)].push(task);
  for (const list of Object.values(groups)) list.sort(compareTasks);
  const completed = tasks.filter(task => task.completedAt).sort((a, b) => b.completedAt!.localeCompare(a.completedAt!));
  return { ...groups, completed };
}

/** Every open task for Home, in the Home Tasks page order: Overdue, Today, Upcoming, Anytime. */
export function homePreview(tasks: HomeTask[], today: string) {
  const groups = groupTasks(tasks, today);
  return HOME_TASK_SECTIONS.flatMap(section => groups[section]);
}
