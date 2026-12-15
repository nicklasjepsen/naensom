import type { HttpResponseInit } from "@azure/functions";
import {
  HttpError,
  LiveReview,
  LiveReviewRequest,
  NightscoutError,
  NightscoutReviewSource,
  parseNightscoutCredential,
  REVIEW_DAILY_CAP,
  REVIEW_DAYS,
  type FetchLike,
  type LiveReviewError,
  type LiveReviewErrorCode,
  type Logger,
  type PrismaClient,
  type ReviewData,
  type Secrets,
} from "@naensom/shared";
import { CappedAiProvider, type AiCallRepository, type AiProvider } from "@naensom/shared/ai";
import { reviewGuard } from "@naensom/shared/ai/review/guard";
import { writeReview } from "@naensom/shared/ai/review/review";
import { buildReviewInput } from "@naensom/shared/review/stats";

import demoText from "./demo-review.json";
import {
  clientIp,
  DEVICE_SECRET_HEADER,
  deviceSecretMatches,
  MAX_BODY_BYTES,
  type LiveHttpRequest,
  type RateLimiter,
} from "./register";
import type { LiveRow, LiveStore } from "./store";

/**
 * `POST /api/live/review` (plan 2026-12-14-ios-advisory-review §5): the iPhone app asks for an
 * advisory review of the last fourteen days. The relay reads the phone's Nightscout site with the
 * credential it already holds, computes figures, asks the model, checks every proposal, and
 * answers the review. Nothing of the readings or the review is stored or logged: a log line here
 * carries the subscription id, an outcome code and counts.
 *
 * Off unless a provider is set (`LIVE_REVIEW_PROVIDER`), and open only to the Nightscout hosts on
 * `LIVE_REVIEW_HOSTS` and to the demo, which gets a made-up review and no model call.
 */

export const REVIEW_READ_TIMEOUT_MS = 20_000;
/** Reviews one Nightscout site's followers may ask for in a day, whatever the phone. */
export const REVIEW_HOST_DAILY_CAP = REVIEW_DAILY_CAP * 2;
/** Rows of the cap table older than this are deleted when a review is asked for. */
export const REVIEW_CALL_KEEP_MS = 7 * 24 * 60 * 60_000;
/**
 * The model is asked a second time only when its first answer came this fast: the whole answer
 * has to leave inside Azure's 230 seconds for an HTTP function (`MODEL_TIMEOUT_MS` in
 * `functions/live-review.ts` is one call's own deadline).
 */
export const REVIEW_RETRY_WITHIN_MS = 70_000;
const DAY_MS = 24 * 60 * 60_000;

export interface ReviewSettings {
  /** The AI provider's id, or undefined when the review is off. */
  provider: string | undefined;
  /** Nightscout hosts the review is open to, lower case. */
  hosts: ReadonlySet<string>;
}

export function reviewSettings(env: Readonly<Record<string, string | undefined>>): ReviewSettings {
  const provider = env.LIVE_REVIEW_PROVIDER?.trim();
  return {
    provider: provider === undefined || provider === "" ? undefined : provider,
    hosts: new Set(
      (env.LIVE_REVIEW_HOSTS ?? "")
        .split(/[\s,]+/)
        .map((host) => host.trim().toLowerCase())
        .filter((host) => host !== ""),
    ),
  };
}

/** Whether a phone gets the review: the answer `live-register` gives as `reviewOn`. */
export function reviewOpenFor(
  settings: ReviewSettings,
  row: Pick<LiveRow, "isDemo" | "nightscoutHost">,
): boolean {
  if (settings.provider === undefined) return false;
  if (row.isDemo) return true;
  return row.nightscoutHost !== null && settings.hosts.has(row.nightscoutHost.toLowerCase());
}

/** One review a phone asked for: what the daily cap counts. No part of a review. */
export interface ReviewCallRow {
  id: string;
  subscriptionId: string;
  nightscoutHost: string;
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  ts: Date;
}

export interface ReviewCallStore {
  count(
    where: { subscriptionId: string } | { nightscoutHost: string },
    from: Date,
  ): Promise<number>;
  create(row: Omit<ReviewCallRow, "id">): Promise<string>;
  finish(id: string, result: Pick<ReviewCallRow, "model" | "ok" | "ms">): Promise<void>;
  remove(id: string): Promise<void>;
  prune(before: Date): Promise<void>;
}

export class MemoryReviewCallStore implements ReviewCallStore {
  readonly rows: ReviewCallRow[] = [];
  private next = 0;
  count(where: { subscriptionId: string } | { nightscoutHost: string }, from: Date) {
    return Promise.resolve(
      this.rows.filter(
        (row) =>
          row.ts >= from &&
          ("subscriptionId" in where
            ? row.subscriptionId === where.subscriptionId
            : row.nightscoutHost === where.nightscoutHost),
      ).length,
    );
  }
  create(row: Omit<ReviewCallRow, "id">) {
    this.next += 1;
    const id = String(this.next);
    this.rows.push({ ...row, id });
    return Promise.resolve(id);
  }
  finish(id: string, result: Pick<ReviewCallRow, "model" | "ok" | "ms">) {
    const row = this.rows.find((r) => r.id === id);
    if (row) Object.assign(row, result);
    return Promise.resolve();
  }
  remove(id: string) {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index !== -1) this.rows.splice(index, 1);
    return Promise.resolve();
  }
  prune(before: Date) {
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      if ((this.rows[index]?.ts ?? before) < before) this.rows.splice(index, 1);
    }
    return Promise.resolve();
  }
}

/**
 * Whether the phone and its site still have a review left since `from`. `taken` is 1 when the
 * review asking has already written its own row, which the counts then include.
 */
async function underCap(
  store: ReviewCallStore,
  row: ReviewTarget,
  from: Date,
  taken: 0 | 1 = 0,
): Promise<boolean> {
  const [phone, host] = await Promise.all([
    store.count({ subscriptionId: row.id }, from),
    store.count({ nightscoutHost: row.nightscoutHost }, from),
  ]);
  return phone - taken < REVIEW_DAILY_CAP && host - taken < REVIEW_HOST_DAILY_CAP;
}

interface ReviewTarget {
  id: string;
  nightscoutHost: string;
}

/**
 * The capped provider's call log for one review: the first model call counts the review against
 * the cap and writes its row; a second call for the same review (the service asks once more after
 * a refused answer) is the same review and the same row.
 */
export function reviewCalls(store: ReviewCallStore, row: ReviewTarget): AiCallRepository {
  let id: string | undefined;
  return {
    async reserve(input) {
      if (id !== undefined) return { id, allowed: true };
      // Written first and counted after, so two reviews for one site at the same moment (two
      // phones, or two instances of the Function App) cannot both find the last place free: each
      // sees the other's row. At the very edge both may be refused; neither gets past the cap.
      const written = await store.create({
        subscriptionId: row.id,
        nightscoutHost: row.nightscoutHost,
        provider: input.row.provider,
        model: "",
        ok: false,
        ms: 0,
        ts: input.row.ts,
      });
      if (!(await underCap(store, row, input.from, 1))) {
        await store.remove(written);
        return { id: "", allowed: false };
      }
      id = written;
      return { id, allowed: true };
    },
    async finish(callId, result) {
      if (callId !== "") await store.finish(callId, result);
    },
    count: (window) => store.count({ subscriptionId: row.id }, window.from),
  };
}

export type ReadReviewData = (row: LiveRow, from: Date, to: Date) => Promise<ReviewData>;

/** Reads the subscription's site with its stored credential. Nothing read is cached or kept. */
export function createReviewReader(options: {
  secrets: Pick<Secrets, "get">;
  fetch?: FetchLike;
  log?: Logger;
}): ReadReviewData {
  return async (row, from, to) => {
    const ref = row.tokenSecretRef;
    const value = ref === null ? undefined : await options.secrets.get(ref);
    if (value === undefined) throw new NightscoutError("NoCredential", 0);
    const credential = parseNightscoutCredential(value);
    const source = new NightscoutReviewSource({
      url: credential.url,
      token: credential.token,
      timeoutMs: REVIEW_READ_TIMEOUT_MS,
      now: () => to,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.log === undefined ? {} : { log: options.log }),
    });
    return source.read(from, to);
  };
}

/** The demo's review: made-up, the same every time, with no model call and no site read. */
export function demoReview(row: Pick<LiveRow, "language" | "unit">, now: number): LiveReview {
  const text = row.language === "da" ? demoText.da : demoText.en;
  return LiveReview.parse({
    madeAt: new Date(now).toISOString(),
    days: REVIEW_DAYS,
    coveragePct: 96,
    glucoseUnit: row.unit,
    observations: text.observations,
    proposals: [
      {
        setting: "basal",
        from: "03:00",
        to: "06:00",
        current: 0.5,
        proposed: 0.45,
        reason: text.nightReason,
      },
      {
        setting: "carbRatio",
        from: "06:00",
        to: "11:00",
        current: 8.5,
        proposed: 8,
        reason: text.breakfastReason,
      },
    ],
    droppedProposals: 0,
    other: text.other,
    noProposalReason: null,
  });
}

export interface ReviewDeps {
  store: LiveStore;
  calls: ReviewCallStore;
  settings: ReviewSettings;
  /** The provider `settings.provider` names, or undefined when it is not configured. */
  provider: AiProvider | undefined;
  read: ReadReviewData;
  requests: RateLimiter;
  now: () => number;
  log: Logger;
}

const error = (status: number, code: LiveReviewErrorCode): HttpResponseInit => {
  const body: LiveReviewError = { error: code };
  return { status, jsonBody: body };
};

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function createLiveReviewHandler(deps: ReviewDeps) {
  // One review at a time for a phone: the cap is counted, then written, and two at once would
  // both be counted before either is written.
  const running = new Set<string>();

  const review = async (
    row: LiveRow,
    timezone: string,
    records: boolean,
  ): Promise<HttpResponseInit> => {
    const now = deps.now();
    if (row.isDemo) return { status: 200, jsonBody: demoReview(row, now) };
    const host = row.nightscoutHost;
    if (host === null || !reviewOpenFor(deps.settings, row)) return error(403, "not-allowed");
    const provider = deps.provider;
    if (provider === undefined) return error(404, "off");

    const dayStart = new Date(Math.floor(now / DAY_MS) * DAY_MS);
    await deps.calls.prune(new Date(now - REVIEW_CALL_KEEP_MS));
    const target = { id: row.id, nightscoutHost: host.toLowerCase() };
    // Asked before the site is read, so a phone at its cap costs the site nothing.
    if (!(await underCap(deps.calls, target, dayStart))) return error(429, "cap-reached");

    let data: ReviewData;
    try {
      data = await deps.read(row, new Date(now - REVIEW_DAYS * DAY_MS), new Date(now));
    } catch (cause) {
      const code = cause instanceof NightscoutError ? cause.code : "Network";
      deps.log.warn("live.review-unread", { subscriptionId: row.id, code });
      return error(
        422,
        code === "401" || code === "403" || code === "NoCredential"
          ? "nightscout-refused"
          : "nightscout-unreachable",
      );
    }
    if (data.profile === null) return error(422, "no-profile");
    const stats = buildReviewInput({
      readings: data.readings,
      boluses: data.boluses,
      basal: data.basal,
      profile: data.profile,
      history: data.history,
      // Only on the word of the phone's user: the app asks before it sends this (hard rule "Raw
      // readings", owner 2026-12-15).
      records,
      timezone,
      now,
      unit: row.unit === "mgdL" ? "mgdL" : "mmolL",
      locale: row.language === "da" ? "da" : "en",
    });
    if (!stats.ok) {
      deps.log.info("live.review", { subscriptionId: row.id, code: stats.reason });
      return stats.reason === "no-profile"
        ? error(422, "no-profile")
        : error(409, "too-little-data");
    }

    const capped = new CappedAiProvider(provider, reviewCalls(deps.calls, target), {
      spaceId: row.id,
      // The cap's day is UTC, so the time zone a phone sends cannot move it.
      timezone: "UTC",
      dailyCap: REVIEW_DAILY_CAP,
      use: "review",
      guard: reviewGuard,
      now: () => new Date(deps.now()),
    });
    try {
      const written = await writeReview(capped, stats.input, {
        retryWithinMs: REVIEW_RETRY_WITHIN_MS,
        now: deps.now,
      });
      const body: LiveReview = { ...written.review, madeAt: new Date(deps.now()).toISOString() };
      deps.log.info("live.review", {
        subscriptionId: row.id,
        // `ok-records` when the model was given the records themselves, on the user's word.
        code: records ? "ok-records" : "ok",
        count: body.proposals.length,
      });
      return { status: 200, jsonBody: LiveReview.parse(body) };
    } catch (cause) {
      const code = cause instanceof HttpError ? cause.code : "ai-unavailable";
      deps.log.warn("live.review-failed", { subscriptionId: row.id, code });
      if (code === "ai-cap-reached") return error(429, "cap-reached");
      return code === "ai-rejected" ? error(502, "ai-rejected") : error(503, "ai-unavailable");
    }
  };

  return async (request: LiveHttpRequest): Promise<HttpResponseInit> => {
    if (!deps.requests.take(clientIp(request), deps.now())) return error(429, "rate-limited");
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return error(400, "validation");
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      return error(400, "validation");
    }
    const parsed = LiveReviewRequest.safeParse(json);
    if (!parsed.success || !validTimezone(parsed.data.timezone)) return error(400, "validation");

    const row = await deps.store.get(parsed.data.subscriptionId);
    // A missing subscription and a wrong secret answer the same, so neither is an oracle.
    if (
      row === null ||
      !deviceSecretMatches(request.headers.get(DEVICE_SECRET_HEADER), row.deviceSecretHash)
    ) {
      deps.log.warn("live.review-denied", { code: row === null ? "unknown-id" : "bad-secret" });
      return error(401, "bad-device-secret");
    }
    if (deps.settings.provider === undefined) return error(404, "off");
    if (running.has(row.id)) return error(429, "rate-limited");
    running.add(row.id);
    try {
      return await review(row, parsed.data.timezone, parsed.data.records === true);
    } finally {
      running.delete(row.id);
    }
  };
}

/** The Prisma implementation of the cap table; a schema change that breaks it fails to compile here. */
export class PrismaReviewCallStore implements ReviewCallStore {
  constructor(private readonly db: Pick<PrismaClient, "liveReviewCall">) {}

  count(where: { subscriptionId: string } | { nightscoutHost: string }, from: Date) {
    return this.db.liveReviewCall.count({ where: { ...where, ts: { gte: from } } });
  }

  async create(row: Omit<ReviewCallRow, "id">): Promise<string> {
    const created = await this.db.liveReviewCall.create({ data: row, select: { id: true } });
    return created.id;
  }

  async finish(id: string, result: Pick<ReviewCallRow, "model" | "ok" | "ms">): Promise<void> {
    await this.db.liveReviewCall.updateMany({ where: { id }, data: result });
  }

  async remove(id: string): Promise<void> {
    await this.db.liveReviewCall.deleteMany({ where: { id } });
  }

  async prune(before: Date): Promise<void> {
    await this.db.liveReviewCall.deleteMany({ where: { ts: { lt: before } } });
  }
}
