// The countdown's words, as pure functions: how far away a change is, in the one unit a person
// would say ("in 1 day", "in 5 hours"), and when the last one was.
import type { AppLocale } from "@/lib/i18n/routing";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Unit = "day" | "hour" | "minute";

export type Countdown =
  | { kind: "unknown" }
  | { kind: "now" }
  | { kind: "due"; value: number; unit: Unit }
  | { kind: "overdue"; value: number; unit: Unit }
  /** Expired and still working (a sensor's grace period): the time until it stops. */
  | { kind: "grace"; value: number; unit: Unit }
  /** The grace period is over: the time since it stopped. */
  | { kind: "stopped"; value: number; unit: Unit };

/** A distance in one unit: whole days from 22 hours (rounded), hours from an hour, else minutes. */
function scale(distance: number): { value: number; unit: Unit } {
  if (distance >= 22 * HOUR) return { value: Math.max(1, Math.round(distance / DAY)), unit: "day" };
  if (distance >= HOUR) return { value: Math.round(distance / HOUR), unit: "hour" };
  return { value: Math.max(1, Math.round(distance / MINUTE)), unit: "minute" };
}

/**
 * The distance to `dueAt` in one unit: whole days from 22 hours (rounded, so 30 hours is "1 day"
 * and 40 hours "2 days"), hours from an hour, minutes below that; within a minute either way it
 * is "now". Past the due time it is the same scale, overdue.
 *
 * A part with a grace period (`endsAt`, a sensor that keeps working some hours after it expires)
 * is never overdue: from the due time it is in its grace, counted to `endsAt`, and after that it
 * has stopped, counted from `endsAt`.
 */
export function countdownTo(dueAt: string | undefined, now: Date, endsAt?: string): Countdown {
  if (dueAt === undefined) return { kind: "unknown" };
  const ms = Date.parse(dueAt) - now.getTime();
  if (Number.isNaN(ms)) return { kind: "unknown" };
  const left = endsAt === undefined ? Number.NaN : Date.parse(endsAt) - now.getTime();
  if (!Number.isNaN(left) && ms < MINUTE) {
    if (Math.abs(left) < MINUTE) return { kind: "now" };
    return { kind: left > 0 ? "grace" : "stopped", ...scale(Math.abs(left)) };
  }
  const distance = Math.abs(ms);
  if (distance < MINUTE) return { kind: "now" };
  return { kind: ms > 0 ? "due" : "overdue", ...scale(distance) };
}

/** True from the due time on: the row then reads in the stronger ink. */
export function isPastDue(countdown: Countdown): boolean {
  return countdown.kind !== "unknown" && countdown.kind !== "due";
}

const intlLocale = (locale: AppLocale) => (locale === "da" ? "da-DK" : "en-GB");

/** "om 1 dag" / "in 1 day", or "for 3 timer siden" / "3 hours ago", in the reader's language. */
export function relativeText(countdown: Countdown, locale: AppLocale): string {
  if (countdown.kind === "unknown" || countdown.kind === "now") return "";
  const ahead = countdown.kind === "due" || countdown.kind === "grace";
  const signed = ahead ? countdown.value : -countdown.value;
  return new Intl.RelativeTimeFormat(intlLocale(locale), { numeric: "always" }).format(
    signed,
    countdown.unit,
  );
}

/** "lør. 14. nov. 09:12" / "Sat 14 Nov 09:12" in the space's zone: the change's own time. */
export function changeTime(iso: string, timeZone: string, locale: AppLocale): string {
  const at = new Date(iso);
  const day = new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  }).format(at);
  const clock = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(at);
  return `${day} ${clock}`;
}
