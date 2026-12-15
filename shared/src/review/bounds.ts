import type { LiveUnit } from "../schemas/live";
import {
  currentPeriod,
  REVIEW_BLOCK_HOURS,
  REVIEW_HIGH_PCT,
  REVIEW_LOW_DAYS,
  REVIEW_MAX_CHANGE_PCT,
  REVIEW_MAX_PROPOSALS,
  REVIEW_MIN_COVERAGE_PCT,
  REVIEW_MIN_SETTINGS_DAYS,
  type ReviewAnswerProposal,
  type ReviewBlock,
  type ReviewInput,
  type ReviewProposal,
  type ReviewSetting,
} from "../schemas/review";
import { blocksOf, minuteOf } from "./stats";

/**
 * What a proposal has to hold before it reaches a phone (plan 2026-12-14-ios-advisory-review §4).
 * The model writes proposals; this code, not the model, decides which of them are shown. Each rule
 * drops the proposal, and the review says how many were dropped.
 *
 * A proposal changes the settings today, so it is held to the figures of the days the pump ran on
 * them (`currentPeriod`) and to no others: what happened under last week's settings is not
 * evidence about these.
 */
export type DropRule =
  /** The settings today have been in force for fewer than seven whole days. */
  | "settings-too-new"
  /** No segment of that setting starts at the time the proposal names. */
  | "unknown-segment"
  /** The value it calls today's is not the profile's. */
  | "current-mismatch"
  /** The proposed value is not one a pump can be set to, or is the value today. */
  | "step"
  /** More than 10 % from the value today. */
  | "too-far"
  /** A block the segment covers has readings for less than 70 % of the time. */
  | "coverage"
  /** More insulin where there are lows on two or more days around it. */
  | "lows"
  /** Nothing in the figures points the way the proposal goes. */
  | "no-evidence"
  /** A second proposal for the same setting and segment. */
  | "duplicate"
  /** More insulin somewhere while the lows elsewhere have no proposal. */
  | "lows-first"
  /** More than three. */
  | "too-many";

export interface CheckedProposals {
  kept: ReviewProposal[];
  dropped: { proposal: ReviewAnswerProposal; rule: DropRule }[];
}

const EPSILON = 1e-9;

/**
 * The step a setting moves in. A pump takes finer ones; these are the ones a proposal is held to:
 * basal 0.005 below 0.5 an hour and 0.01 from there, carb ratio 0.1 below 10 and whole grams from
 * there, correction factor 0.1 in mmol/L and whole numbers in mg/dL.
 */
export function stepOf(setting: ReviewSetting, value: number, unit: LiveUnit): number {
  if (setting === "basal") return value < 0.5 - EPSILON ? 0.005 : 0.01;
  if (setting === "carbRatio") return value < 10 - EPSILON ? 0.1 : 1;
  return unit === "mmolL" ? 0.1 : 1;
}

const onStep = (value: number, step: number) =>
  Math.abs(value / step - Math.round(value / step)) < 1e-6;

/** More insulin: a higher basal rate, or a lower carb ratio or correction factor. */
export function meansMoreInsulin(
  proposal: Pick<ReviewAnswerProposal, "setting" | "current" | "proposed">,
) {
  return proposal.setting === "basal"
    ? proposal.proposed > proposal.current
    : proposal.proposed < proposal.current;
}

const hasLows = (block: ReviewBlock) => block.daysWithLow >= REVIEW_LOW_DAYS;

/** The blocks a segment covers, and those plus the block after the last: insulin acts for hours. */
function blocksAround(input: ReviewInput, from: string, to: string) {
  const count = 24 / REVIEW_BLOCK_HOURS;
  const covered = blocksOf(minuteOf(from), minuteOf(to));
  const last = covered[covered.length - 1] ?? 0;
  const around = [...new Set([...covered, (last + 1) % count])];
  const pick = (indexes: number[]) =>
    indexes.flatMap((index) => {
      const block = currentPeriod(input).blocks[index];
      return block === undefined ? [] : [block];
    });
  return { covered: pick(covered), around: pick(around) };
}

/** Why one proposal by itself does not hold, or the proposal with its segment's end. */
function checkOne(
  input: ReviewInput,
  proposal: ReviewAnswerProposal,
): { rule: DropRule } | { proposal: ReviewProposal } {
  const segment = input.settings[proposal.setting].find((s) => s.from === proposal.from);
  if (segment === undefined) return { rule: "unknown-segment" };
  if (Math.abs(segment.value - proposal.current) > EPSILON) return { rule: "current-mismatch" };

  const step = stepOf(proposal.setting, proposal.proposed, input.glucoseUnit);
  const change = Math.abs(proposal.proposed - segment.value);
  if (!onStep(proposal.proposed, step) || change < step - 1e-6) return { rule: "step" };
  if (change > (segment.value * REVIEW_MAX_CHANGE_PCT) / 100 + EPSILON) return { rule: "too-far" };

  const { covered, around } = blocksAround(input, segment.from, segment.to);
  if (covered.some((block) => block.coveragePct < REVIEW_MIN_COVERAGE_PCT)) {
    return { rule: "coverage" };
  }
  if (meansMoreInsulin(proposal)) {
    if (around.some(hasLows)) return { rule: "lows" };
    if (!around.some((block) => block.abovePct >= REVIEW_HIGH_PCT)) return { rule: "no-evidence" };
  } else if (!around.some(hasLows)) {
    return { rule: "no-evidence" };
  }
  return {
    proposal: {
      setting: proposal.setting,
      from: segment.from,
      to: segment.to,
      current: segment.value,
      proposed: proposal.proposed,
      reason: proposal.reason,
    },
  };
}

/**
 * Checks every proposal against the figures of the days under the settings today. None is kept
 * while those settings are newer than seven days. Lows come first: while any block has lows on two
 * or more of the days, a proposal for more insulin anywhere is kept only beside a kept proposal
 * for less insulin where the lows are.
 */
export function checkProposals(
  input: ReviewInput,
  proposals: ReviewAnswerProposal[],
): CheckedProposals {
  const kept: { source: ReviewAnswerProposal; proposal: ReviewProposal }[] = [];
  const dropped: CheckedProposals["dropped"] = [];
  const seen = new Set<string>();
  const current = currentPeriod(input);
  if (current.days < REVIEW_MIN_SETTINGS_DAYS) {
    return {
      kept: [],
      dropped: proposals.map((proposal) => ({ proposal, rule: "settings-too-new" })),
    };
  }
  for (const proposal of proposals) {
    const key = `${proposal.setting}@${proposal.from}`;
    if (seen.has(key)) {
      dropped.push({ proposal, rule: "duplicate" });
      continue;
    }
    seen.add(key);
    const result = checkOne(input, proposal);
    if ("rule" in result) dropped.push({ proposal, rule: result.rule });
    else kept.push({ source: proposal, proposal: result.proposal });
  }

  let passed = kept;
  if (current.blocks.some(hasLows) && !kept.some(({ proposal }) => !meansMoreInsulin(proposal))) {
    for (const { source } of kept) dropped.push({ proposal: source, rule: "lows-first" });
    passed = [];
  }
  for (const { source } of passed.slice(REVIEW_MAX_PROPOSALS)) {
    dropped.push({ proposal: source, rule: "too-many" });
  }
  return {
    kept: passed.slice(0, REVIEW_MAX_PROPOSALS).map(({ proposal }) => proposal),
    dropped,
  };
}
