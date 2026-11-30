-- Prep tasks (2026-11-29): a task made by approving the Week keeps the plan item it belongs to:
-- "<week Monday>/<dish id>/<recipe id>/<prep n>" (client/src/lib/recipe-prep.ts). NULL for every other task.
ALTER TABLE "home_tasks" ADD COLUMN IF NOT EXISTS "plan_item" varchar(240);
