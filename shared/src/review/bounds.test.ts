import { describe, expect, it } from "vitest";

import { currentPeriod, type ReviewAnswerProposal, type ReviewInput } from "../schemas/review";
import { checkProposals, meansMoreInsulin, stepOf } from "./bounds";
import {
  type Fortnight,
  fortnightSource,
  highAfterBreakfast,
  nightLows,
  nightLowsAndBreakfast as both,
  settingsChanged,
  steady,
  WEAKER_MORNING_PROFILE,
} from "./fixture";
import { buildReviewInput } from "./stats";

function inputOf(fortnight: Fortnight, unit: "mmolL" | "mgdL" = "mmolL"): ReviewInput {
  const stats = buildReviewInput(fortnightSource(fortnight, { unit }));
  if (!stats.ok) throw new Error(stats.reason);
  return stats.input;
}
const proposal = (
  setting: ReviewAnswerProposal["setting"],
  from: string,
  current: number,
  proposed: number,
): ReviewAnswerProposal => ({ setting, from, current, proposed, reason: "x" });
const rulesOf = (input: ReviewInput, ...proposals: ReviewAnswerProposal[]) =>
  checkProposals(input, proposals).dropped.map((drop) => drop.rule);

describe("the bounds a proposal is held to", () => {
  const lows = inputOf(nightLows);
  const highs = inputOf(highAfterBreakfast);

  it("keeps a small step toward less insulin where the lows are, with the segment's end", () => {
    const night = proposal("basal", "03:00", 0.5, 0.45);
    const before = proposal("basal", "00:00", 0.45, 0.425);
    expect(checkProposals(lows, [night, before])).toEqual({
      kept: [
        { setting: "basal", from: "03:00", to: "06:00", current: 0.5, proposed: 0.45, reason: "x" },
        {
          setting: "basal",
          from: "00:00",
          to: "03:00",
          current: 0.45,
          proposed: 0.425,
          reason: "x",
        },
      ],
      dropped: [],
    });
  });

  it("keeps a small step toward more insulin where it is high and there are no lows", () => {
    expect(rulesOf(highs, proposal("carbRatio", "06:00", 8.5, 8))).toEqual([]);
    expect(checkProposals(highs, [proposal("carbRatio", "06:00", 8.5, 8)]).kept[0]).toMatchObject({
      to: "11:00",
    });
  });

  it("drops a proposal whose starting point is not the profile's", () => {
    expect(rulesOf(lows, proposal("basal", "04:00", 0.5, 0.45))).toEqual(["unknown-segment"]);
    expect(rulesOf(lows, proposal("basal", "03:00", 0.55, 0.5))).toEqual(["current-mismatch"]);
  });

  it("drops a change of more than 10 %, off the step, or of nothing", () => {
    expect(rulesOf(lows, proposal("basal", "03:00", 0.5, 0.44))).toEqual(["too-far"]);
    expect(rulesOf(lows, proposal("basal", "03:00", 0.5, 0.4567))).toEqual(["step"]);
    expect(rulesOf(lows, proposal("basal", "03:00", 0.5, 0.5))).toEqual(["step"]);
    expect(rulesOf(lows, proposal("carbRatio", "00:00", 12, 12.5))).toEqual(["step"]);
    expect(rulesOf(lows, proposal("carbRatio", "00:00", 12, 14))).toEqual(["too-far"]);
    expect(rulesOf(lows, proposal("carbRatio", "00:00", 12, 13))).toEqual([]);
    expect(rulesOf(lows, proposal("correctionFactor", "00:00", 3.5, 3.85))).toEqual(["step"]);
    expect(rulesOf(lows, proposal("correctionFactor", "00:00", 3.5, 3.8))).toEqual([]);
    const mgdl = inputOf(nightLows, "mgdL");
    expect(rulesOf(mgdl, proposal("correctionFactor", "00:00", 63, 66.5))).toEqual(["step"]);
    expect(rulesOf(mgdl, proposal("correctionFactor", "00:00", 63, 66))).toEqual([]);
  });

  it("drops more insulin where there are lows in the segment or the block after it", () => {
    expect(rulesOf(lows, proposal("basal", "03:00", 0.5, 0.55))).toEqual(["lows"]);
    expect(rulesOf(lows, proposal("basal", "00:00", 0.45, 0.49))).toEqual(["lows"]);
    expect(rulesOf(lows, proposal("carbRatio", "00:00", 12, 11))).toEqual(["lows"]);
    expect(rulesOf(lows, proposal("correctionFactor", "00:00", 3.5, 3.2))).toEqual(["lows"]);
  });

  it("drops a proposal the figures do not point to", () => {
    // More insulin through a day that is in the target; less insulin where nothing is low.
    expect(rulesOf(inputOf(steady), proposal("basal", "00:00", 0.5, 0.55))).toEqual([
      "no-evidence",
    ]);
    expect(rulesOf(highs, proposal("carbRatio", "06:00", 8.5, 9))).toEqual(["no-evidence"]);
    expect(rulesOf(highs, proposal("basal", "22:00", 0.45, 0.425))).toEqual(["no-evidence"]);
  });

  it("rests a proposal on the days under the settings today, and on no others", () => {
    const breakfast = proposal("carbRatio", "06:00", 8.5, 8);
    // High after breakfast on the six days the pump ran on other settings, in the target since.
    expect(rulesOf(inputOf(settingsChanged), breakfast)).toEqual(["no-evidence"]);
    // The other way round: in the target then, high on the eight days on today's settings.
    const since: Fortnight = {
      ...settingsChanged,
      glucose: (day, minute) =>
        day < 6 ? steady.glucose(day, minute) : highAfterBreakfast.glucose(day, minute),
    };
    expect(checkProposals(inputOf(since), [breakfast]).kept).toHaveLength(1);
  });

  it("keeps nothing while the settings today are newer than seven days", () => {
    const fresh = inputOf({
      ...highAfterBreakfast,
      earlier: { days: 8, profile: WEAKER_MORNING_PROFILE },
    });
    expect(currentPeriod(fresh).days).toBe(6);
    expect(
      rulesOf(fresh, proposal("carbRatio", "06:00", 8.5, 8), proposal("basal", "03:00", 0.5, 0.45)),
    ).toEqual(["settings-too-new", "settings-too-new"]);
    const week = inputOf({
      ...highAfterBreakfast,
      earlier: { days: 7, profile: WEAKER_MORNING_PROFILE },
    });
    expect(checkProposals(week, [proposal("carbRatio", "06:00", 8.5, 8)]).kept).toHaveLength(1);
  });

  it("drops a proposal for a block with too few readings", () => {
    const gaps: Fortnight = {
      ...highAfterBreakfast,
      glucose: (day, minute) =>
        day < 6 && minute >= 360 && minute < 540 ? null : highAfterBreakfast.glucose(day, minute),
    };
    const input = inputOf(gaps);
    expect(currentPeriod(input).blocks[2]?.coveragePct).toBe(57);
    expect(rulesOf(input, proposal("carbRatio", "06:00", 8.5, 8))).toEqual(["coverage"]);
  });

  it("puts the lows first: more insulin elsewhere only beside less insulin where the lows are", () => {
    const input = inputOf(both);
    const breakfast = proposal("carbRatio", "06:00", 8.5, 8);
    expect(rulesOf(input, breakfast)).toEqual(["lows-first"]);
    expect(checkProposals(input, [breakfast]).kept).toEqual([]);
    const night = proposal("basal", "03:00", 0.5, 0.45);
    expect(checkProposals(input, [breakfast, night]).kept.map((p) => p.setting)).toEqual([
      "carbRatio",
      "basal",
    ]);
  });

  it("keeps one proposal a setting and segment, and three in all", () => {
    const night = proposal("basal", "03:00", 0.5, 0.45);
    expect(rulesOf(lows, night, { ...night, proposed: 0.46 })).toEqual(["duplicate"]);
    const four = [
      night,
      proposal("basal", "00:00", 0.45, 0.425),
      proposal("carbRatio", "00:00", 12, 13),
      proposal("correctionFactor", "00:00", 3.5, 3.8),
    ];
    const checked = checkProposals(lows, four);
    expect(checked.kept).toHaveLength(3);
    expect(checked.dropped.map((drop) => drop.rule)).toEqual(["too-many"]);
  });

  it("knows which way is more insulin, and the step of each setting", () => {
    expect(meansMoreInsulin({ setting: "basal", current: 0.5, proposed: 0.55 })).toBe(true);
    expect(meansMoreInsulin({ setting: "carbRatio", current: 12, proposed: 11 })).toBe(true);
    expect(meansMoreInsulin({ setting: "correctionFactor", current: 3, proposed: 3.2 })).toBe(
      false,
    );
    expect(stepOf("basal", 0.45, "mmolL")).toBe(0.005);
    expect(stepOf("basal", 0.5, "mmolL")).toBe(0.01);
    expect(stepOf("carbRatio", 9.9, "mmolL")).toBe(0.1);
    expect(stepOf("carbRatio", 10, "mmolL")).toBe(1);
    expect(stepOf("correctionFactor", 3, "mmolL")).toBe(0.1);
    expect(stepOf("correctionFactor", 54, "mgdL")).toBe(1);
  });
});
