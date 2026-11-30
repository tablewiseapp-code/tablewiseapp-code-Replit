# TableWise — Architecture

> Source of truth for how the system is built. Product meaning and vocabulary live in [docs/PRODUCT.md](docs/PRODUCT.md).
> Last reviewed: 2026-11-29. Feature-level detail lives in the other files under `docs/`.

## System in one paragraph

One Node.js process serves both a REST API and a React single-page app on port 5000. Data lives in Postgres 16 through Drizzle ORM. A visitor's private data belongs to an **owner**: an anonymous cookie for a guest, or the owner kept by an email and password **account**. A single **operator** token unlocks admin actions. All AI calls go to OpenAI and are gated by environment flags.

## Stack

| Layer | Choice |
|---|---|
| Client | React 19, Vite 7, Tailwind 4, shadcn/Radix UI, wouter (routing), TanStack Query (server state) |
| Server | Express 4, TypeScript, ESM |
| Data | Postgres 16, Drizzle ORM, Zod validation |
| AI | OpenAI SDK |
| Build | `script/build.ts`: Vite for the client, esbuild for the server → `dist/index.cjs` |
| Local | `compose.yaml`: `postgres:16` seeded from `db/init/tablewise.sql.gz`, plus a `node:20` app container |
| Production | Replit deployment (Cloud Run target) built from `main`; see `.replit` |

## Layout

```
client/src/
  App.tsx              routes
  pages/               one file per route
  components/          feature components; components/ui is shadcn; components/layout/app-nav.tsx is the only nav
  hooks/               React hooks
  lib/                 pure logic (filters, grocery engine, i18n, storage, copy dictionaries)
server/
  index.ts             entry point
  routes.ts            every API route
  security.ts          operator sessions, owner cookie, access gates, rate limits, AI budget
  storage.ts           data access (Drizzle)
  request-schemas.ts   Zod schemas for request bodies
  accounts.ts          sign in, sign out, sessions; sets the request's owner for a signed-in account
  recipe-*.ts, cooking-history.ts, grocery-extras.ts, home-tasks.ts, week-plans.ts (also household settings), shared-grocery.ts, pilot-analytics.ts   feature logic
shared/                types and schemas used by both sides; schema.ts is the database schema
migrations/            reviewed SQL, applied by hand
db/init/               seed dump for the local Docker database
script/                build, seed, import and all test-* scripts
docs/                  product definition and per-feature notes
```

## Routes

| Route | Page | Purpose |
|---|---|---|
| (first visit) | `pages/sign-in.tsx` | shown in place of any page until the person signs in or picks "Continue as guest" (remembered in `localStorage` `tablewise_guest_v1`); never on `/shared/:token` |
| `/` | `pages/home.tsx` | Home: today's meals (or example dishes, `exampleDishes` in `lib/find-my-dish.ts`), Find my dish (`components/find-my-dish.tsx`) and collapsed Home Tasks |
| `/plan` | redirect | → `/meals` |
| `/home-tasks` | `pages/home-tasks.tsx` | Home Tasks |
| `/meals` | `pages/weekly-meals.tsx` | the Week as a cooking plan ([docs/cooking-plan.md](docs/cooking-plan.md); `?week=Monday` for another week; the nav links to `?plan`, which is ignored); `?browse` is the recipe browser with filters and Food deals |
| `/recipes` | `pages/recipe-list.tsx` | catalog grid |
| `/personalize` | `pages/personalize.tsx` | Personalize my recipes: requirements, favorite cuisines, cooking preferences on a draft; `?from=` is where Save and Cancel return |
| `/recipe/:id` | `pages/recipe-detail.tsx` | recipe, cooking mode, cooking history; `?suggest` (the old Cook now; no button opens it since 2026-11-22, when Cook now became Find my dish) adds "Show another", "Personalize", a temporary `&max=15|30` and the proteins asked for (`&have=`, `&must=` for Must include; `readCookNow` in `hooks/use-cook-now.ts`), `?cook` opens Zen mode |
| `/import` | `pages/import-recipe.tsx` | typed or dictated recipe (signed-in accounts; guests see it with saving disabled) |
| `/my-ideas` | `pages/my-ideas.tsx` | AI recipe ideas |
| `/grocery-list` | `components/grocery-list/grocery-list-screen.tsx` | grocery list; `?add` opens the add-item form; `?week=Monday` builds it from that week's plan (read and saved on the server); `?stores` opens My stores |
| `/shared/:token` | `pages/shared-grocery.tsx` | a grocery list opened from a share link |
| `/settings` | `pages/basic-settings.tsx` | Basic Settings |
| `/household` | `pages/household.tsx` | Your household, the guided setup (four questions, then screen 5, `?step=5`); launch always goes Home (2026-11-22); `?ask=people,restrictions,kitchen&then=<path or cook>` asks only missing answers (`missingAnswers` in `basic-settings.ts`, `askURL` in `hooks/use-cook-now.ts`) and resumes |
| `/join/:token` | `pages/join-household.tsx` | an invite link to a household (Household members); a guest signs in first and returns here |
| `/operator` | server-rendered in `server/security.ts` | operator sign-in |

## Data

Tables are defined in `shared/schema.ts`.

| Table | Purpose | Scope |
|---|---|---|
| `recipes` | catalog; `ingredient_parts` holds parsed quantity/unit per ingredient line for manually imported recipes (NULL for older ones); `step_ingredients` holds one list per step of the ingredient lines that step uses (`[]` = none, NULL = no data; dropped when steps change without it); `language` is the language it was written in (NULL before 2026-11-20) | global, shared by all visitors |
| `recipe_translations` | a recipe's title, ingredient names and steps in one reading language (`en`, `ru`, `he`), in the original's order; quantity and unit stay in `ingredient_parts`; `translated_by` `ai` or `person`. Read by `GET /api/recipes/translations/:lang` and shown by `client/src/lib/recipe-translation.ts` (cards, recipe page, cooking mode); written only by the backfill `script/translate-recipes.ts`; `script/sample-recipe-translations.sql` loads two Spanish examples | global |
| `recipe_nutrition` | cached nutrition | global |
| `recipe_generations` | AI drafts and their status | per owner |
| `cooking_sessions` | "I made it", rating, notes | per owner |
| `cooking_photos` | JPEG and thumbnail as `bytea` | per owner |
| `household_products` | seeded household product suggestions, translated names and aliases | global |
| `grocery_extras` | products a person added by hand, with an optional category and resized JPEG reference photo | per owner |
| `grocery_item_photos` | reference pictures on any grocery row, including recipe ingredients; a null image hides a legacy extra picture | per owner |
| `grocery_shopping_items` | grocery item exclusions and quantity-specific CAD price estimates | per owner |
| `grocery_notes` | a note on an item of the owner's own grocery list | per owner |
| `shared_grocery_lists` | a share link: a saved copy of a grocery list, its token and role; deleted after 30 days | per owner, readable by link |
| `shared_grocery_items` | the items of a shared copy (text, ticked, note) | per shared list |
| `recipe_sources` | where an imported recipe came from (YouTube link, video id, status `mock` until real extraction exists); one per recipe, one per owner and video | per owner (operator-only writes, like recipes) |
| `home_tasks` | Home tasks: name, due date (calendar date), priority, optional resized JPEG photo, completed and created times, `origin` (`home` or `home-tasks`, written once; NULL = unknown), and the timer: `timer_started_at` (NULL = not running) and `time_spent_seconds` (finished intervals; NULL = never started; rules in `shared/home-tasks.ts`; migration 0024), and `plan_item` for a prep task made by approving the Week (`<week>/<dish>/<recipe>/<n>`, `client/src/lib/recipe-prep.ts`; origin `week`; migration 0025); id is client-generated so Undo after Delete restores the same task | per owner |
| `household_tasks` | seeded suggested task names in three languages | global |
| `household_settings` | Basic Settings, Your household, My stores (`shopping.stores`: store id and methods; the catalog and its logos are `client/src/lib/grocery-stores.ts` and `client/public/store-logos/`) the Week's time per cooking day (`setup.timeBudget`: weekly default and per-weekday overrides; null = never chosen) Home Tasks' Music link (`musicLink`, https only), daily nutrition goals (`nutritionGoals`; day totals in `client/src/lib/day-nutrition.ts`) and Recipe View (`recipeView`; settings saved before it read the Week's old browser switch `tablewise:nutrition-details:v1` once) as one JSON document, sanitized by the client (`client/src/lib/basic-settings.ts`); `GET`/`PUT /api/household-settings` | per owner |
| `week_plans` | the Week: `week_start` (Monday), the browser's picked recipe ids, the dishes in `plan_assignments` (`Batch[]` from `shared/cooking-plan.ts`: recipe, cooking date, serving dates with adults/kids or servings, optional yield; a dish added by name has `recipeId` "" and `name`, 2026-11-29), the dishes as last approved in `approved_batches` (NULL = never; Groceries use these; migration 0022), `locked` (the two are equal) and `proposed` (the draft was made) and `on_hand` (Cook with what I have: proteins on hand with optional amounts, the grocery rows confirmed as covered, and Minimize groceries; NULL = none; migration 0023; `client/src/lib/on-hand.ts`); one row per owner and week, replaced whole on each save (`GET /api/week-plan?week=`, `PUT /api/week-plan` with `batches` and `approved`). Rows saved with Breakfast/Lunch/Dinner slots are converted when read (`fromLegacy`) | per owner |
| `recipe_marks` | recipes an owner liked or imported (`kind` `liked` or `imported`); `GET /api/my-recipes` (also `made`: each recipe with an "I made it", its count and last date, from `cooking_sessions`), `PUT`/`DELETE /api/recipe-likes/:id` | per owner |
| `accounts` | email (lowercase, unique), scrypt `password_hash` (nullable, for a future Google-only account), the `owner_id` every owner-scoped table uses, optional `display_name` and `photo` (resized JPEG data URL) with a `photo_version` for its cacheable link, and `household_owner_id`: the household joined (NULL = its own; migration 0026) | per account |
| `household_invites` | invite links: SHA-256 of the token, the household (creator's owner), who made it, expiry (7 days); deleted when used (migration 0026) | per household |
| `grocery_progress` | Groceries' ticked items (the keys of `client/src/lib/grocery-progress.ts`), one set per owner; `PATCH /api/grocery-progress` adds and removes keys so toggles merge (migration 0026) | per owner (household) |
| `account_sessions` | SHA-256 of a session cookie, its account and expiry (30 days) | per account |
| `pilot_events` | funnel events | per anonymous pilot ID |
| `users` | unused leftover | — |

The Week is stored in `week_plans`, one row per calendar week. The browser keeps a synchronous copy of the current week only in `localStorage` (`weeklyMealsState` with its `weekStart`; the older `week_locked_v1` flag is read once to convert a slot plan, then removed): `App.tsx` loads the server copy before rendering pages (a browser plan with no server copy is uploaded once if it is this week's or predates dated weeks; an earlier week's copy is cleared), and every change is written through by `pushWeekPlan` in `client/src/lib/meal-plan.ts`. Other weeks are read and written on the server only (`fetchWeek`, `saveWeek`). The draft is `proposeCookingPlan` in `client/src/lib/week-suggestions.ts`, run once per week by the Week page (its `prefer` option is `preferOnHand` when the Week has proteins on hand); dish edits are the pure helpers in `meal-plan.ts`, and the servings math (`batchTotal`, `batchFactor`) is in `shared/cooking-plan.ts`, used by the Week, Home, the recipe page and Groceries. Basic Settings follow the same pattern: `household_settings`, a synchronous copy in `localStorage` (`tablewise_basic_settings`), loaded by `syncSettings` before pages render (the server copy wins unless the browser copy has a higher `rev`: changes made just before a reload) and written through by `pushSettings` (which resolves once the server has that copy). Groceries' ticked items (including recorded purchase quantities, which are keys) follow the same pattern since 2026-11-29: `syncGroceryProgress` before pages render (the server copy wins), and `saveGroceryPrefs` sends only the keys that changed. Browser `localStorage` alone still holds which grocery categories are open, My Ideas and planner filter state. This is legacy, not a pattern to copy.

## Identity and access

- **Owner:** random `tablewise_owner` HttpOnly cookie, one year. Only its SHA-256 is stored. Read it through the helpers in `server/security.ts`; never trust an owner ID from the request body.
- **Account:** `POST /api/auth/sign-in` (same-origin, budgeted, 10 wrong passwords per email per 15 minutes; a successful sign-in clears the count) finds the account by email or, for a new email, creates it with the guest's owner and drops the guest cookie. It sets a `tablewise_session` HttpOnly cookie; only its SHA-256 is stored. Middleware in `server/accounts.ts` puts the session's owner in `res.locals.accountOwner`, and `owner()` prefers it over the guest cookie, so feature routes need no change. `POST /api/auth/sign-out` ends that session; `GET /api/auth/me` returns the email (null for a guest), name and a versioned photo link (`GET /api/auth/photo?v=N`). `PUT /api/auth/profile` (same-origin, budgeted; a guest gets 401) changes the name or photo. On sign-in and sign-out the client drops the Week's and Basic Settings' browser copies and reloads, so nothing passes to the next person on a shared browser.
- **Household (Invite a user, 2026-11-29):** an account with `household_owner_id` set is a member of that owner's household. The session middleware sets `res.locals.accountOwner` to the household owner (so `owner()` and every household route — Week, Groceries, Home Tasks, Basic Settings, share links — need no change) and `res.locals.personalOwner` to the account's own owner; `personalOwner()` in `server/security.ts` is used by the personal routes: recipe marks (`/api/my-recipes`, `/api/recipe-likes`, the "imported" mark), cooking sessions and photos, AI drafts and YouTube import. Routes in `server/households.ts`: `GET /api/household`, `POST /api/household/invites` (creator only), `POST /api/household/join` (moves the joiner's `home_tasks` to the household), `POST /api/household/leave`, `DELETE /api/household/members/:id` (creator only); writes are same-origin and budgeted. Joining or leaving reloads through `switchPerson`, which drops the browser copies.
- **Google sign-in (not built):** add a `google_sub` column and two routes, one redirecting to Google and one callback that verifies the ID token, finds or creates the account by verified email, then starts a session the same way. The callback is a cross-site redirect, so the session cookie would need `SameSite=Lax`.
- **Operator:** shared token in `TABLEWISE_OPERATOR_TOKEN`. Sessions are in memory, last one hour, and are lost on restart. An account whose email is in `TABLEWISE_OPERATOR_EMAILS` is also the operator while signed in (2026-11-20); its data stays under its own owner, not the shared "operator" owner. The account session is resolved before the security gate (`useAccounts` in `server/security.ts`). Emails are not verified, so create that account before setting the variable.
- **Anyone may:** read the catalog, plan, keep their own Basic Settings (`PUT /api/household-settings`, same-origin), use groceries and cooking mode, record their own cooking history, keep their own Home tasks (`PUT`/`DELETE /api/home-tasks/:id`, same-origin) and Week plan (`PUT /api/week-plan`, same-origin; the Week page asks a guest to sign in before planning, `useGuest` in `client/src/lib/account-copy.ts`, but the route does not check it), and like a recipe (`PUT`/`DELETE /api/recipe-likes/:id`, same-origin).
- **Signed-in account (or operator) only:** save a typed or pasted recipe (`POST /api/import-recipe`, same-origin, 10 a minute and 200 a day across all visitors; a guest gets 401). The import is recorded in `recipe_marks` for "Imported by me".
- **Share link:** a grocery share link carries a role, `view` < `add` (tick, add items, notes) < `edit` (change and remove items). The owner who made it can also change the role and turn the link off. `server/routes.ts` checks the role on every request (`shared/grocery-access.ts`).
- **Operator only:** YouTube import, edit and delete recipes; read the analytics summary.

## Environment flags

Names only. Never print or commit values. Production secrets are set in the Replit deployment, separately from `.env.local`, and need a redeploy to take effect.

| Variable | Effect |
|---|---|
| `DATABASE_URL` | Postgres connection |
| `TABLEWISE_OPERATOR_TOKEN` | enables operator sign-in |
| `TABLEWISE_OPERATOR_EMAILS` | comma-separated account emails; a signed-in account with one of them is the operator (AI included) and keeps its own owner |
| `TABLEWISE_PUBLIC_CATALOG_REVIEWED` | when not `true`, catalog reads return 503 |
| `TABLEWISE_AI_ENABLED` | when not `true`, AI routes return 503 |
| `TABLEWISE_PUBLIC_AI` | when `true`, anonymous visitors may use AI generation |
| `OPENAI_API_KEY` | OpenAI key |
| `TABLEWISE_RECIPE_MODEL` | overrides the recipe generation model |
| `TABLEWISE_ANALYTICS_ENABLED` | enables pilot event collection |
| `TABLEWISE_DEV_CURATED_CATALOG` | development catalog fixtures |

## AI

Every call goes through `getAI` in `server/routes.ts`. Uses: recipe generation (`server/recipe-generation.ts`), voice transcription and transcript-to-recipe (`server/routes.ts`), step timing (`server/recipe-analysis.ts`). Personalisation is rule-based and makes no AI call.

Spend is capped in `server/security.ts` (a global budget per minute, hour and day, plus a per-owner daily limit). The counters are in process memory. Any new AI route must go through the same gate and budget.

## Rules for changes

1. **Per-user data goes in Postgres**, scoped by owner. Do not add new `localStorage` stores for user data.
2. **Schema changes need a reviewed migration.** Add `migrations/000N_*.sql` with constraint names that match what drizzle-kit generates, apply it to the local Docker database, then run `sh script/db-dump.sh` to refresh `db/init/tablewise.sql.gz`. Also apply it to the Replit development database (`psql "$DATABASE_URL" -f migrations/000N_*.sql` in the Replit Shell) before publishing: Replit's publish makes the production schema match the development database, so a table or column missing there is dropped from production with its data. If the publish screen lists any DROP under "Development database changes detected", cancel it.
3. **Validate every request body** with a Zod schema in `server/request-schemas.ts`. A new recipe goes through `newRecipeInput` (a prep time is required; `storage.createRecipe` enforces it for every path).
4. **Every user-facing string goes through i18n** in English, Russian and Hebrew (`client/src/lib/i18n.tsx` or the feature's `*-copy.ts`). Check right-to-left layout.
5. **Use the design tokens** in `client/src/index.css`. No hardcoded hex colours.
6. **The app must work with AI off.** Hide or disable AI controls rather than letting them fail.
7. **Do not extend legacy code:** `pages/mvp-planner.tsx`, `pages/mvp-grocery.tsx`, `pages/main.tsx`, `server/replit_integrations/`, `client/replit_integrations/`, the `users` table.
8. **Do not add dependencies** for what the standard library, the platform or an installed package already does.

## Running and testing

- **Local:** `docker compose up`. `node_modules` exist only inside the app container, so run commands with `docker compose exec app …`.
- **Type check:** `npm run check`.
- **Validation:** `npm run validate` (type checks plus the main unit suites). It runs no browser (`*-browser`) or database (`*-db`) test; those run once after merging to local `main` (see AGENTS.md).
- **Tests:** `script/test-*` files using `node:assert`; browser tests drive headless Chrome. Each has an `npm run test:<name>` script. There is no CI, so run `validate` before merging.
- **Warning:** the app container runs `drizzle-kit push --force` on start. A schema that is out of step with the database can drop columns.

## Known technical limits

- Rate limits, the AI budget and operator sessions are per process and reset on restart.
- The API rate limit (3000 requests a minute) is shared across all visitors, not per visitor; at 120 it locked pilot users out (2026-11-21).
- `App.tsx` wraps the pages in an error boundary: a render error shows "Something went wrong on this page" with Reload instead of a blank page.
- `GET /api/recipes` returns the whole catalog; there is no pagination. Uploaded recipe photos are replaced in that list by a cacheable link, `/api/recipes/:id/image?v=<hash>`; `GET /api/recipes/:id` still returns the full image.
- The client ships as one bundle with no lazy-loaded routes.
- The server imports `client/src/lib/planner-filters`; shared logic belongs in `shared/`.
- Two migration files are numbered `0004`.
