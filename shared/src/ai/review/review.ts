import { checkProposals, type DropRule } from "../../review/bounds";
import { HttpError } from "../../schemas/api";
import {
  type LiveReview,
  ReviewAnswer,
  ReviewInput,
  type ReviewProposal,
} from "../../schemas/review";
import type { AiProvider } from "../types";
import { findReviewTextTrip, reviewNumerals, type ReviewTextTrip } from "./guard";
import { reviewPrompt } from "./prompt";

/** What `writeReview` answers: the review without its time, and what was left out of it and why. */
export interface WrittenReview {
  review: Omit<LiveReview, "madeAt">;
  model: string;
  /** One entry for each proposal or sentence that was not shown; rules only, never the text. */
  left: (DropRule | ReviewTextTrip)[];
}

/**
 * Asks the model for a review of `raw` and keeps only what holds (plan
 * 2026-12-14-ios-advisory-review §4): a sentence with a word of instruction, an amount of units or
 * a number that is not in the input is left out; a proposal is checked against the bounds
 * (`checkProposals`) and its reason against the same text rules; no sentence may speak of
 * changing a setting (a proposal's own fields say its change), and none outside a proposal may
 * use a value from a proposal that was dropped. When the first answer loses
 * anything to the text rules, the model is asked once more, with the rules repeated; the second
 * answer stands as checked. A review with no sentence left is refused.
 *
 * `retryWithinMs` is for a caller with a deadline of its own (the relay answers inside Azure's 230
 * seconds): the model is asked once more only when the first answer came that fast. A slower
 * first answer stands as checked, with what the rules left out left out.
 */
export async function writeReview(
  provider: AiProvider,
  raw: ReviewInput,
  options: { retryWithinMs?: number; now?: () => number } = {},
): Promise<WrittenReview> {
  const input = ReviewInput.parse(raw);
  const now = options.now ?? Date.now;
  const began = now();
  const inTime = () =>
    options.retryWithinMs === undefined || now() - began <= options.retryWithinMs;
  const known = reviewNumerals(input);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let answer: ReviewAnswer;
    let model: string;
    try {
      const result = await provider.complete({
        role: "insight",
        // The owner's choice (2026-12-15): the review is asked for rarely and read closely.
        effort: "high",
        use: "review",
        system: `${reviewPrompt}${attempt ? " Your last answer was refused: only numbers that stand in the input, no word of obligation, no amount of units, and no change to a setting said in words, in a reason either." : ""}`,
        outputSchema: ReviewAnswer,
        // Thinking counts against this cap, and a cut-off answer is unusable (#250).
        maxTokens: 16_000,
        messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify(input) }] }],
      });
      if (result.kind !== "json") throw new HttpError(502, "ai-rejected");
      const parsed = ReviewAnswer.safeParse(result.json);
      if (!parsed.success) throw new HttpError(502, "ai-rejected");
      answer = parsed.data;
      model = result.model;
    } catch (error) {
      // An answer the provider's guard or the schema refused is asked for once more.
      if (error instanceof HttpError && error.code === "ai-rejected" && attempt === 0 && inTime())
        continue;
      throw error;
    }

    const left: WrittenReview["left"] = [];
    const holds = (text: string, allowed: ReadonlySet<number>) => {
      const trip = findReviewTextTrip(text, allowed);
      if (trip !== null) left.push(trip);
      return trip === null;
    };
    // A proposal's reason may use the input's figures and its own two values, no other's, and
    // like every sentence it may not speak of changing a setting: its own fields say the change.
    const worded = answer.proposals.filter((p) =>
      holds(p.reason, new Set([...known, Math.abs(p.current), Math.abs(p.proposed)])),
    );
    const checked = checkProposals(input, worded);
    const proposals: ReviewProposal[] = checked.kept;
    // The rest of the text is checked after the bounds, so a value from a proposal that was
    // dropped is no figure it may use, and it may not speak of changing a setting at all.
    const allowed = new Set([
      ...known,
      ...proposals.flatMap((p) => [Math.abs(p.current), Math.abs(p.proposed)]),
    ]);
    const observations = answer.observations.filter((text) => holds(text, allowed));
    const other = answer.other.filter((text) => holds(text, allowed));
    const textTrips = left.length;
    left.push(...checked.dropped.map((drop) => drop.rule));

    if (attempt === 0 && inTime() && (textTrips > 0 || observations.length === 0)) continue;
    if (observations.length === 0) throw new HttpError(502, "ai-rejected");
    const reason = answer.noProposalReason;
    return {
      review: {
        days: input.days,
        coveragePct: input.coveragePct,
        glucoseUnit: input.glucoseUnit,
        observations,
        proposals,
        droppedProposals: answer.proposals.length - proposals.length,
        other,
        noProposalReason:
          proposals.length === 0 && reason !== "" && findReviewTextTrip(reason, allowed) === null
            ? reason
            : null,
      },
      model,
      left,
    };
  }
  throw new HttpError(502, "ai-rejected");
}
