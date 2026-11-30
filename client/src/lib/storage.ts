import type { RecipeToolKey } from "./recipe-tools";
import type { RecipeCredit } from "@shared/recipe-credit";
import type { NutritionFields } from "@shared/recipe-nutrition";
import type { StepAnalysis } from "@shared/step-timing";
import type { IngredientPart } from "@shared/ingredient-parse";

export type Recipe = RecipeCredit & NutritionFields & {
  id: string;
  title: string;
  ingredients: string[];
  steps: string[];
  stepAnalysis?: StepAnalysis | null;
  ingredientParts?: IngredientPart[] | null;
  stepIngredients?: string[][] | null;
  createdAt: string;
  updatedAt: string;
  image?: string | null;
  sourceUrl?: string | null;
  cookTime?: number | null;
  prepTime?: number | null;
  servings?: string | null;
  tags?: string[] | null;
  equipment?: RecipeToolKey[];
  metadataEstimated?: boolean;
  developmentReadOnly?: boolean;
  creditEditable?: boolean;
};

export async function updateRecipeCredit(id: string, credit: RecipeCredit): Promise<Recipe> {
  const response = await fetch(`/api/development/recipe-credits/${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creditKind: credit.creditKind, creditName: credit.creditName || null }),
  });
  if (!response.ok) throw new Error("Unable to save recipe credit.");
  return response.json();
}

export async function fetchRecipes(): Promise<Recipe[]> {
  const res = await fetch("/api/recipes");
  if (!res.ok) throw new Error("Failed to fetch recipes");
  return res.json();
}

export async function fetchRecipe(id: string): Promise<Recipe> {
  const res = await fetch(`/api/recipes/${id}`);
  if (!res.ok) throw new Error("Recipe not found");
  return res.json();
}

export async function createRecipe(data: Omit<Recipe, "id" | "createdAt" | "updatedAt">, timedImport = false): Promise<Recipe> {
  const res = await fetch(timedImport ? "/api/import-recipe" : "/api/recipes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || "Failed to save recipe");
  }
  return res.json();
}

export async function updateRecipe(id: string, data: Partial<Recipe>): Promise<Recipe> {
  const res = await fetch(`/api/recipes/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error("Failed to update recipe");
  return res.json();
}

export async function deleteRecipe(id: string): Promise<void> {
  const res = await fetch(`/api/recipes/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("Failed to delete recipe");
}

/** made: from "I made it" (cooking sessions), last made first. */
export type MyRecipes = { liked: string[]; imported: string[]; made?: { recipeId: string; times: number; last: string }[] };
export const myRecipesKey = ["/api/my-recipes"];

export async function setRecipeLiked(id: string, liked: boolean): Promise<void> {
  const res = await fetch(`/api/recipe-likes/${encodeURIComponent(id)}`, {
    method: liked ? "PUT" : "DELETE", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  if (!res.ok) throw new Error("Failed to save like");
}
