import {
  createLogger,
  LiveReview,
  liveSecretName,
  NightscoutError,
  REVIEW_DAILY_CAP,
  serializeNightscoutCredential,
  type ReviewData,
} from "@naensom/shared";
import { FakeAiProvider } from "@naensom/shared/ai/fake";
import { findDoseNow, namesSettingChange } from "@naensom/shared/ai/review/guard";
import { FIXTURE_NOW, fortnightSource, nightLows, steady } from "@naensom/shared/review/fixture";
import { MemorySecrets } from "@naensom/shared/secrets/memory";
import { describe, expect, it } from "vitest";

import { hashDeviceSecret, RateLimiter, type LiveHttpRequest } from "./register";
import {
  createLiveReviewHandler,
  createReviewReader,
  demoReview,
  MemoryReviewCallStore,
  REVIEW_HOST_DAILY_CAP,
  reviewCalls,
  reviewOpenFor,
  reviewSettings,
  type ReviewDeps,
} from "./review";
import { MemoryLiveStore, type LiveRow } from "./store";

const ID = "0b5c1f7e-3a1d-4c55-9e0a-2f7a7d0e9b11";
const SECRET = "fixture-device-secret-0123456789abcdef";
const HOST = "ns.example.org";

function row(patch: Partial<LiveRow> = {}): LiveRow {
  const at = new Date(FIXTURE_NOW);
  return {
    id: ID,
    deviceSecretHash: hashDeviceSecret(SECRET),
    isDemo: false,
    nightscoutHost: HOST,
    tokenSecretRef: liveSecretName(ID),
    apnsEnvironment: "sandbox",
    pushToStartToken: null,
    activityPushToken: null,
    activityStartedAt: null,
    deviceToken: null,
    unit: "mmolL",
    language: "da",
    urgentLowMgdl: 55,
    lowMgdl: 70,
    highMgdl: 180,
    urgentHighMgdl: 250,
    alertsOn: true,
    lowAlertsOn: true,
    highAlertsOn: true,
    lastAlertKind: null,
    lastAlertAt: null,
    risingFastMgdl: null,
    fallingFastMgdl: null,
    lastTrendKind: null,
    lastTrendAt: null,
    lastReadingAt: null,
    lastPushAt: null,
    nextCheckAt: at,
    failures: 0,
    createdAt: at,
    lastSeenAt: at,
    ...patch,
  };
}

function request(json: unknown, headers: Record<string, string> = {}): LiveHttpRequest {
  const all: Record<string, string> = { "x-device-secret": SECRET, ...headers };
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    text: () => Promise.resolve(typeof json === "string" ? json : JSON.stringify(json)),
  };
}
const ask = { subscriptionId: ID, timezone: "UTC" };

const answer = {
  observations: ["Mellem 03:00 og 06:00 er der lave værdier på 5 af de 14 dage."],
  proposals: [
    {
      setting: "basal",
      from: "03:00",
      current: 0.5,
      proposed: 0.45,
      reason: "Lave værdier på 5 af de 14 dage.",
    },
  ],
  other: [],
  noProposalReason: "",
};
const json = (value: unknown) => ({ kind: "json" as const, json: value, model: "fixture" });

function dataOf(source: ReturnType<typeof fortnightSource>): ReviewData {
  return {
    readings: source.readings,
    boluses: source.boluses,
    basal: source.basal,
    profile: source.profile,
    history: source.history ?? [],
  };
}

async function setup(
  options: {
    rows?: LiveRow[];
    env?: Record<string, string>;
    answers?: unknown[];
    read?: ReviewDeps["read"];
    provider?: boolean;
  } = {},
) {
  const store = new MemoryLiveStore();
  for (const r of options.rows ?? [row()]) await store.create(r);
  const calls = new MemoryReviewCallStore();
  const fake = new FakeAiProvider((options.answers ?? [answer, answer]).map(json));
  const lines: Record<string, unknown>[] = [];
  let reads = 0;
  const settings = reviewSettings(
    options.env ?? { LIVE_REVIEW_PROVIDER: "anthropic", LIVE_REVIEW_HOSTS: HOST },
  );
  const handler = createLiveReviewHandler({
    store,
    calls,
    settings,
    provider: options.provider === false ? undefined : fake,
    read: async (r, from, to) => {
      reads += 1;
      if (options.read) return options.read(r, from, to);
      return dataOf(fortnightSource(nightLows));
    },
    requests: new RateLimiter(100, 60_000),
    now: () => FIXTURE_NOW,
    log: createLogger((line) => lines.push(JSON.parse(line) as Record<string, unknown>)),
  });
  return { handler, calls, fake, lines, reads: () => reads, store };
}

describe("the review's settings", () => {
  it("is off without a provider, and open to the listed hosts and the demo only", () => {
    const off = reviewSettings({ LIVE_REVIEW_HOSTS: HOST });
    expect(reviewOpenFor(off, row())).toBe(false);
    expect(reviewOpenFor(off, row({ isDemo: true, nightscoutHost: null }))).toBe(false);
    const on = reviewSettings({
      LIVE_REVIEW_PROVIDER: " anthropic ",
      LIVE_REVIEW_HOSTS: "NS.example.org, other.example.org",
    });
    expect(on.provider).toBe("anthropic");
    expect(reviewOpenFor(on, row())).toBe(true);
    expect(reviewOpenFor(on, row({ nightscoutHost: "Other.Example.org" }))).toBe(true);
    expect(reviewOpenFor(on, row({ nightscoutHost: "stranger.example.org" }))).toBe(false);
    expect(reviewOpenFor(on, row({ isDemo: true, nightscoutHost: null }))).toBe(true);
    expect(reviewOpenFor(reviewSettings({ LIVE_REVIEW_PROVIDER: "anthropic" }), row())).toBe(false);
  });
});

describe("POST /api/live/review", () => {
  it("answers a review whose proposals passed the checks, and counts it", async () => {
    const { handler, calls, fake } = await setup();
    const response = await handler(request(ask));
    expect(response.status).toBe(200);
    const review = LiveReview.parse(response.jsonBody);
    expect(review).toMatchObject({
      madeAt: new Date(FIXTURE_NOW).toISOString(),
      days: 14,
      glucoseUnit: "mmolL",
      droppedProposals: 0,
      proposals: [{ setting: "basal", from: "03:00", to: "06:00", current: 0.5, proposed: 0.45 }],
    });
    expect(fake.calls).toHaveLength(1);
    expect(calls.rows).toMatchObject([
      { subscriptionId: ID, nightscoutHost: HOST, ok: true, model: "fixture" },
    ]);
  });

  it("sends the model figures only, and the records only when the phone says its user agreed", async () => {
    const sent = async (body: unknown) => {
      const { handler, fake } = await setup();
      expect((await handler(request(body))).status).toBe(200);
      const call = fake.calls[0];
      if (call?.kind !== "complete") throw new Error("not a completion");
      const content = call.request.messages[0]?.content[0];
      if (content?.type !== "text") throw new Error("not text");
      return JSON.parse(content.text) as { data?: { glucose: unknown[] }[] };
    };
    expect((await sent(ask)).data).toBeUndefined();
    expect((await sent({ ...ask, records: false })).data).toBeUndefined();
    const agreed = await sent({ ...ask, records: true });
    expect(agreed.data?.[1]?.glucose).toHaveLength(288);
    // The log says which of the two it was, and nothing of what was sent.
    const { handler, lines } = await setup();
    await handler(request({ ...ask, records: true }));
    expect(lines.at(-1)).toMatchObject({ msg: "live.review", code: "ok-records", count: 1 });
    expect(JSON.stringify(lines)).not.toContain("glucose");
  });

  it("needs the device secret, and answers a missing phone the same", async () => {
    const { handler, reads } = await setup();
    for (const bad of [
      request(ask, { "x-device-secret": "wrong" }),
      request({ ...ask, subscriptionId: "11111111-2222-3333-4444-555555555555" }),
    ]) {
      const response = await handler(bad);
      expect([response.status, response.jsonBody]).toEqual([401, { error: "bad-device-secret" }]);
    }
    expect(reads()).toBe(0);
  });

  it("refuses a body that is not the contract, or a time zone that is none", async () => {
    const { handler } = await setup();
    for (const bad of ["{", { subscriptionId: ID }, { ...ask, timezone: "Mars/Olympus" }]) {
      expect((await handler(request(bad))).jsonBody).toEqual({ error: "validation" });
    }
  });

  it("is off without a provider, and closed to a site that is not listed", async () => {
    const off = await setup({ env: { LIVE_REVIEW_HOSTS: HOST } });
    expect([(await off.handler(request(ask))).status, off.reads()]).toEqual([404, 0]);
    const unset = await setup({ provider: false });
    expect((await unset.handler(request(ask))).jsonBody).toEqual({ error: "off" });
    const closed = await setup({
      env: { LIVE_REVIEW_PROVIDER: "anthropic", LIVE_REVIEW_HOSTS: "other.example.org" },
    });
    const response = await closed.handler(request(ask));
    expect([response.status, response.jsonBody]).toEqual([403, { error: "not-allowed" }]);
    expect([closed.reads(), closed.fake.calls.length]).toEqual([0, 0]);
  });

  it("gives the demo a made-up review with no site read, no model call and no count", async () => {
    const demo = row({ isDemo: true, nightscoutHost: null, tokenSecretRef: null, language: "en" });
    const { handler, calls, fake, reads } = await setup({ rows: [demo] });
    const response = await handler(request(ask));
    expect(response.status).toBe(200);
    expect(LiveReview.parse(response.jsonBody).proposals).toHaveLength(2);
    expect([reads(), fake.calls.length, calls.rows.length]).toEqual([0, 0, 0]);
    expect(demoReview(row(), FIXTURE_NOW).observations[0]).toContain("14 dage");
    expect(demoReview(demo, FIXTURE_NOW).observations[0]).toContain("14 days");
  });

  it("holds the demo's made-up review to the review's own text rules", () => {
    for (const language of ["da", "en"] as const) {
      const review = demoReview({ ...row(), language }, FIXTURE_NOW);
      for (const text of [...review.observations, ...review.other])
        expect([text, findDoseNow(text), namesSettingChange(text)]).toEqual([text, null, false]);
      for (const proposal of review.proposals)
        expect([
          proposal.reason,
          findDoseNow(proposal.reason),
          namesSettingChange(proposal.reason),
        ]).toEqual([proposal.reason, null, false]);
    }
  });

  it("stops at three reviews a day for a phone, before reading the site again", async () => {
    const { handler, calls, reads } = await setup({
      answers: Array.from({ length: 8 }, () => answer),
    });
    for (let index = 0; index < REVIEW_DAILY_CAP; index += 1) {
      expect((await handler(request(ask))).status).toBe(200);
    }
    const response = await handler(request(ask));
    expect([response.status, response.jsonBody]).toEqual([429, { error: "cap-reached" }]);
    expect([reads(), calls.rows.length]).toEqual([REVIEW_DAILY_CAP, REVIEW_DAILY_CAP]);
  });

  it("lets no two reviews at the same moment both take a site's last place", async () => {
    const store = new MemoryReviewCallStore();
    const target = { id: "phone-a", nightscoutHost: "site.example" };
    const ts = new Date(FIXTURE_NOW);
    const from = new Date(FIXTURE_NOW - 60_000);
    for (let index = 0; index < REVIEW_HOST_DAILY_CAP - 1; index += 1) {
      await store.create({
        subscriptionId: `earlier-${String(index)}`,
        nightscoutHost: target.nightscoutHost,
        provider: "fake",
        model: "",
        ok: true,
        ms: 1,
        ts,
      });
    }
    const reserve = (id: string) =>
      reviewCalls(store, { ...target, id }).reserve({
        from,
        cap: REVIEW_DAILY_CAP,
        row: { spaceId: id, use: "review", role: "insight", provider: "fake", ts },
      } as unknown as Parameters<ReturnType<typeof reviewCalls>["reserve"]>[0]);
    const both = await Promise.all([reserve("phone-a"), reserve("phone-b")]);
    expect(both.filter((r) => r.allowed).length).toBeLessThanOrEqual(1);
    // A refused review leaves no row behind to count against the next one.
    expect(store.rows.length).toBeLessThanOrEqual(REVIEW_HOST_DAILY_CAP);
    const free = store.rows.length < REVIEW_HOST_DAILY_CAP;
    expect((await reserve("phone-c")).allowed).toBe(free);
    expect(store.rows.length).toBeLessThanOrEqual(REVIEW_HOST_DAILY_CAP);
  });

  it("counts a review that needed a second answer once, and a site's phones together", async () => {
    const invented = { ...answer, observations: ["Det er 37 % bedre."] };
    const again = await setup({ answers: [invented, answer] });
    expect((await again.handler(request(ask))).status).toBe(200);
    expect([again.fake.calls.length, again.calls.rows.length]).toEqual([2, 1]);

    const phones = Array.from({ length: 3 }, (_, index) =>
      row({ id: `${ID.slice(0, -1)}${String(index)}` }),
    );
    const shared = await setup({ rows: phones, answers: Array.from({ length: 12 }, () => answer) });
    const statuses: number[] = [];
    for (const phone of phones) {
      for (let index = 0; index < REVIEW_DAILY_CAP; index += 1) {
        const response = await shared.handler(request({ ...ask, subscriptionId: phone.id }));
        statuses.push(response.status ?? 0);
      }
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(REVIEW_HOST_DAILY_CAP);
    expect(statuses.slice(REVIEW_HOST_DAILY_CAP)).toEqual([429, 429, 429]);
  });

  it("forgets the count of a day that is over", async () => {
    const { handler, calls } = await setup();
    for (let index = 0; index < REVIEW_DAILY_CAP; index += 1) {
      await calls.create({
        subscriptionId: ID,
        nightscoutHost: HOST,
        provider: "fake",
        model: "fixture",
        ok: true,
        ms: 1,
        ts: new Date(FIXTURE_NOW - 60_000),
      });
    }
    expect((await handler(request(ask))).status).toBe(200);
    await calls.create({
      subscriptionId: ID,
      nightscoutHost: HOST,
      provider: "fake",
      model: "",
      ok: true,
      ms: 1,
      ts: new Date(FIXTURE_NOW - 8 * 24 * 60 * 60_000),
    });
    await handler(request(ask));
    expect(calls.rows.every((r) => r.ts.getTime() > FIXTURE_NOW - 7 * 24 * 60 * 60_000)).toBe(true);
  });

  it("says so when the site cannot be read, has no profile or too little data", async () => {
    const cases: [ReviewDeps["read"], number, string][] = [
      [() => Promise.reject(new NightscoutError("401", 401)), 422, "nightscout-refused"],
      [() => Promise.reject(new NightscoutError("Timeout", 0)), 422, "nightscout-unreachable"],
      [() => Promise.reject(new Error("boom")), 422, "nightscout-unreachable"],
      [
        () => Promise.resolve({ ...dataOf(fortnightSource(steady)), profile: null }),
        422,
        "no-profile",
      ],
      [
        () => Promise.resolve({ ...dataOf(fortnightSource(steady)), readings: [] }),
        409,
        "too-little-data",
      ],
    ];
    for (const [read, status, code] of cases) {
      const { handler, fake, calls } = await setup({ read });
      const response = await handler(request(ask));
      expect([response.status, response.jsonBody]).toEqual([status, { error: code }]);
      expect([fake.calls.length, calls.rows.length]).toEqual([0, 0]);
    }
  });

  it("answers ai-rejected when no answer passes, and ai-unavailable when the model fails", async () => {
    const dose = { ...answer, other: ["Det svarer til 2 E mere."] };
    const refused = await setup({ answers: [dose, dose] });
    const response = await refused.handler(request(ask));
    expect([response.status, response.jsonBody]).toEqual([502, { error: "ai-rejected" }]);
    expect(refused.calls.rows).toMatchObject([{ ok: false }]);
    const down = await setup({ answers: [] });
    expect((await down.handler(request(ask))).status).toBe(503);
  });

  it("runs one review at a time for a phone", async () => {
    let release: (data: ReviewData) => void = () => undefined;
    const waiting = new Promise<ReviewData>((resolve) => {
      release = resolve;
    });
    const { handler } = await setup({ read: () => waiting });
    const first = handler(request(ask));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await handler(request(ask))).jsonBody).toEqual({ error: "rate-limited" });
    release(dataOf(fortnightSource(nightLows)));
    expect((await first).status).toBe(200);
  });

  it("logs the outcome and counts, never a figure, an address or a sentence of the review", async () => {
    const { handler, lines } = await setup();
    await handler(request(ask));
    const text = JSON.stringify(lines);
    expect(lines.at(-1)).toMatchObject({
      msg: "live.review",
      subscriptionId: ID,
      code: "ok",
      count: 1,
    });
    for (const secret of [HOST, "0.45", "03:00", "Lave", SECRET])
      expect(text).not.toContain(secret);
  });
});

describe("the review reader", () => {
  it("reads the site with the stored credential, and nothing without one", async () => {
    const secrets = new MemorySecrets();
    await secrets.set(
      liveSecretName(ID),
      serializeNightscoutCredential({ url: `https://${HOST}`, token: "fixture-token" }),
    );
    // Which paths it reads is the adapter's own test (shared, review-source.test.ts).
    const seen: string[] = [];
    const header = ["api", "secret"].join("-");
    const read = createReviewReader({
      secrets,
      fetch: (input, init) => {
        seen.push(
          `${init?.method ?? "GET"} ${new URL(String(input)).host} ${init?.headers?.[header] ?? ""}`,
        );
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve("[]") });
      },
    });
    const stored = row({ tokenSecretRef: (await secrets.list("live-"))[0]?.name ?? null });
    const data = await read(stored, new Date(FIXTURE_NOW - 2 * 86_400_000), new Date(FIXTURE_NOW));
    expect(data).toEqual({ readings: [], boluses: [], basal: [], profile: null, history: [] });
    expect(seen.length).toBeGreaterThan(3);
    expect(new Set(seen)).toEqual(new Set([`GET ${HOST} fixture-token`]));
    await expect(
      read(row({ tokenSecretRef: null }), new Date(0), new Date(1)),
    ).rejects.toBeInstanceOf(NightscoutError);
  });
});
