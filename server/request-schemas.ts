import { z } from "zod";
import { batchProblem, isCalendarDate, mealSlots, shiftDate } from "../shared/cooking-plan";
import { creditKind, creditName, recipeCreditInput } from "../shared/recipe-credit";
import { analysisMatches, stepAnalysisSchema } from "../shared/step-timing";
import { ingredientPartSchema } from "../shared/ingredient-parse";
import { HOME_TASK_ORIGINS } from "../shared/home-tasks";

const line = z.string().trim().min(1).max(1000);
const safeURL = z.string().max(2048).url().refine(value => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}, "Use an HTTP(S) URL without credentials");

const recipeBase = z.object({
  title: z.string().trim().min(1).max(200),
  ingredients: z.array(line).min(1).max(100),
  steps: z.array(z.string().trim().min(1).max(2000)).min(1).max(100),
  stepAnalysis: stepAnalysisSchema.nullable().optional(),
  ingredientParts: z.array(ingredientPartSchema).max(100).nullable().optional(),
  stepIngredients: z.array(z.array(line).max(100)).max(100).nullable().optional(),
  image: safeURL.nullable().optional(),
  sourceUrl: safeURL.nullable().optional(),
  cookTime: z.number().int().min(0).max(10080).nullable().optional(),
  prepTime: z.number().int().min(0).max(10080).nullable().optional(),
  servings: z.string().trim().min(1).max(40).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).nullable().optional(),
}).strict();
export const recipeInput = recipeBase.extend({
  creditKind: creditKind.nullable().optional(), creditName,
}).superRefine((value, ctx) => {
  if (value.ingredientParts && value.ingredientParts.length !== value.ingredients.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ingredientParts"], message: "One part per ingredient line." });
  }
  if (value.stepIngredients && value.stepIngredients.length !== value.steps.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["stepIngredients"], message: "One ingredient list per step." });
  }
  if (value.stepAnalysis && !analysisMatches(value, value.stepAnalysis)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["stepAnalysis"], message: "Timing analysis is stale or incomplete." });
  }
  if (value.creditKind) {
    const parsed = recipeCreditInput.safeParse({ creditKind: value.creditKind, creditName: value.creditName });
    if (!parsed.success) parsed.error.issues.forEach(issue => ctx.addIssue(issue));
  } else if (value.creditName) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["creditKind"], message: "Choose Chef or Mine." });
  }
}).transform(value => value.creditKind ? {
  ...value, ...recipeCreditInput.parse({ creditKind: value.creditKind, creditName: value.creditName }),
} : value);
/** A recipe being saved: a prep time is required (0 is a value; missing is not), 2026-11-24. Older rows stay readable, and
 * a parsed recipe may lack it while it is still a preview to correct. */
export const newRecipeInput = recipeInput.refine(value => value.prepTime != null, { path: ["prepTime"], message: "Add the prep time in minutes." });
// Customer edits of an AI draft: content only. Tags, provenance and status are server-controlled.
export const draftEdit = recipeBase.pick({ title: true, ingredients: true, steps: true, prepTime: true, cookTime: true, servings: true })
  .extend({ description: z.string().trim().max(400).optional() }).partial().strict()
  .refine(value => Object.keys(value).length > 0);
// Attribution is changed atomically through its bounded, separate endpoint.
export const recipePatch = recipeBase.partial().refine(value => Object.keys(value).length > 0)
  .refine(value => !value.ingredientParts || value.ingredientParts.length === value.ingredients?.length, "Send parts with their ingredient lines.")
  .refine(value => !value.stepIngredients || value.stepIngredients.length === value.steps?.length, "Send step ingredients with their steps.");
export const readingLanguage = z.enum(["en", "ru", "he"]);
export const recipeId = z.string().min(1).max(150).regex(/^[a-zA-Z0-9:_-]+$/);
export const parseInput = z.object({
  transcript: z.string().trim().min(1).max(12000),
}).strict();
export const maxAudioBytes = 4 * 1024 * 1024;
export const audioInput = z.object({
  audio: z.string().min(4).max(Math.ceil(maxAudioBytes / 3) * 4)
    .refine(value => value.length % 4 === 0 &&
      Buffer.from(value, "base64").toString("base64") === value),
  mimeType: z.enum(["audio/webm", "audio/webm;codecs=opus", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/wav", "audio/ogg", "audio/ogg;codecs=opus"]).optional(),
  language: z.enum(["en", "ru", "he"]).optional(),
  verifyText: z.boolean().optional(),
}).strict().refine(value => Buffer.byteLength(value.audio, "base64") <= maxAudioBytes);

// My Cooking Experience. Photos arrive already resized by the browser, as canonical base64 JPEG.
export const cookingSessionId = z.string().uuid();
export const groceryExtraCreate = z.object({
  text: z.string().trim().min(1).max(80),
  image: z.string().max(280023).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/)
    .refine(value => { const data = value.slice(23); const bytes = Buffer.from(data, "base64");
      return bytes.length <= 210000 && bytes.toString("base64") === data && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    }).optional(),
}).strict();
export const groceryItemPhotoInput = z.object({
  key: z.string().min(1).max(12000).refine(value => value === value.toLowerCase() && value.trim().length > 0),
  image: groceryExtraCreate.shape.image.unwrap().nullable(),
}).strict();
// Home Tasks: one upsert body for create, edit, complete, move and restore. createdAt is kept only on first save.
export const homeTaskInput = z.object({
  name: z.string().trim().min(1).max(120),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value)).nullable(),
  priority: z.enum(["high", "normal", "low"]),
  image: groceryExtraCreate.shape.image.unwrap().nullable(),
  completedAt: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true }).optional(),
  origin: z.enum(HOME_TASK_ORIGINS).nullable().default(null),
  timerStartedAt: z.string().datetime({ offset: true }).nullable().default(null),
  timeSpentSeconds: z.number().int().min(0).max(100 * 365 * 86400).nullable().default(null),
  planItem: z.string().regex(/^\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_-]{1,64}\/[^/\s]{1,160}\/\d{1,2}$/).max(240).nullable().default(null),
}).strict();
// The Week: the whole cooking plan in one PUT (docs/cooking-plan.md). `approved` is what Groceries use.
/** A calendar week, named by its Monday ("2026-11-16"). */
export const weekStart = z.string().regex(/^20\d\d-\d\d-\d\d$/).refine(v => new Date(`${v}T12:00:00Z`).toISOString().startsWith(v) && new Date(`${v}T12:00:00Z`).getUTCDay() === 1);
const calendarDay = z.string().refine(isCalendarDate);
const half = z.number().positive().max(100).refine(n => Number.isInteger(n * 2));
const count = z.number().int().min(0).max(20);
const batch = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), recipeId: recipeId.or(z.literal("")), cookDate: calendarDay,
  serves: z.array(z.object({ date: calendarDay, adults: count.optional(), kids: count.optional(), servings: half.optional() }).strict()).min(1).max(14),
  yield: half.optional(), meal: z.enum(mealSlots).optional(),
  // A dish added by name has no recipe yet (recipeId ""); every other dish has a recipe and no name.
  name: z.string().trim().min(1).max(120).optional(),
}).strict().refine(b => batchProblem(b) === null).refine(b => (b.recipeId === "") === (b.name !== undefined));
const batches = z.array(batch).max(42).refine(list => new Set(list.map(b => b.id)).size === list.length);
// Cook with what I have (client/src/lib/on-hand.ts): proteins on hand, each with an optional amount and the grocery rows
// the person confirmed it covers.
const amount = z.object({ quantity: z.number().positive().max(1_000_000), unit: z.string().max(10).nullable() }).strict();
const onHand = z.object({ minimize: z.boolean(), items: z.array(z.object({
  name: z.string().trim().min(1).max(80), amount: amount.nullable(),
  covered: z.record(z.string().max(500), z.number().nonnegative().max(1_000_000).nullable()).optional(),
}).strict()).max(20) }).strict();
export const weekPlanInput = z.object({
  weekStart,
  proposed: z.boolean(),
  selectedIds: z.array(recipeId).max(12),
  batches,
  approved: batches.nullable(),
  onHand: onHand.nullable().optional(),
}).strict().refine(p => [...p.batches, ...(p.approved ?? [])].every(b => b.cookDate >= p.weekStart && b.cookDate <= shiftDate(p.weekStart, 6)));
// My Basic Settings: an opaque document the client sanitizes field by field. The server only checks its shape and size.
// ponytail: not field-validated here; it is read back only by its owner's own client, which sanitizes it.
export const householdSettingsInput = z.object({ version: z.literal(2), rev: z.number().int().min(0) }).passthrough()
  .refine(value => JSON.stringify(value).length <= 64_000);
export const cookingSessionCreate = z.object({ id: cookingSessionId, recipeId }).strict();
export const cookingSessionPatch = z.object({
  rating: z.number().int().min(1).max(5).nullable(),
  notes: z.string().max(4000).transform(value => value.trim() ? value : null).nullable(),
}).partial().strict().refine(value => Object.keys(value).length > 0);
export const maxCookingPhotoBytes = 1_500_000;
export const maxCookingThumbnailBytes = 200_000;
const jpeg = (maxBytes: number) => z.string().min(4).max(Math.ceil(maxBytes / 3) * 4)
  .refine(value => value.length % 4 === 0 && Buffer.from(value, "base64").toString("base64") === value)
  .transform(value => Buffer.from(value, "base64"))
  .refine(bytes => bytes.length <= maxBytes && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff);
export const cookingPhotoInput = z.object({
  image: jpeg(maxCookingPhotoBytes), thumbnail: jpeg(maxCookingThumbnailBytes),
}).strict();

// Grocery share links and per-item notes.
export const shareToken = z.string().regex(/^[a-f0-9]{64}$/);
export const shareRole = z.enum(["view", "add", "edit"]);
const groceryText = z.string().trim().min(1).max(300);
const groceryCategory = z.string().trim().min(1).max(40);
const groceryNote = z.string().trim().max(500).transform(value => value || null);
export const sharedListCreate = z.object({
  role: shareRole,
  items: z.array(z.object({
    category: groceryCategory, text: groceryText, recipes: z.string().trim().max(300).default(""),
    checked: z.boolean().default(false), note: groceryNote.nullable().default(null),
  }).strict()).min(1).max(300),
}).strict();
export const sharedListPatch = z.object({ role: shareRole }).strict();
export const sharedItemCreate = z.object({ category: groceryCategory, text: groceryText }).strict();
export const sharedItemPatch = z.object({ checked: z.boolean(), note: groceryNote.nullable(), text: groceryText })
  .partial().strict().refine(value => Object.keys(value).length > 0);
// The key is the list's own item key, so it is matched exactly (no trimming).
export const groceryNoteInput = z.object({ key: z.string().min(1).max(300), note: groceryNote }).strict();

export const groceryShoppingPatch = z.object({
  key: z.string().min(1).max(12000),
  skipped: z.boolean().optional(),
  price: z.object({ cents: z.number().int().min(0).max(10000000), text: z.string().min(1).max(12000) }).strict().optional(),
}).strict().refine(input => (input.skipped === undefined) !== (input.price === undefined));

export const bulkGroceryExtras = z.array(z.object({
  text: groceryExtraCreate.shape.text,
  category: z.enum(["Produce", "Meat & Poultry", "Seafood", "Dairy & Eggs", "Grains & Pasta",
    "Canned & Jarred", "Spices & Seasonings", "Other", "Manually Added"]),
  existingId: cookingSessionId.optional(),
}).strict()).min(1).max(50);

// Sign in. A new email creates the account with this password.
// Invite a user: the token from an invite link (/join/<token>).
export const householdJoin = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }).strict();
// Groceries' ticked items: keys to tick and untick (client/src/lib/grocery-progress.ts).
const progressKeys = z.array(z.string().min(1).max(400)).max(500);
export const groceryProgressPatch = z.object({ add: progressKeys, remove: progressKeys }).strict();
// Account profile: send only what changes; null clears it.
export const profileInput = z.object({
  name: z.string().trim().min(1).max(60).nullable().optional(),
  photo: groceryExtraCreate.shape.image.unwrap().nullable().optional(),
}).strict();
export const signInInput = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(200),
}).strict();
