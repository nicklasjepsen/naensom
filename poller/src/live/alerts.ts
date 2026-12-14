import type { LiveAlertKind, LiveTrendKind } from "@naensom/shared";

/**
 * The low/high reminder's repeat rules (plan 2026-11-08-ios-follower-app §1): one alert when a
 * reading crosses below the low or above the high threshold, again after 30 minutes if it is still
 * out of range, and one alert when the newest reading is 20 minutes old. A reading back in range
 * resets it, so the next crossing alerts again.
 *
 * `alertsOn` is all of it. The low and the high reminder can each be turned off by itself
 * (`lowAlertsOn`, `highAlertsOn`, owner 2026-12-14): a reading past a threshold whose reminder is
 * off counts as in range, so it sends nothing and resets like one. The alert for no new readings
 * goes with `alertsOn`, whichever of the two is on.
 */
export const ALERT_REPEAT_MS = 30 * 60_000;
export const STALE_ALERT_AFTER_MS = 20 * 60_000;

export interface AlertState {
  alertsOn: boolean;
  lowAlertsOn: boolean;
  highAlertsOn: boolean;
  deviceToken: string | null;
  lowMgdl: number;
  highMgdl: number;
  lastAlertKind: string | null;
  lastAlertAt: Date | null;
}

export type AlertDecision = { send: LiveAlertKind } | { reset: true } | null;

/**
 * What to do on this pass. `newest` is the newest reading just read (undefined when the read
 * failed); `newestReadingAt` the newest the relay knows, for the no-new-readings alert.
 */
export function decideAlert(
  state: AlertState,
  newest: { date: number; mgdl: number } | undefined,
  newestReadingAt: number | null,
  now: number,
): AlertDecision {
  if (!state.alertsOn || state.deviceToken === null || newestReadingAt === null) return null;
  if (now - newestReadingAt >= STALE_ALERT_AFTER_MS) {
    return state.lastAlertKind === "stale" ? null : { send: "stale" };
  }
  if (newest === undefined) return null;
  const kind: LiveAlertKind | null =
    state.lowAlertsOn && newest.mgdl < state.lowMgdl
      ? "low"
      : state.highAlertsOn && newest.mgdl > state.highMgdl
        ? "high"
        : null;
  if (kind === null) return state.lastAlertKind === null ? null : { reset: true };
  if (state.lastAlertKind !== kind) return { send: kind };
  const last = state.lastAlertAt?.getTime();
  if (last === undefined || now - last >= ALERT_REPEAT_MS) return { send: kind };
  return null;
}

/**
 * The rising-fast and falling-fast reminders (owner, 2026-12-03). "Fast" is the arrow the site
 * reports, the one the app and the Live Activity draw: a single or a double arrow, which a Dexcom
 * sends from 2 mg/dL (0.1 mmol/L) a minute. Each has its own level and is off without one: rising
 * fast counts only above `risingFastMgdl`, falling fast only below `fallingFastMgdl`. The same
 * kind is not sent again for 30 minutes, however the arrow flickers in between. They run beside
 * the low/high reminder and do not need `alertsOn`.
 */
export const TREND_REPEAT_MS = 30 * 60_000;
/** A reading older than this says nothing about where the value is going now. */
export const TREND_MAX_AGE_MS = 15 * 60_000;

const RISING_FAST = new Set(["SingleUp", "DoubleUp", "TripleUp"]);
const FALLING_FAST = new Set(["SingleDown", "DoubleDown", "TripleDown"]);

export interface TrendState {
  deviceToken: string | null;
  risingFastMgdl: number | null;
  fallingFastMgdl: number | null;
  lastTrendKind: string | null;
  lastTrendAt: Date | null;
}

/** The reminder to send for the newest reading, or null. A site that sends no direction gets none. */
export function decideTrend(
  state: TrendState,
  newest: { date: number; mgdl: number; direction: string } | undefined,
  now: number,
): LiveTrendKind | null {
  if (state.deviceToken === null || newest === undefined) return null;
  if (now - newest.date >= TREND_MAX_AGE_MS) return null;
  let kind: LiveTrendKind | null = null;
  if (
    RISING_FAST.has(newest.direction) &&
    state.risingFastMgdl !== null &&
    newest.mgdl > state.risingFastMgdl
  ) {
    kind = "rising";
  } else if (
    FALLING_FAST.has(newest.direction) &&
    state.fallingFastMgdl !== null &&
    newest.mgdl < state.fallingFastMgdl
  ) {
    kind = "falling";
  }
  if (kind === null) return null;
  const last = state.lastTrendAt?.getTime();
  if (state.lastTrendKind === kind && last !== undefined && now - last < TREND_REPEAT_MS) {
    return null;
  }
  return kind;
}
