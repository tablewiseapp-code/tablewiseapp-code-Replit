import type { Express, Response } from "express";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { accounts, groceryProgress, homeTasks, householdInvites } from "@shared/schema";
import { groceryProgressPatch, householdJoin } from "./request-schemas";
import type { SignedIn } from "./accounts";
import type { installPilotSecurity } from "./security";

type Database = Omit<typeof import("./db").db, "$client">;
type Security = ReturnType<typeof installPilotSecurity>;
export type Member = { id: string; email: string; name: string | null; creator: boolean };
export type JoinResult = "joined" | "invalid" | "own" | "in_household" | "has_members";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const inviteDays = 7;

/**
 * A household is the owner of its creator's account; members point at it with accounts.household_owner_id.
 * Week, Groceries, Home Tasks and Basic Settings follow that owner (server/accounts.ts); personal data does not.
 */
export type HouseholdStore = {
  members(householdOwnerId: string): Promise<Member[]>;
  /** True when other accounts have joined this owner's household. */
  hasMembers(ownerId: string): Promise<boolean>;
  invite(householdOwnerId: string, createdBy: string, tokenHash: string, expiresAt: Date): Promise<void>;
  join(account: SignedIn, tokenHash: string): Promise<JoinResult>;
  /** Back to the account's own household. False when it was not a member of this household. */
  leave(accountId: string, householdOwnerId: string): Promise<boolean>;
};

export function databaseHouseholdStore(connection?: Database): HouseholdStore {
  const database = async () => connection ?? (await import("./db")).db;
  return {
    async members(household) {
      const rows = await (await database()).select({ id: accounts.id, email: accounts.email, name: accounts.displayName, ownerId: accounts.ownerId })
        .from(accounts).where(or(eq(accounts.householdOwnerId, household), and(eq(accounts.ownerId, household), isNull(accounts.householdOwnerId))))
        .orderBy(accounts.createdAt);
      return rows.map(({ ownerId, ...row }) => ({ ...row, creator: ownerId === household })).sort((a, b) => Number(b.creator) - Number(a.creator));
    },
    async hasMembers(ownerId) {
      const [row] = await (await database()).select({ id: accounts.id }).from(accounts).where(eq(accounts.householdOwnerId, ownerId)).limit(1);
      return Boolean(row);
    },
    async invite(householdOwnerId, createdBy, tokenHash, expiresAt) {
      await (await database()).insert(householdInvites).values({ tokenHash, householdOwnerId, createdBy, expiresAt });
    },
    async join(account, tokenHash) {
      return (await database()).transaction(async tx => {
        const [invite] = await tx.select().from(householdInvites)
          .where(and(eq(householdInvites.tokenHash, tokenHash), gt(householdInvites.expiresAt, new Date()))).for("update");
        if (!invite) return "invalid";
        if (invite.householdOwnerId === account.ownerId) return "own";
        if (account.householdOwnerId) return "in_household";
        const [member] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.householdOwnerId, account.ownerId)).limit(1);
        if (member) return "has_members";
        await tx.update(accounts).set({ householdOwnerId: invite.householdOwnerId }).where(eq(accounts.id, account.id));
        // Merge: the joiner's Home tasks join the household's. Their Week and Basic Settings stay on their own owner,
        // unseen while they are a member; the household's are used.
        await tx.update(homeTasks).set({ ownerId: invite.householdOwnerId }).where(eq(homeTasks.ownerId, account.ownerId));
        await tx.delete(householdInvites).where(eq(householdInvites.tokenHash, tokenHash));
        return "joined";
      });
    },
    async leave(accountId, householdOwnerId) {
      const rows = await (await database()).update(accounts).set({ householdOwnerId: null })
        .where(and(eq(accounts.id, accountId), eq(accounts.householdOwnerId, householdOwnerId))).returning({ id: accounts.id });
      return rows.length > 0;
    },
  };
}

/** Groceries' ticked items, one set per owner (the household's when joined). Toggles merge, so two shoppers keep both ticks. */
export type GroceryProgressStore = {
  get(ownerId: string): Promise<string[] | null>;
  patch(ownerId: string, add: string[], remove: string[]): Promise<void>;
};

export function databaseGroceryProgressStore(connection?: Database): GroceryProgressStore {
  const database = async () => connection ?? (await import("./db")).db;
  return {
    async get(ownerId) {
      const [row] = await (await database()).select({ checked: groceryProgress.checked }).from(groceryProgress).where(eq(groceryProgress.ownerId, ownerId));
      return row?.checked ?? null;
    },
    async patch(ownerId, add, remove) {
      const db = await database();
      await db.transaction(async tx => {
        await tx.insert(groceryProgress).values({ ownerId, checked: [] }).onConflictDoNothing();
        const [row] = await tx.select({ checked: groceryProgress.checked }).from(groceryProgress).where(eq(groceryProgress.ownerId, ownerId)).for("update");
        const next = new Set(row?.checked ?? []);
        for (const key of remove) next.delete(key);
        for (const key of add) next.add(key);
        // ponytail: keeps at most 2000 keys, oldest first out; stale keys of past weeks are never pruned otherwise.
        const checked = [...next].slice(-2000);
        await tx.update(groceryProgress).set({ checked, updatedAt: sql`now()` }).where(eq(groceryProgress.ownerId, ownerId));
      });
    },
  };
}

export function installHouseholds(app: Express, security: Security, store: HouseholdStore, progress: GroceryProgressStore, now = Date.now) {
  const signedIn = (res: Response) => res.locals.account as SignedIn | undefined;
  const failed = (res: Response, operation: string) => {
    console.error(`api_failure operation=${operation}`);
    res.status(500).json({ error: "failed" });
  };

  // The household's members, creator first. A guest has none.
  app.get("/api/household", async (_req, res) => {
    const account = signedIn(res);
    if (!account) return res.json({ members: [], you: null, creator: false });
    try {
      const household = account.householdOwnerId ?? account.ownerId;
      res.json({ members: await store.members(household), you: account.id, creator: !account.householdOwnerId });
    } catch { failed(res, "household_get"); }
  });

  // Only the creator invites. A link works once, for 7 days.
  app.post("/api/household/invites", async (_req, res) => {
    const account = signedIn(res);
    if (!account) return res.status(401).json({ error: "sign_in" });
    if (account.householdOwnerId) return res.status(403).json({ error: "creator_only" });
    const token = randomBytes(24).toString("base64url");
    try {
      await store.invite(account.ownerId, account.id, hash(token), new Date(now() + inviteDays * 86400_000));
      res.json({ token });
    } catch { failed(res, "household_invite"); }
  });

  app.post("/api/household/join", async (req, res) => {
    const account = signedIn(res);
    if (!account) return res.status(401).json({ error: "sign_in" });
    const input = householdJoin.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "invalid" });
    try {
      const result = await store.join(account, hash(input.data.token));
      if (result === "joined") return res.status(204).end();
      res.status(result === "invalid" ? 404 : 409).json({ error: result });
    } catch { failed(res, "household_join"); }
  });

  // A member leaves; their own Week and Basic Settings come back. Tasks merged in stay with the household.
  app.post("/api/household/leave", async (_req, res) => {
    const account = signedIn(res);
    if (!account) return res.status(401).json({ error: "sign_in" });
    if (!account.householdOwnerId) return res.status(409).json({ error: "creator" });
    try { await store.leave(account.id, account.householdOwnerId); res.status(204).end(); }
    catch { failed(res, "household_leave"); }
  });

  // The creator removes a member.
  app.delete("/api/household/members/:id", async (req, res) => {
    const account = signedIn(res);
    if (!account) return res.status(401).json({ error: "sign_in" });
    if (account.householdOwnerId) return res.status(403).json({ error: "creator_only" });
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.status(400).json({ error: "invalid" });
    try {
      if (!await store.leave(req.params.id, account.ownerId)) return res.status(404).json({ error: "not_found" });
      res.status(204).end();
    } catch { failed(res, "household_remove"); }
  });

  app.get("/api/grocery-progress", async (req, res) => {
    const owner = security.owner(req, res, false);
    try { res.json(owner ? await progress.get(owner) : null); }
    catch { failed(res, "grocery_progress_get"); }
  });
  app.patch("/api/grocery-progress", async (req, res) => {
    const input = groceryProgressPatch.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "invalid" });
    const owner = security.owner(req, res, true)!;
    try { await progress.patch(owner, input.data.add, input.data.remove); res.status(204).end(); }
    catch { failed(res, "grocery_progress_patch"); }
  });
}
