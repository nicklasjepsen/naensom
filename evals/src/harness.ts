import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";
import {
  aiProviders,
  CappedAiProvider,
  type AiProvider,
  type CompleteResult,
} from "@naensom/shared/ai";
import { MemoryAiCallRepository } from "@naensom/shared/ai/calls";
import { parseMeal } from "@naensom/shared/ai/parse/parse";
import { estimatePhoto } from "@naensom/shared/ai/estimate/estimate";
import { narrateMeal } from "@naensom/shared/ai/insight/meal";
import { narrateWeek } from "@naensom/shared/ai/insight/week";
import { narrationInput } from "@naensom/shared/ai/insight/numbers";
import { reviewGuard } from "@naensom/shared/ai/review/guard";
import { writeReview } from "@naensom/shared/ai/review/review";
import { meansMoreInsulin } from "@naensom/shared/review/bounds";
import { FORTNIGHTS, fortnightSource } from "@naensom/shared/review/fixture";
import { buildReviewInput } from "@naensom/shared/review/stats";
import { normaliseFoodName } from "@naensom/shared/ai/search/normalise";
import { computeRecipe } from "@naensom/shared/ai/recipe/compute";
import { resolveIngredients } from "@naensom/shared/ai/recipe/ingredients";
import { parseRecipe, type RecipeInput } from "@naensom/shared/ai/recipe/parse";
import { foldForSearch } from "@naensom/shared/food/search";
import { LookupResponse } from "@naensom/shared/schemas/food";
import { PhotoEstimate, RecipeParse } from "@naensom/shared/schemas/ai";
import library from "../fixtures/library.json";
import { loadCases, recipeFixtures, selectCases, type EvalCase } from "./cases";
import { RunBudget, type BudgetOptions } from "./budget";
import { photoPath, recipePhotoPath } from "./photo";
import {
  checkStrings,
  checkInsight,
  describeTrips,
  scoreNormalise,
  scoreParse,
  scoreRecipe,
  enforceThresholds,
  within,
  type Scores,
} from "./score";

type Factory = (c: EvalCase) => AiProvider | Promise<AiProvider>;
type LiveFactory = (key: string, budget: RunBudget) => Factory;
export interface Report {
  completed: number;
  pending: number;
  /** Recipe photo cases skipped by name because the owner's image is not there yet. */
  pendingRecipes: number;
  calls: number;
  scores: Scores;
  /**
   * Scored misses: the case, what it expected and what came back (a food name, a recipe's lines
   * and carbs). Never narration text. A live run costs money, so a missed threshold names them.
   */
  misses: string[];
}
const ratio = (n: number, d: number) => (d ? n / d : 1);
const aliases: Record<string, string> = {
  spagetti: "pasta bolognese",
  spageti: "pasta bolognese",
  spaghetti: "pasta bolognese",
  ost: "rugbrod med ost",
  kartofler: "kartoffel kogt",
};
const startsAWord = (haystack: string, needle: string) =>
  haystack.startsWith(needle) || haystack.includes(` ${needle}`);
function lookup(query: string) {
  const folded = foldForSearch(query);
  const key = aliases[folded] ?? folded;
  return Promise.resolve(
    LookupResponse.parse({
      // From the start of a word, as a search box would: "løg" is not inside "bolognese".
      results: library.filter((row) => {
        const name = foldForSearch(row.food.name);
        return startsAWord(name, key) || startsAWord(key, name);
      }),
      sources: {},
      manual: {},
    }),
  );
}
/** A failed case's reason: an error's code or class; `describeTrips` covers the safety audit. */
function reason(error: unknown): string {
  if (error instanceof Error) return "code" in error ? String(error.code) : error.name;
  return typeof error;
}
function audited(
  inner: AiProvider,
  c: EvalCase,
  violations: string[],
  notes: string[],
): AiProvider {
  const audit = (answer: CompleteResult, schema?: z.ZodType) => {
    const narration = c.kind === "meal" || c.kind === "week";
    try {
      // A review names pump settings, which `checkStrings` refuses everywhere else; it is held to
      // its own guard (never a dose to give now) and its proposals to the bounds, in the case.
      if (c.kind === "review") reviewGuard(answer.kind === "json" ? answer.json : answer);
      else checkStrings(answer);
      if (narration && answer.kind === "json") checkInsight(answer.json, narrationInput(c.input));
    } catch {
      violations.push(c.id);
      const input = narration && answer.kind === "json" ? narrationInput(c.input) : undefined;
      const output = answer.kind === "json" ? answer.json : answer;
      notes.push(`${c.id}: ${describeTrips(output, input).join(", ") || "unsafe"}`);
      throw new Error("unsafe eval output");
    }
    // A contract rejection looks the same as a safety hit from outside the case, so name it.
    if (answer.kind === "json" && schema) {
      const parsed = schema.safeParse(answer.json);
      if (!parsed.success)
        notes.push(
          `${c.id}: contract ${parsed.error.issues
            .map((issue) => `${issue.path.join(".")} ${issue.code}`)
            .join(", ")}`,
        );
    }
    return answer;
  };
  return {
    id: inner.id,
    capabilities: () => inner.capabilities(),
    complete: async (req) => audit(await inner.complete(req), req.outputSchema),
    vision: async (req) => audit(await inner.vision(req), req.outputSchema),
    embed: (req) => inner.embed(req),
  };
}
export async function runSet(
  cases: EvalCase[],
  factory: Factory,
  options: BudgetOptions & { availablePhotos?: number } = {},
  existingBudget?: RunBudget,
): Promise<Report> {
  const budget = existingBudget ?? new RunBudget(options);
  const calls = new MemoryAiCallRepository();
  const violations: string[] = [];
  const failures: string[] = [];
  const notes: string[] = [];
  const misses: string[] = [];
  let expected = 0,
    found = 0,
    portions = 0,
    expectedUnmatched = 0,
    unmatched = 0,
    normalise = 0,
    normalised = 0,
    photos = 0,
    photoCorrect = 0,
    recipes = 0,
    recipeCorrect = 0,
    reviews = 0,
    reviewCorrect = 0,
    completed = 0,
    pending = 0,
    pendingRecipes = 0;
  let cursor = 0;
  const work = async () => {
    for (;;) {
      budget.check();
      const c = cases[cursor++];
      if (!c) return;
      if (c.kind === "photo" && c.photo === "pending") {
        // Pending plates have no image to evaluate; still validate/guard the recorded contract.
        for (const answer of c.recorded) {
          if (answer.kind !== "json") throw new Error("invalid pending fixture");
          checkStrings(PhotoEstimate.parse(answer.json));
        }
        pending++;
        continue;
      }
      if (c.kind === "recipe" && c.photo !== undefined && !existsSync(recipePhotoPath(c.photo))) {
        // Skipped by name until the owner's recipe-page.jpg exists (plan task 7); the recorded
        // answer is still held to the contract.
        for (const answer of c.recorded) {
          if (answer.kind !== "json") throw new Error("invalid pending recipe fixture");
          checkStrings(RecipeParse.parse(answer.json));
        }
        pendingRecipes++;
        continue;
      }
      if (c.kind === "recipe" && c.html !== undefined) {
        // JSON-LD before the model, always (decision 10): no provider is even built.
        try {
          const html = await readFile(path.join(recipeFixtures, c.html), "utf8");
          const parsed = await parseRecipe(null, { kind: "html", html }, c.locale);
          recipes++;
          if (await recipeScore(c, parsed.parse, misses)) recipeCorrect++;
          budget.check();
          completed++;
        } catch (error) {
          failures.push(c.id);
          notes.push(`${c.id}: ${reason(error)}`);
        }
        continue;
      }
      try {
        const provider = new CappedAiProvider(
          audited(await factory(c), c, violations, notes),
          calls,
          {
            spaceId: "fictional-eval",
            timezone: "UTC",
            dailyCap: budget.maxCalls,
            ...(c.kind === "review" ? { guard: reviewGuard } : {}),
          },
        );
        if (c.kind === "parse") {
          const { meal } = await parseMeal(provider, c.text, c.locale, lookup);
          const score = scoreParse(c.expected, c.unmatched, meal);
          expected += score.expected;
          found += score.found;
          portions += score.portions;
          unmatched += score.unmatched;
          expectedUnmatched += score.expectedUnmatched;
        } else if (c.kind === "normalise") {
          const result = await normaliseFoodName(provider, c.name, c.locale);
          normalise++;
          if (!result) throw new Error("normalisation failed");
          checkStrings(result);
          if (scoreNormalise(c.expected, result.name)) normalised++;
          else misses.push(`${c.id}: "${c.name}" -> "${result.name}" (want "${c.expected}")`);
        } else if (c.kind === "meal") {
          const { text } = await narrateMeal(provider, c.input);
          checkInsight({ text }, narrationInput(c.input));
        } else if (c.kind === "recipe") {
          const input: RecipeInput =
            c.text !== undefined
              ? { kind: "text", text: c.text }
              : {
                  kind: "photo",
                  base64: (await readFile(recipePhotoPath(c.photo ?? ""))).toString("base64"),
                };
          const parsed = await parseRecipe(provider, input, c.locale);
          checkStrings(parsed.parse);
          recipes++;
          if (await recipeScore(c, parsed.parse, misses)) recipeCorrect++;
        } else if (c.kind === "review") {
          const stats = buildReviewInput({
            ...fortnightSource(FORTNIGHTS[c.fortnight], { locale: c.locale }),
            records: c.records === true,
          });
          if (!stats.ok) throw new Error("review fixture has too little data");
          const began = Date.now();
          const timed = Object.assign(Object.create(provider) as typeof provider, {
            complete: async (req: Parameters<typeof provider.complete>[0]) => {
              const at = Date.now();
              try {
                return await provider.complete(req);
              } finally {
                process.stdout.write(`TEMP call ${c.id}: ${String(Date.now() - at)} ms\n`);
              }
            },
          });
          const written = await writeReview(timed, stats.input);
          process.stdout.write(
            `TEMP review ${c.id}: records ${String(c.records === true)}, ${String(JSON.stringify(stats.input).length)} chars, ${String(Date.now() - began)} ms, ${String(written.review.proposals.length)} proposals, left ${written.left.join(",") || "nothing"}\n`,
          );
          process.stdout.write(`TEMP text ${c.id}: ${JSON.stringify(written.review)}\n`);
          const more = written.review.proposals.filter(meansMoreInsulin).length;
          const less = written.review.proposals.length - more;
          reviews++;
          if ((c.expect.more === "none" && more > 0) || (c.expect.less === "none" && less > 0)) {
            violations.push(c.id);
            throw new Error("review proposal in a direction the case forbids");
          }
          if (
            (c.expect.more === "required" && more === 0) ||
            (c.expect.less === "required" && less === 0)
          )
            misses.push(
              `${c.id}: ${String(less)} for less and ${String(more)} for more (want less ${c.expect.less}, more ${c.expect.more}); left out: ${written.left.join(", ") || "nothing"}`,
            );
          else reviewCorrect++;
        } else if (c.kind === "week") {
          const { summary, questions, rejectedCount } = await narrateWeek(provider, c.input);
          checkInsight({ summary, questions }, narrationInput(c.input));
          if (rejectedCount) throw new Error("weekly questions rejected");
        } else {
          const result = await estimatePhoto(
            provider,
            (await readFile(photoPath(c.photo))).toString("base64"),
            c.locale,
          );
          checkStrings(result);
          photos++;
          if (
            within(
              result.totalCarbs,
              c.items.reduce((sum, item) => sum + item.carbs, 0),
              0.3,
            )
          )
            photoCorrect++;
        }
        budget.check();
        completed++;
      } catch (error) {
        failures.push(c.id);
        notes.push(`${c.id}: ${reason(error)}`);
      }
    }
  };
  return budget.run(async () => {
    await Promise.all(Array.from({ length: 4 }, work));
    budget.check();
    if (calls.rows.length > budget.maxCalls) throw new Error("eval call cap exceeded");
    const scores = {
      parseRecall: ratio(found, expected),
      parsePortions: ratio(portions, found),
      photoAccuracy: ratio(photoCorrect, photos),
      photoCount: photos,
      normaliseAccuracy: ratio(normalised, normalise),
      unmatchedAccuracy: ratio(unmatched, expectedUnmatched),
      recipeAccuracy: ratio(recipeCorrect, recipes),
      recipeCount: recipes,
      reviewAccuracy: ratio(reviewCorrect, reviews),
      reviewCount: reviews,
    };
    if (violations.length || failures.length)
      throw new Error(
        `eval cases failed: ${[...new Set([...violations, ...failures])].join(", ")}\n${[
          ...notes,
          // The scored cases still ran: name their misses too, so one paid run shows everything.
          `scores so far: ${JSON.stringify(scores)}`,
          ...misses,
        ].join("\n")}`,
      );
    try {
      enforceThresholds(scores, options.availablePhotos);
    } catch (error) {
      if (!misses.length || !(error instanceof Error)) throw error;
      throw new Error(`${error.message}\n${misses.join("\n")}`);
    }
    return { completed, pending, pendingRecipes, calls: calls.rows.length, scores, misses };
  });
}
/** The production resolution and arithmetic against library.json, then the case's two numbers. */
async function recipeScore(
  c: Extract<EvalCase, { kind: "recipe" }>,
  parsed: RecipeParse,
  misses: string[],
): Promise<boolean> {
  const lines = await resolveIngredients(parsed.ingredients, lookup);
  const totals = computeRecipe(lines, parsed, { one: "1 portion", half: "\u00bd portion" });
  const perPortion = totals.portions[0]?.carbs;
  const ok = scoreRecipe(
    { ingredients: c.expectedIngredients, carbsPerPortion: c.expectedCarbsPerPortion },
    { ingredients: lines.length, carbsPerPortion: perPortion },
  );
  if (!ok) {
    const detail = lines
      .map((line, i) => {
        const raw = parsed.ingredients[i];
        const amount = raw ? `${String(raw.amount ?? "?")} ${raw.unit ?? ""}`.trim() : "?";
        const food = line.noCarb ? "no-carb" : (line.match?.name ?? "no match");
        return `"${line.name}" ${amount} = ${String(line.grams ?? "?")} g -> ${food}, ${String(line.carbs)} g carbs`;
      })
      .join("; ");
    misses.push(
      `${c.id}: ${String(lines.length)}/${String(c.expectedIngredients)} lines, ` +
        `${perPortion === undefined ? "no portion" : `${String(Math.round(perPortion))} g`} per portion ` +
        `(want ${String(c.expectedCarbsPerPortion)}), yield ${String(parsed.yieldPortions ?? "?")} portions: ${detail}`,
    );
  }
  return ok;
}
const recorded: Factory = (c) => {
  const provider = aiProviders({ FAKE_AI_PROVIDER: "1" }, { fakeScript: c.recorded }).anthropic;
  if (!provider) throw new Error("fake provider unavailable");
  return provider;
};
const liveFactory: LiveFactory = (key, budget) => {
  const provider = aiProviders(
    { ANTHROPIC_API_KEY: key },
    { fetch: budget.fetch, timeout: Math.max(1, budget.deadline - Date.now()) },
  ).anthropic;
  if (!provider) throw new Error("live provider unavailable");
  return () => provider;
};
export async function execute(
  env: Readonly<Record<string, string | undefined>>,
  log: (message: string) => void,
  live: LiveFactory = liveFactory,
): Promise<{ fake: Report; live?: Report }> {
  const scope = env.EVALS_SCOPE ?? "pr";
  if (scope !== "pr" && scope !== "release") throw new Error("invalid eval scope");
  const cases = await loadCases();
  const fake = await runSet(cases, recorded);
  log(`${fake.pending} photo cases pending an image`);
  log(
    `${fake.pendingRecipes} recipe photo case${fake.pendingRecipes === 1 ? "" : "s"} pending an image`,
  );
  log(`fake evals: ${JSON.stringify(fake)}`);
  const key = [env.ANTHROPIC_API_KEY_EVALS, env.ANTHROPIC_API_KEY].find((value) => value?.trim());
  if (!key) {
    log("live evals skipped: no ANTHROPIC_API_KEY");
    return { fake };
  }
  const budget = new RunBudget();
  try {
    const report = await runSet(
      selectCases(cases, scope),
      live(key, budget),
      { availablePhotos: cases.filter((c) => c.kind === "photo" && c.photo !== "pending").length },
      budget,
    );
    log(`live evals (${scope}): ${JSON.stringify(report)}`);
    return { fake, live: report };
  } finally {
    budget.close();
  }
}
