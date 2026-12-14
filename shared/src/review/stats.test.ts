import { describe, expect, it } from "vitest";

import { ReviewInput } from "../schemas/review";
import {
  DAY_PROFILE,
  FIXTURE_NOW,
  fortnightSource,
  highAfterBreakfast,
  nightLows,
  steady,
} from "./fixture";
import { blocksOf, buildReviewInput, segmentsOf } from "./stats";

function inputOf(...args: Parameters<typeof fortnightSource>) {
  const stats = buildReviewInput(fortnightSource(...args));
  if (!stats.ok) throw new Error(stats.reason);
  return stats.input;
}

describe("the figures a review rests on", () => {
  it("counts a steady fortnight as in the target in every block, in the phone's unit", () => {
    const input = inputOf(steady);
    expect(ReviewInput.safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      days: 14,
      daysWithData: 14,
      coveragePct: 100,
      target: { low: 3.9, high: 10 },
      overall: { inTargetPct: 100, belowPct: 0, abovePct: 0 },
    });
    expect(input.blocks.map((b) => `${b.from}-${b.to}`)).toEqual([
      "00:00-03:00",
      "03:00-06:00",
      "06:00-09:00",
      "09:00-12:00",
      "12:00-15:00",
      "15:00-18:00",
      "18:00-21:00",
      "21:00-24:00",
    ]);
    expect(input.blocks.every((b) => b.coveragePct === 100 && b.daysWithLow === 0)).toBe(true);
    expect(input.blocks[0]?.average).toBe(6.1);
    expect(inputOf(steady, { unit: "mgdL" }).blocks[0]?.average).toBe(110);
  });

  it("gives the same answer when every reading is stored twice", () => {
    expect(inputOf({ ...steady, doubled: true })).toEqual(inputOf(steady));
  });

  it("refuses a fortnight with readings for less than 70 % of the time", () => {
    const gaps = {
      ...steady,
      glucose: (day: number, minute: number) => (day < 5 ? null : steady.glucose(day, minute)),
    };
    expect(buildReviewInput(fortnightSource(gaps))).toEqual({
      ok: false,
      reason: "too-little-data",
    });
    const enough = {
      ...steady,
      glucose: (day: number, minute: number) => (day < 4 ? null : steady.glucose(day, minute)),
    };
    expect(inputOf(enough)).toMatchObject({ coveragePct: 71, daysWithData: 10 });
  });

  it("finds the nights with a low, in the block they fall in", () => {
    const input = inputOf(nightLows);
    expect(input.blocks[1]).toMatchObject({ from: "03:00", daysWithLow: 5, belowPct: 18 });
    expect(input.blocks.filter((b) => b.daysWithLow > 0)).toHaveLength(1);
    // 02:30 to 04:00 in UTC is 03:30 to 05:00 in Copenhagen in November: one block, not two.
    const early = {
      ...steady,
      glucose: (day: number, minute: number) =>
        minute >= 150 && minute < 240 ? 58 : steady.glucose(day, minute),
    };
    expect(inputOf(early).blocks.map((b) => b.daysWithLow)).toEqual([14, 14, 0, 0, 0, 0, 0, 0]);
    expect(
      inputOf(early, { timezone: "Europe/Copenhagen" }).blocks.map((b) => b.daysWithLow),
    ).toEqual([0, 14, 0, 0, 0, 0, 0, 0]);
  });

  it("does not call fewer than fifteen minutes a low, nor less than an hour a high", () => {
    const brief = {
      ...steady,
      glucose: (day: number, minute: number) => {
        if (minute >= 240 && minute < 250) return 60;
        if (minute >= 600 && minute < 655) return 220;
        return steady.glucose(day, minute);
      },
    };
    const input = inputOf(brief);
    expect(input.blocks.map((b) => b.daysWithLow + b.daysWithHigh)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(inputOf(highAfterBreakfast).blocks[3]).toMatchObject({
      from: "09:00",
      daysWithHigh: 14,
    });
  });

  it("measures the nights the pump was left alone, and leaves out one with a late bolus by hand", () => {
    const rising = {
      ...steady,
      glucose: (day: number, minute: number) =>
        minute < 360 ? 100 + (minute / 360) * 54 : steady.glucose(day, minute),
      boluses: (day: number) => [
        ...(steady.boluses?.(day) ?? []),
        ...(day === 6 ? [{ minute: 22 * 60, units: 1 }] : []),
        ...(day === 3 ? [{ minute: 2 * 60, units: 0.3, automatic: true }] : []),
      ],
    };
    const input = inputOf(rising);
    // Thirteen nights start inside the fortnight with four hours before them; one had a bolus.
    expect(input.nights).toEqual({ count: 12, driftAverage: 2.7, automaticPerNight: 0.1 });
  });

  it("groups the meals by time of day, and reads a correction by hand", () => {
    const corrected = {
      ...highAfterBreakfast,
      // 200 mg/dL from 20:30, a bolus at 21:30, and down to 110 by half past midnight.
      glucose: (day: number, minute: number) => {
        if (minute >= 20 * 60 + 30) return 200 - ramp90(minute - (21 * 60 + 30));
        if (minute < 30) return 125 - minute / 2;
        return highAfterBreakfast.glucose(day, minute);
      },
      boluses: (day: number) => [
        ...(steady.boluses?.(day) ?? []),
        { minute: 21 * 60 + 30, units: 1.5 },
      ],
    };
    const input = inputOf(corrected);
    expect(input.meals.map((m) => [m.period, m.count, m.carbsAverage])).toEqual([
      ["morning", 14, 36],
      ["midday", 14, 48],
      ["evening", 14, 60],
    ]);
    const morning = input.meals[0];
    expect(morning).toMatchObject({ from: "05:00", to: "10:00", beforeAverage: 6.1 });
    expect(morning?.riseAverage).toBeGreaterThan(6);
    expect(morning?.afterAverage).toBeGreaterThan(12);
    // The last evening's correction has no three hours after it inside the fortnight.
    expect(input.corrections).toEqual({
      count: 13,
      beforeAverage: 11.1,
      afterAverage: 6.2,
      dropPerUnitAverage: 3.2,
    });
    expect(input.nights).toBeNull();
  });

  it("puts the basal the pump delivered beside the basal that is programmed", () => {
    const adding = {
      ...steady,
      profile: DAY_PROFILE,
      basal: (_day: number, minute: number) => (minute >= 720 && minute < 1080 ? 0.9 : 0.6),
    };
    const input = inputOf(adding);
    expect(input.blocks.map((b) => [b.basalProgrammed, b.basalDelivered])).toEqual([
      [0.45, 0.6],
      [0.5, 0.6],
      [0.6, 0.6],
      [0.6, 0.6],
      [0.6, 0.9],
      [0.6, 0.9],
      [0.6, 0.6],
      [0.5, 0.6],
    ]);
    expect(input.delivered).toMatchObject({ bolusPct: 43, basalPct: 57, dailyTotal: 28.2 });
    const silent = buildReviewInput({ ...fortnightSource(steady), basal: [] });
    expect(silent.ok && silent.input.delivered).toBeNull();
    expect(silent.ok && silent.input.blocks[0]?.basalDelivered).toBeNull();
  });

  it("writes the settings as segments of the day, the correction factor in the phone's unit", () => {
    expect(inputOf(nightLows).settings).toEqual({
      basal: [
        { from: "00:00", to: "03:00", value: 0.45 },
        { from: "03:00", to: "06:00", value: 0.5 },
        { from: "06:00", to: "22:00", value: 0.6 },
        { from: "22:00", to: "24:00", value: 0.45 },
      ],
      carbRatio: [
        { from: "00:00", to: "06:00", value: 12 },
        { from: "06:00", to: "11:00", value: 8.5 },
        { from: "11:00", to: "24:00", value: 12 },
      ],
      correctionFactor: [
        { from: "00:00", to: "06:00", value: 3.5 },
        { from: "06:00", to: "24:00", value: 3 },
      ],
    });
    expect(inputOf(nightLows, { unit: "mgdL" }).settings.correctionFactor[0]?.value).toBe(63);
    expect(segmentsOf([{ minute: 60, value: 1 }], (v) => v)).toEqual([]);
    expect(blocksOf(360, 1320)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(blocksOf(0, 1440)).toHaveLength(8);
  });

  it("answers no-profile when a setting is missing", () => {
    const source = fortnightSource(steady);
    expect(buildReviewInput({ ...source, profile: { ...source.profile, carbRatio: [] } })).toEqual({
      ok: false,
      reason: "no-profile",
    });
  });

  it("hands on no reading, no single bolus and no time of one", () => {
    const source = fortnightSource(highAfterBreakfast);
    const text = JSON.stringify(inputOf(highAfterBreakfast));
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(text).not.toMatch(/\d{9,}/);
    expect(text).not.toContain(String(FIXTURE_NOW));
    expect(text.length).toBeLessThan(4000);
    expect(source.readings.length).toBe(4032);
  });
});

/** A fall of 90 mg/dL over three hours, for the correction fixture. */
function ramp90(minutesAfter: number): number {
  return Math.min(90, Math.max(0, (minutesAfter / 180) * 90));
}
