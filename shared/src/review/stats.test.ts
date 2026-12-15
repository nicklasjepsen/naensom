import { describe, expect, it } from "vitest";

import { currentPeriod, ReviewInput } from "../schemas/review";
import {
  DAY_PROFILE,
  FIXTURE_NOW,
  fortnightSource,
  FLAT_PROFILE,
  highAfterBreakfast,
  nightLows,
  settingsChanged,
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
    expect(currentPeriod(input).blocks.map((b) => `${b.from}-${b.to}`)).toEqual([
      "00:00-03:00",
      "03:00-06:00",
      "06:00-09:00",
      "09:00-12:00",
      "12:00-15:00",
      "15:00-18:00",
      "18:00-21:00",
      "21:00-24:00",
    ]);
    expect(
      currentPeriod(input).blocks.every((b) => b.coveragePct === 100 && b.daysWithLow === 0),
    ).toBe(true);
    expect(currentPeriod(input).blocks[0]?.average).toBe(6.1);
    expect(currentPeriod(inputOf(steady, { unit: "mgdL" })).blocks[0]?.average).toBe(110);
  });

  it("hands on no reading, bolus or time of one unless the records are asked for", () => {
    expect(inputOf(nightLows).data).toBeUndefined();
    expect(JSON.stringify(inputOf(nightLows))).not.toContain('glucose":[');
  });

  it("hands on the records a day at a time when the phone's user has agreed to it", () => {
    const stats = buildReviewInput({ ...fortnightSource(settingsChanged), records: true });
    if (!stats.ok) throw new Error(stats.reason);
    const { data, ...figures } = stats.input;
    expect(ReviewInput.safeParse(stats.input).success).toBe(true);
    // The figures are the same ones, with or without the records.
    expect(figures).toEqual(inputOf(settingsChanged));
    if (data === undefined) throw new Error("no records");
    // Fourteen days that end now: whole local days, and a part day at each end at most.
    expect(data.length === 14 || data.length === 15).toBe(true);
    const readings = data.flatMap((day) => day.glucose).filter((v) => v !== null);
    expect(readings).toHaveLength(14 * 288);
    expect(data.every((day) => day.glucose.length === 288)).toBe(true);
    expect(data.map((day) => day.date)).toEqual([...data.map((day) => day.date)].sort());
    const whole = data[7];
    expect(whole?.basal[0]).toMatchObject({ at: "00:00" });
    expect(whole?.boluses.length).toBeGreaterThan(0);
    expect(whole?.boluses[0]).toMatchObject({ automatic: false });
    // The pump ran on the first period's settings, then on the second's.
    const periods = data.flatMap((day) => day.settings.map((s) => s.period));
    expect([...new Set(periods)]).toEqual([1, 2]);
    // Nothing of the site, and no moment finer than a date and a time of day.
    expect(Object.keys(whole ?? {}).sort()).toEqual(
      ["basal", "boluses", "date", "glucose", "settings", "weekday"].sort(),
    );
  });

  it("keeps the first time through an hour that comes twice when the clocks go back", () => {
    // 2026-10-25 in Copenhagen: 02:00 to 03:00 comes twice.
    const now = Date.UTC(2026, 9, 30, 12);
    const stats = buildReviewInput({
      ...fortnightSource(steady),
      now,
      timezone: "Europe/Copenhagen",
      readings: fortnightSource(steady).readings.map((r) => ({
        ...r,
        ts: r.ts - FIXTURE_NOW + now,
      })),
      boluses: [],
      basal: fortnightSource(steady).basal.map((b) => ({ ...b, ts: b.ts - FIXTURE_NOW + now })),
      records: true,
    });
    if (!stats.ok) throw new Error(stats.reason);
    const day = stats.input.data?.find((d) => d.date === "2026-10-25");
    expect(day?.glucose).toHaveLength(288);
    expect(day?.glucose.every((v) => v !== null)).toBe(true);
    const times = [...(day?.basal ?? []), ...(day?.settings ?? [])].map((e) => e.at);
    expect(day?.basal.map((e) => e.at)).toEqual([...(day?.basal ?? []).map((e) => e.at)].sort());
    expect(times).toContain("00:00");
    expect(ReviewInput.safeParse(stats.input).success).toBe(true);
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
    expect(currentPeriod(input).blocks[1]).toMatchObject({
      from: "03:00",
      daysWithLow: 5,
      belowPct: 18,
    });
    expect(currentPeriod(input).blocks.filter((b) => b.daysWithLow > 0)).toHaveLength(1);
    // 02:30 to 04:00 in UTC is 03:30 to 05:00 in Copenhagen in November: one block, not two.
    const early = {
      ...steady,
      glucose: (day: number, minute: number) =>
        minute >= 150 && minute < 240 ? 58 : steady.glucose(day, minute),
    };
    expect(currentPeriod(inputOf(early)).blocks.map((b) => b.daysWithLow)).toEqual([
      14, 14, 0, 0, 0, 0, 0, 0,
    ]);
    expect(
      currentPeriod(inputOf(early, { timezone: "Europe/Copenhagen" })).blocks.map(
        (b) => b.daysWithLow,
      ),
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
    expect(currentPeriod(input).blocks.map((b) => b.daysWithLow + b.daysWithHigh)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(currentPeriod(inputOf(highAfterBreakfast)).blocks[3]).toMatchObject({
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
    expect(currentPeriod(input).nights).toEqual({
      count: 12,
      driftAverage: 2.7,
      automaticPerNight: 0.1,
    });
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
    expect(currentPeriod(input).meals.map((m) => [m.period, m.count, m.carbsAverage])).toEqual([
      ["morning", 14, 36],
      ["midday", 14, 48],
      ["evening", 14, 60],
    ]);
    const morning = currentPeriod(input).meals[0];
    expect(morning).toMatchObject({ from: "05:00", to: "10:00", beforeAverage: 6.1 });
    expect(morning?.riseAverage).toBeGreaterThan(6);
    expect(morning?.afterAverage).toBeGreaterThan(12);
    // The last evening's correction has no three hours after it inside the fortnight.
    expect(currentPeriod(input).corrections).toEqual({
      count: 13,
      beforeAverage: 11.1,
      afterAverage: 6.2,
      dropPerUnitAverage: 3.2,
    });
    expect(currentPeriod(input).nights).toBeNull();
  });

  it("puts the basal the pump delivered beside the basal that is programmed", () => {
    const adding = {
      ...steady,
      profile: DAY_PROFILE,
      basal: (_day: number, minute: number) => (minute >= 720 && minute < 1080 ? 0.9 : 0.6),
    };
    const input = inputOf(adding);
    expect(currentPeriod(input).blocks.map((b) => [b.basalProgrammed, b.basalDelivered])).toEqual([
      [0.45, 0.6],
      [0.5, 0.6],
      [0.6, 0.6],
      [0.6, 0.6],
      [0.6, 0.9],
      [0.6, 0.9],
      [0.6, 0.6],
      [0.5, 0.6],
    ]);
    expect(currentPeriod(input).delivered).toMatchObject({
      bolusPct: 45,
      basalPct: 55,
      dailyTotal: 29.4,
    });
    const silent = buildReviewInput({ ...fortnightSource(steady), basal: [] });
    expect(silent.ok && currentPeriod(silent.input).delivered).toBeNull();
    expect(silent.ok && currentPeriod(silent.input).blocks[0]?.basalDelivered).toBeNull();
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

describe("settings that change inside the fourteen days", () => {
  it("counts each day under the settings the pump ran on that day", () => {
    const input = inputOf(settingsChanged);
    expect(ReviewInput.safeParse(input).success).toBe(true);
    expect(input.periods.map((p) => [p.current, p.days])).toEqual([
      [false, 6],
      [true, 8],
    ]);
    expect(input.daysNotCounted).toBe(0);
    const [earlier, current] = input.periods;
    expect(earlier?.settings.carbRatio[1]?.value).toBe(10);
    expect(current?.settings).toEqual(input.settings);
    expect(current?.settings.carbRatio[1]?.value).toBe(8.5);
    // The highs after breakfast belong to the earlier settings, and to them alone.
    expect(earlier?.blocks[3]).toMatchObject({ abovePct: 81, daysWithHigh: 6, daysWithLow: 0 });
    expect(current?.blocks.every((b) => b.abovePct === 0 && b.daysWithHigh === 0)).toBe(true);
    expect(current?.overall).toMatchObject({ inTargetPct: 100, abovePct: 0 });
    expect(input.overall.abovePct).toBeGreaterThan(0);
    // Meals too: six breakfasts then, eight now.
    expect(earlier?.meals.find((m) => m.period === "morning")?.count).toBe(6);
    expect(current?.meals.find((m) => m.period === "morning")?.count).toBe(8);
    expect(earlier?.meals.find((m) => m.period === "morning")?.afterAverage).toBeGreaterThan(
      current?.meals.find((m) => m.period === "morning")?.afterAverage ?? 99,
    );
  });

  it("holds the programmed basal and the delivered insulin of a period against its own days", () => {
    const low = { ...FLAT_PROFILE, basal: [{ minute: 0, value: 0.3 }] };
    const input = inputOf({ ...steady, earlier: { days: 7, profile: low } });
    const [earlier, current] = input.periods;
    expect(earlier?.blocks[4]).toMatchObject({ basalProgrammed: 0.3, basalDelivered: 0.3 });
    expect(current?.blocks[4]).toMatchObject({ basalProgrammed: 0.5, basalDelivered: 0.5 });
    // 12 units of bolus a day, and 24 hours of basal at each period's own rate.
    expect(earlier?.delivered?.dailyTotal).toBe(19.2);
    expect(current?.delivered?.dailyTotal).toBe(24);
  });

  it("puts stretches on the same settings together, and leaves out what it cannot place", () => {
    const source = fortnightSource(steady);
    const day = (n: number) => FIXTURE_NOW - (14 - n) * 86_400_000;
    const other = { ...FLAT_PROFILE, basal: [{ minute: 0, value: 0.3 }] };
    const brief = { ...FLAT_PROFILE, basal: [{ minute: 0, value: 0.7 }] };
    const stats = buildReviewInput({
      ...source,
      history: [
        { from: day(0), profile: other },
        { from: day(3), profile: null },
        { from: day(5), profile: FLAT_PROFILE },
        { from: day(9), profile: other },
        { from: day(9.5), profile: FLAT_PROFILE },
        { from: day(12), profile: brief },
        { from: day(12.5), profile: FLAT_PROFILE },
      ],
    });
    if (!stats.ok) throw new Error(stats.reason);
    // Three and a half days on the other settings in two stretches, eight on today's in three;
    // two days untold and half a day on settings too brief to count.
    expect(stats.input.periods.map((p) => [p.current, p.days, p.settings.basal[0]?.value])).toEqual(
      [
        [false, 3, 0.3],
        [true, 8, 0.5],
      ],
    );
    expect(stats.input.daysNotCounted).toBe(2);
    expect(stats.input.days).toBe(14);
  });

  it("leaves out a meal whose three hours cross a change of settings", () => {
    const source = fortnightSource(settingsChanged);
    const start = FIXTURE_NOW - 14 * 86_400_000;
    // The same days, with the change at 08:00 on day 6: an hour after that day's breakfast.
    const stats = buildReviewInput({
      ...source,
      history: [
        { from: start, profile: source.history?.[0]?.profile ?? null },
        { from: start + 6 * 86_400_000 + 8 * 3_600_000, profile: source.profile },
      ],
    });
    if (!stats.ok) throw new Error(stats.reason);
    const breakfasts = stats.input.periods.map(
      (p) => p.meals.find((m) => m.period === "morning")?.count,
    );
    expect(breakfasts).toEqual([6, 7]);
  });

  it("keeps apart settings whose difference is too small to show in the phone's unit", () => {
    // 54 and 55 mg/dL are both 3.0 or 3.1 mmol/L on the screen, and still two sets of settings.
    const before = { ...FLAT_PROFILE, sensitivityMgdl: [{ minute: 0, value: 53.6 }] };
    const input = inputOf({ ...steady, earlier: { days: 9, profile: before } });
    expect(
      input.periods.map((p) => [p.current, p.days, p.settings.correctionFactor[0]?.value]),
    ).toEqual([
      [false, 9, 3],
      [true, 5, 3],
    ]);
  });

  it("counts everything under today's settings when no history is given", () => {
    const input = inputOf(steady);
    expect(input.periods).toHaveLength(1);
    expect(input.periods[0]).toMatchObject({ current: true, days: 14, coveragePct: 100 });
    expect(input.daysNotCounted).toBe(0);
  });

  it("still says today's settings when no day ran on them long enough to count", () => {
    const other = { ...FLAT_PROFILE, basal: [{ minute: 0, value: 0.3 }] };
    const input = inputOf({ ...steady, earlier: { days: 14, profile: other } });
    expect(input.periods.map((p) => [p.current, p.days])).toEqual([
      [false, 14],
      [true, 0],
    ]);
    expect(ReviewInput.safeParse(input).success).toBe(true);
  });
});

/** A fall of 90 mg/dL over three hours, for the correction fixture. */
function ramp90(minutesAfter: number): number {
  return Math.min(90, Math.max(0, (minutesAfter / 180) * 90));
}
