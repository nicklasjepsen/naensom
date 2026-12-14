import { describe, expect, it } from "vitest";

import {
  ALERT_REPEAT_MS,
  decideAlert,
  decideTrend,
  STALE_ALERT_AFTER_MS,
  TREND_MAX_AGE_MS,
  TREND_REPEAT_MS,
  type AlertState,
  type TrendState,
} from "./alerts";

const now = Date.UTC(2026, 10, 8, 12, 0, 0);
const min = 60_000;
const state = (fields: Partial<AlertState> = {}): AlertState => ({
  alertsOn: true,
  lowAlertsOn: true,
  highAlertsOn: true,
  deviceToken: "ab".repeat(32),
  lowMgdl: 80,
  highMgdl: 180,
  lastAlertKind: null,
  lastAlertAt: null,
  ...fields,
});
const reading = (mgdl: number, ageMin = 2) => ({ date: now - ageMin * min, mgdl });

describe("the low/high reminder's repeat rules", () => {
  it("alerts once when a reading crosses below low or above high", () => {
    expect(decideAlert(state(), reading(70), now - 2 * min, now)).toEqual({ send: "low" });
    expect(decideAlert(state(), reading(200), now - 2 * min, now)).toEqual({ send: "high" });
    // On the line is in range.
    expect(decideAlert(state(), reading(80), now - 2 * min, now)).toBeNull();
    expect(decideAlert(state(), reading(180), now - 2 * min, now)).toBeNull();
  });

  it("does not repeat within 30 minutes while still out of range, then does", () => {
    const sent = state({ lastAlertKind: "low", lastAlertAt: new Date(now - 10 * min) });
    expect(decideAlert(sent, reading(70), now - 2 * min, now)).toBeNull();
    const old = state({ lastAlertKind: "low", lastAlertAt: new Date(now - ALERT_REPEAT_MS) });
    expect(decideAlert(old, reading(70), now - 2 * min, now)).toEqual({ send: "low" });
  });

  it("alerts at once when low turns high, and resets when the reading is back in range", () => {
    const low = state({ lastAlertKind: "low", lastAlertAt: new Date(now - min) });
    expect(decideAlert(low, reading(250), now - 2 * min, now)).toEqual({ send: "high" });
    expect(decideAlert(low, reading(120), now - 2 * min, now)).toEqual({ reset: true });
  });

  it("sends one no-new-readings alert at 20 minutes, and not again", () => {
    const at = now - STALE_ALERT_AFTER_MS;
    expect(decideAlert(state(), undefined, at, now)).toEqual({ send: "stale" });
    expect(decideAlert(state(), reading(120, 20), at, now)).toEqual({ send: "stale" });
    expect(decideAlert(state(), undefined, at + 1, now)).toBeNull();
    const sent = state({ lastAlertKind: "stale", lastAlertAt: new Date(now - 60 * min) });
    expect(decideAlert(sent, undefined, now - 90 * min, now)).toBeNull();
    // Readings come back out of range: that is a new crossing.
    expect(decideAlert(sent, reading(70), now - 2 * min, now)).toEqual({ send: "low" });
  });

  it("is silent when alerts are off, without a device token, or before any reading", () => {
    expect(decideAlert(state({ alertsOn: false }), reading(60), now - 2 * min, now)).toBeNull();
    expect(decideAlert(state({ deviceToken: null }), reading(60), now - 2 * min, now)).toBeNull();
    expect(decideAlert(state(), undefined, null, now)).toBeNull();
  });

  it("sends only the low or only the high reminder when the other one is off", () => {
    const lowOnly = state({ highAlertsOn: false });
    expect(decideAlert(lowOnly, reading(70), now - 2 * min, now)).toEqual({ send: "low" });
    expect(decideAlert(lowOnly, reading(250), now - 2 * min, now)).toBeNull();
    const highOnly = state({ lowAlertsOn: false });
    expect(decideAlert(highOnly, reading(250), now - 2 * min, now)).toEqual({ send: "high" });
    expect(decideAlert(highOnly, reading(70), now - 2 * min, now)).toBeNull();
  });

  it("treats a reading past a threshold whose reminder is off as back in range", () => {
    // Low was sent, then the value went high with the high reminder off: nothing is sent, and the
    // low one is forgotten, so the next low is a new crossing.
    const lowSent = state({
      highAlertsOn: false,
      lastAlertKind: "low",
      lastAlertAt: new Date(now - min),
    });
    expect(decideAlert(lowSent, reading(250), now - 2 * min, now)).toEqual({ reset: true });
    // The high reminder was turned off while a high one was repeating: the same.
    const highSent = state({
      highAlertsOn: false,
      lastAlertKind: "high",
      lastAlertAt: new Date(now - 40 * min),
    });
    expect(decideAlert(highSent, reading(250), now - 2 * min, now)).toEqual({ reset: true });
  });

  it("still sends the no-new-readings alert with only one of the two on, and none with both off", () => {
    const at = now - STALE_ALERT_AFTER_MS;
    expect(decideAlert(state({ highAlertsOn: false }), undefined, at, now)).toEqual({
      send: "stale",
    });
    expect(decideAlert(state({ lowAlertsOn: false }), undefined, at, now)).toEqual({
      send: "stale",
    });
    // The app sends `alertsOn: false` with both off.
    const off = state({ alertsOn: false, lowAlertsOn: false, highAlertsOn: false });
    expect(decideAlert(off, undefined, at, now)).toBeNull();
    expect(decideAlert(off, reading(60), now - 2 * min, now)).toBeNull();
  });
});

describe("the rising-fast and falling-fast reminders", () => {
  const trend = (fields: Partial<TrendState> = {}): TrendState => ({
    deviceToken: "ab".repeat(32),
    risingFastMgdl: 144,
    fallingFastMgdl: 126,
    lastTrendKind: null,
    lastTrendAt: null,
    ...fields,
  });
  const going = (mgdl: number, direction: string, ageMin = 2) => ({
    date: now - ageMin * min,
    mgdl,
    direction,
  });

  it("takes a single or a double arrow as fast, and nothing slower", () => {
    for (const direction of ["SingleUp", "DoubleUp"]) {
      expect(decideTrend(trend(), going(160, direction), now), direction).toBe("rising");
    }
    for (const direction of ["SingleDown", "DoubleDown"]) {
      expect(decideTrend(trend(), going(110, direction), now), direction).toBe("falling");
    }
    for (const direction of ["FortyFiveUp", "Flat", "FortyFiveDown", "NOT COMPUTABLE", ""]) {
      expect(decideTrend(trend(), going(160, direction), now), direction).toBeNull();
      expect(decideTrend(trend(), going(110, direction), now), direction).toBeNull();
    }
  });

  it("counts rising fast only above its level and falling fast only below its own", () => {
    expect(decideTrend(trend(), going(144, "SingleUp"), now)).toBeNull();
    expect(decideTrend(trend(), going(145, "SingleUp"), now)).toBe("rising");
    expect(decideTrend(trend(), going(126, "SingleDown"), now)).toBeNull();
    expect(decideTrend(trend(), going(125, "SingleDown"), now)).toBe("falling");
    // Each direction looks at its own level only.
    expect(decideTrend(trend(), going(100, "DoubleUp"), now)).toBeNull();
    expect(decideTrend(trend(), going(200, "DoubleDown"), now)).toBeNull();
  });

  it("is off without a level, one at a time", () => {
    const risingOnly = trend({ fallingFastMgdl: null });
    expect(decideTrend(risingOnly, going(110, "DoubleDown"), now)).toBeNull();
    expect(decideTrend(risingOnly, going(160, "SingleUp"), now)).toBe("rising");
    const fallingOnly = trend({ risingFastMgdl: null });
    expect(decideTrend(fallingOnly, going(160, "DoubleUp"), now)).toBeNull();
    expect(decideTrend(fallingOnly, going(110, "SingleDown"), now)).toBe("falling");
  });

  it("does not repeat the same kind within 30 minutes, then does; the other kind goes at once", () => {
    const said = trend({ lastTrendKind: "falling", lastTrendAt: new Date(now - 10 * min) });
    expect(decideTrend(said, going(110, "SingleDown"), now)).toBeNull();
    expect(decideTrend(said, going(160, "SingleUp"), now)).toBe("rising");
    const old = trend({ lastTrendKind: "falling", lastTrendAt: new Date(now - TREND_REPEAT_MS) });
    expect(decideTrend(old, going(110, "SingleDown"), now)).toBe("falling");
  });

  it("is silent without a device token, without a reading, and for a reading that is old", () => {
    expect(decideTrend(trend({ deviceToken: null }), going(110, "DoubleDown"), now)).toBeNull();
    expect(decideTrend(trend(), undefined, now)).toBeNull();
    const old = { date: now - TREND_MAX_AGE_MS, mgdl: 110, direction: "DoubleDown" };
    expect(decideTrend(trend(), old, now)).toBeNull();
    expect(decideTrend(trend(), { ...old, date: old.date + 1 }, now)).toBe("falling");
  });
});
