-- Home Tasks: where a task was created (origin: 'home' or 'home-tasks'; NULL = unknown, tasks saved before this),
-- and the optional timer: running since (timer_started_at, NULL = not running) and the seconds counted in finished
-- intervals (time_spent_seconds, NULL = never started).
ALTER TABLE "home_tasks" ADD COLUMN IF NOT EXISTS "origin" varchar(16);
ALTER TABLE "home_tasks" ADD COLUMN IF NOT EXISTS "timer_started_at" timestamp with time zone;
ALTER TABLE "home_tasks" ADD COLUMN IF NOT EXISTS "time_spent_seconds" integer;
