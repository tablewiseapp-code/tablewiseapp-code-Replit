// Real PostgreSQL + HTTP checks for accounts. Only a disposable *_test database is accepted.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import express from "express";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../shared/schema";
import { databaseAccountStore, checkPassword, hashPassword } from "../server/accounts";
import { databaseHouseholdSettingsStore, databaseWeekPlanStore } from "../server/week-plans";
import { databaseGroceryProgressStore, databaseHouseholdStore } from "../server/households";
import { registerRoutes } from "../server/routes";
import { apiErrorHandler } from "../server/security";

const url = process.env.TABLEWISE_TEST_DATABASE_URL;
if (!url || !/_test$/.test(new URL(url).pathname)) throw new Error("Set TABLEWISE_TEST_DATABASE_URL to a disposable database ending in _test.");

async function main() {
  const stored = await hashPassword("correct horse");
  assert.equal(await checkPassword("correct horse", stored), true);
  assert.equal(await checkPassword("wrong horse!", stored), false);
  assert.equal(await checkPassword("anything", null), false, "no password (future Google account) never matches");

  const pool = new pg.Pool({ connectionString: url });
  const app = express(), server = createServer(app);
  try {
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "push", "--force"], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    const describe = async () => {
      const out: unknown[] = [];
      for (const table of ["accounts", "account_sessions", "household_invites", "grocery_progress"]) out.push(
        (await pool.query("SELECT column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns WHERE table_name=$1 ORDER BY 1", [table])).rows,
        (await pool.query("SELECT conname, pg_get_constraintdef(oid) def FROM pg_constraint WHERE conrelid=$1::regclass ORDER BY 1", [table])).rows,
        (await pool.query("SELECT indexname, indexdef FROM pg_indexes WHERE tablename=$1 ORDER BY 1", [table])).rows);
      return out;
    };
    const pushed = await describe();
    await pool.query("DROP TABLE household_invites; DROP TABLE grocery_progress; DROP TABLE account_sessions; DROP TABLE accounts;");
    await pool.query(readFileSync("migrations/0015_accounts.sql", "utf8"));
    await pool.query(readFileSync("migrations/0017_account_profile.sql", "utf8"));
    await pool.query(readFileSync("migrations/0026_households.sql", "utf8"));
    assert.deepEqual(await describe(), pushed, "migration matches Drizzle schema");

    const db = drizzle(pool, { schema });
    await registerRoutes(server, app, { storage: {} as any, accounts: databaseAccountStore(db), weekPlans: databaseWeekPlanStore(db),
      households: databaseHouseholdStore(db), groceryProgress: databaseGroceryProgressStore(db), householdSettings: databaseHouseholdSettingsStore(db),
      nutrition: async r => r as any, config: { aiEnabled: false, production: false, publicCatalog: true, operatorEmails: ["op@example.com"] } });
    app.use(apiErrorHandler);
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const request = async (method: string, path: string, body?: unknown, cookie?: string, origin = true) => {
      const response = await fetch(base + path, { method, headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}), ...(origin ? { origin: base } : {}),
      }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = response.headers.get("content-type")?.includes("json") ? await response.json() : undefined;
      const cookies = Object.fromEntries(response.headers.getSetCookie().map(c => c.split(";")[0].split("=") as [string, string]));
      return { status: response.status, data, cookies };
    };
    const plan = { weekStart: "2026-11-16", proposed: false, selectedIds: ["r1"], batches: [], approved: [] };
    const signIn = (email: string, password: string, cookie?: string) => request("POST", "/api/auth/sign-in", { email, password }, cookie);

    // A guest plans a Week, then signs in with a new email: the account adopts the guest's data.
    const guest = (await request("PUT", "/api/week-plan", plan)).cookies.tablewise_owner;
    assert.ok(guest);
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, `tablewise_owner=${guest}`)).data, { email: null });
    assert.equal((await signIn("Ann@Example.com", "short", `tablewise_owner=${guest}`)).status, 400, "password too short");
    assert.equal((await request("POST", "/api/auth/sign-in", { email: "ann@example.com", password: "secret-pass" }, undefined, false)).status, 403, "same-origin only");
    const created = await signIn(" Ann@Example.com ", "secret-pass", `tablewise_owner=${guest}`);
    assert.equal(created.status, 200);
    assert.deepEqual(created.data, { email: "ann@example.com" });
    assert.equal(created.cookies.tablewise_owner, "", "guest cookie dropped: it now opens the account's data");
    const session = `tablewise_session=${created.cookies.tablewise_session}`;
    const ann = { email: "ann@example.com", name: null, photo: null };
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, session)).data, ann);
    assert.deepEqual((await request("GET", "/api/week-plan?week=2026-11-16", undefined, session)).data, plan, "guest Week came along");

    // Another browser: wrong password, then the right one opens the same Week.
    assert.equal((await signIn("ann@example.com", "not-the-pass")).status, 401);
    const second = await signIn("ann@example.com", "secret-pass");
    assert.equal(second.status, 200);
    const session2 = `tablewise_session=${second.cookies.tablewise_session}`;
    assert.deepEqual((await request("GET", "/api/week-plan?week=2026-11-16", undefined, session2)).data, plan);
    // A session wins over a guest cookie in the same browser; the guest's data stays with the guest.
    const other = (await request("PUT", "/api/week-plan", { ...plan, approved: null })).cookies.tablewise_owner;
    assert.deepEqual((await request("GET", "/api/week-plan?week=2026-11-16", undefined, `${session2}; tablewise_owner=${other}`)).data, plan);
    assert.equal((await request("GET", "/api/week-plan?week=2026-11-16", undefined, `tablewise_owner=${other}`)).data.approved, null);

    // Profile: name and photo belong to the account, so every signed-in browser sees them; a guest has none.
    const jpeg = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 224, 0, 16]).toString("base64")}`;
    assert.equal((await request("PUT", "/api/auth/profile", { name: "Ann" })).status, 401, "guest has no profile");
    assert.equal((await request("PUT", "/api/auth/profile", { name: "Ann" }, session2, false)).status, 403, "same-origin only");
    assert.equal((await request("PUT", "/api/auth/profile", { photo: "data:image/png;base64,AAAA" }, session2)).status, 400, "JPEG only");
    assert.equal((await request("PUT", "/api/auth/profile", { owner: "x" }, session2)).status, 400, "unknown fields rejected");
    assert.equal((await request("PUT", "/api/auth/profile", { name: "  Ann  ", photo: jpeg }, session2)).status, 204);
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, session)).data, { ...ann, name: "Ann", photo: "/api/auth/photo?v=1" });
    const served = await fetch(`${base}/api/auth/photo?v=1`, { headers: { cookie: session } });
    assert.equal(served.headers.get("content-type"), "image/jpeg");
    assert.deepEqual([...new Uint8Array(await served.arrayBuffer())], [255, 216, 255, 224, 0, 16]);
    assert.equal((await request("GET", "/api/auth/photo")).status, 404, "a guest gets no photo");
    assert.equal((await request("PUT", "/api/auth/profile", { photo: null }, session2)).status, 204);
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, session)).data, { ...ann, name: "Ann" }, "photo removed, name kept");
    await assert.rejects(pool.query("UPDATE accounts SET photo = repeat('a', 280024)"), /accounts_photo/);
    await request("PUT", "/api/auth/profile", { name: null }, session2);

    // Invite a user: Ann invites Bob. Household data (Week, Groceries, Home tasks) follows Ann's owner for both.
    const sessionOf = async (email: string) => `tablewise_session=${(await signIn(email, "secret-pass")).cookies.tablewise_session}`;
    const bob = await sessionOf("bob@example.com");
    const ownerOf = async (email: string) => (await pool.query("SELECT owner_id FROM accounts WHERE email=$1", [email])).rows[0].owner_id as string;
    await pool.query("INSERT INTO home_tasks (id, owner_id, name, priority) VALUES (gen_random_uuid(), $1, 'Water plants', 'normal')", [await ownerOf("bob@example.com")]);
    assert.equal((await request("POST", "/api/household/invites", {})).status, 401, "a guest can't invite");
    assert.equal((await request("POST", "/api/household/invites", {}, session, false)).status, 403, "same-origin only");
    const invite = await request("POST", "/api/household/invites", {}, session);
    assert.equal(invite.status, 200);
    assert.match(invite.data.token, /^[A-Za-z0-9_-]{32}$/);
    assert.equal((await pool.query("SELECT count(*)::int n FROM household_invites WHERE token_hash=$1", [invite.data.token])).rows[0].n, 0, "only the hash is stored");
    assert.deepEqual((await request("POST", "/api/household/join", { token: invite.data.token }, session)).data, { error: "own" });
    assert.equal((await request("POST", "/api/household/join", { token: "short" }, bob)).status, 400);
    assert.equal((await request("POST", "/api/household/join", { token: "x".repeat(32) }, bob)).status, 404);
    assert.equal((await request("POST", "/api/household/join", { token: invite.data.token })).status, 401, "a guest signs in first");
    assert.equal((await request("POST", "/api/household/join", { token: invite.data.token }, bob)).status, 204);
    assert.equal((await request("POST", "/api/household/join", { token: invite.data.token }, bob)).status, 404, "a link works once");
    assert.deepEqual((await pool.query("SELECT owner_id FROM home_tasks WHERE name='Water plants'")).rows, [{ owner_id: await ownerOf("ann@example.com") }], "Bob's tasks merged in");
    assert.deepEqual((await request("GET", "/api/week-plan?week=2026-11-16", undefined, bob)).data, plan, "Bob sees Ann's Week");
    const settings = { version: 2, rev: 7, household: { members: [{ kind: "adult" }] } };
    assert.equal((await request("PUT", "/api/household-settings", settings, session)).status, 204);
    assert.deepEqual((await request("GET", "/api/household-settings", undefined, bob)).data, settings, "Bob sees Ann's Basic Settings");
    assert.equal((await request("PUT", "/api/household-settings", { ...settings, rev: 8 }, bob)).status, 204);
    assert.equal((await request("GET", "/api/household-settings", undefined, session)).data.rev, 8, "and Bob's changes reach Ann");
    const household = (await request("GET", "/api/household", undefined, bob)).data;
    assert.deepEqual(household.members.map((m: { email: string; creator: boolean }) => [m.email, m.creator]), [["ann@example.com", true], ["bob@example.com", false]]);
    assert.equal(household.creator, false);
    assert.equal((await request("GET", "/api/household", undefined, session)).data.creator, true);
    assert.equal((await request("POST", "/api/household/invites", {}, bob)).status, 403, "only the creator invites");
    assert.equal((await request("DELETE", `/api/household/members/${household.members[0].id}`, undefined, bob)).status, 403, "only the creator removes");
    assert.equal((await request("POST", "/api/household/leave", {}, session)).status, 409, "the creator can't leave");

    // Ticked groceries: both people's toggles merge.
    assert.equal((await request("PATCH", "/api/grocery-progress", { add: ["milk", "eggs"], remove: [] }, session)).status, 204);
    assert.equal((await request("PATCH", "/api/grocery-progress", { add: ["bread"], remove: ["milk"] }, bob)).status, 204);
    assert.deepEqual((await request("GET", "/api/grocery-progress", undefined, session)).data, ["eggs", "bread"]);
    assert.equal((await request("PATCH", "/api/grocery-progress", { add: [""], remove: [] }, bob)).status, 400);

    // Someone with members of their own can't join another household; the creator removes a member.
    const carol = await sessionOf("carol@example.com");
    const toCarol = (await request("POST", "/api/household/invites", {}, carol)).data.token;
    const dave = await sessionOf("dave@example.com");
    assert.equal((await request("POST", "/api/household/join", { token: toCarol }, dave)).status, 204);
    const toAnn = (await request("POST", "/api/household/invites", {}, session)).data.token;
    assert.deepEqual((await request("POST", "/api/household/join", { token: toAnn }, carol)).data, { error: "has_members" });
    assert.deepEqual((await request("POST", "/api/household/join", { token: toAnn }, bob)).data, { error: "in_household" });
    const daveId = (await request("GET", "/api/household", undefined, carol)).data.members[1].id;
    assert.equal((await request("DELETE", `/api/household/members/${daveId}`, undefined, session)).status, 404, "not Ann's member");
    assert.equal((await request("DELETE", `/api/household/members/${daveId}`, undefined, carol)).status, 204);
    assert.equal((await request("GET", "/api/household", undefined, dave)).data.creator, true, "Dave is back in his own household");
    await pool.query("UPDATE household_invites SET expires_at = now() - interval '1 second'");
    assert.equal((await request("POST", "/api/household/join", { token: toAnn }, dave)).status, 404, "expired");

    // Bob leaves: his own (empty) Week comes back, Ann keeps hers.
    assert.equal((await request("POST", "/api/household/leave", {}, bob)).status, 204);
    assert.equal((await request("GET", "/api/week-plan?week=2026-11-16", undefined, bob)).data, null);
    assert.equal((await request("GET", "/api/household-settings", undefined, bob)).data, null, "his own settings come back");
    assert.deepEqual((await request("GET", "/api/week-plan?week=2026-11-16", undefined, session)).data, plan);

    // An account listed in operatorEmails is the operator (AI included) and keeps its own data; others are not.
    const op = `tablewise_session=${(await signIn("op@example.com", "operator-pass")).cookies.tablewise_session}`;
    assert.equal((await request("GET", "/api/operator/session", undefined, op)).data.operator, true);
    assert.equal((await request("GET", "/api/operator/session", undefined, session)).data.operator, false);
    assert.equal((await request("POST", "/api/recipes/generate", {}, session)).status, 403, "not an operator");
    assert.equal((await request("POST", "/api/recipes/generate", {}, op)).status, 503, "operator passes every gate; AI is off here");
    assert.equal((await request("PUT", "/api/week-plan", { ...plan, locked: false }, op)).status, 204);
    assert.equal((await request("GET", "/api/week-plan?week=2026-11-16", undefined, op)).data.locked, false, "own owner, not the shared operator");
    assert.equal((await request("GET", "/api/week-plan?week=2026-11-16", undefined, session)).data.locked, true);

    // Sign out ends that session only.
    assert.equal((await request("POST", "/api/auth/sign-out", undefined, session2)).status, 204);
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, session2)).data, { email: null });
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, session)).data, ann);

    // Expired sessions do not open anything.
    await pool.query("UPDATE account_sessions SET expires_at = now() - interval '1 second'");
    assert.deepEqual((await request("GET", "/api/auth/me", undefined, session)).data, { email: null });

    // Ten wrong passwords per email per 15 minutes; a successful sign-in clears the count (it used to count too).
    for (let i = 0; i < 9; i++) assert.equal((await signIn("ann@example.com", "not-the-pass")).status, 401);
    assert.equal((await signIn("ann@example.com", "secret-pass")).status, 200, "the 10th attempt is still allowed");
    for (let i = 0; i < 9; i++) await signIn("ann@example.com", "not-the-pass");
    assert.equal((await signIn("ann@example.com", "secret-pass")).status, 200, "the earlier success reset the count");
    for (let i = 0; i < 10; i++) await signIn("ann@example.com", "not-the-pass");
    assert.equal((await signIn("ann@example.com", "secret-pass")).status, 429, "ten wrong passwords lock the email");
    console.log("accounts db: ok");
  } finally {
    server.close();
    await pool.end();
  }
}
main().catch(error => { console.error(error); process.exit(1); });
