-- Invite a user (2026-11-29): an account can join another account's household. Household data (Week, Groceries,
-- Home Tasks, Basic Settings) then follows household_owner_id; Liked, Imported by me, cooking history and AI drafts
-- stay on the account's own owner_id. NULL = its own household.
ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "household_owner_id" varchar(64);
CREATE INDEX IF NOT EXISTS "accounts_household_owner" ON "accounts" USING btree ("household_owner_id");

-- Invite links: only the SHA-256 of the token; one use, 7 days.
CREATE TABLE IF NOT EXISTS "household_invites" (
  "token_hash" varchar(64) PRIMARY KEY NOT NULL,
  "household_owner_id" varchar(64) NOT NULL,
  "created_by" uuid NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "household_invites_created_by_accounts_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action
);
CREATE INDEX IF NOT EXISTS "household_invites_household" ON "household_invites" USING btree ("household_owner_id");

-- Groceries' ticked items, per owner (they were in each browser's localStorage), so a household shares them.
CREATE TABLE IF NOT EXISTS "grocery_progress" (
  "owner_id" varchar(64) PRIMARY KEY NOT NULL,
  "checked" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
