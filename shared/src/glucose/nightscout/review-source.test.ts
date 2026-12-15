import { describe, expect, it } from "vitest";

import { createLogger } from "../../log";
import { REVIEW_MAX_PAGES, REVIEW_PAGE_COUNT } from "./protocol";
import { NightscoutReviewSource } from "./review-source";
import { NightscoutError } from "./source";
import type { FetchLike } from "./transport";

const BASE = "https://example-ns.example.invalid";
const TOKEN = "fixture-token-xyz";
const to = new Date("2026-11-29T00:00:00.000Z");
const DAY = 86_400_000;
const from = new Date(to.getTime() - 14 * DAY);

/** A profile document as tconnectsync writes one: values as numbers, `dia` as text, mg/dL. */
const pumpProfile = {
  defaultProfile: "Hverdag",
  startDate: "1970-01-01T00:00:00.000Z",
  mills: 1_795_000_000_000,
  units: "mg/dl",
  store: {
    Weekend: {
      dia: "5.0",
      carbratio: [{ time: "00:00", timeAsSeconds: 0, value: 20 }],
      sens: [{ time: "00:00", timeAsSeconds: 0, value: 90 }],
      basal: [{ time: "00:00", timeAsSeconds: 0, value: 0.2 }],
      units: "mg/dl",
    },
    Hverdag: {
      dia: "5.0",
      carbratio: [
        { time: "00:00", timeAsSeconds: 0, value: 12 },
        { time: "06:00", timeAsSeconds: 21_600, value: 8.5 },
      ],
      sens: [{ time: "00:00", timeAsSeconds: 0, value: 54 }],
      basal: [
        { time: "00:00", timeAsSeconds: 0, value: 0.45 },
        { time: "03:00", timeAsSeconds: 10_800, value: 0.5 },
      ],
      target_low: [{ time: "00:00", timeAsSeconds: 0, value: 70 }],
      timezone: "Europe/Copenhagen",
      units: "mg/dl",
    },
  },
};

type Handler = (url: URL) => unknown;
function site(handlers: { entries?: Handler; treatments?: Handler; profile?: Handler }) {
  const calls: { url: URL; method: string; headers: Record<string, string> }[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {} });
    const handler = url.pathname.endsWith("sgv.json")
      ? handlers.entries
      : url.pathname.endsWith("treatments.json")
        ? handlers.treatments
        : handlers.profile;
    const body = handler?.(url) ?? [];
    if (body instanceof Error) return Promise.reject(body);
    const status = typeof body === "number" ? body : 200;
    return Promise.resolve({
      ok: status === 200,
      status,
      text: () => Promise.resolve(typeof body === "number" ? "" : JSON.stringify(body)),
    });
  };
  const lines: string[] = [];
  const source = new NightscoutReviewSource({
    url: BASE,
    token: TOKEN,
    fetch,
    now: () => to,
    log: createLogger((line) => lines.push(line)),
  });
  return { source, calls, lines };
}

describe("NightscoutReviewSource", () => {
  it("reads the entries a day a call, between two times, and keeps doubles", async () => {
    const { source, calls } = site({
      entries: (url) => {
        const start = Number(url.searchParams.get("find[date][$gte]"));
        return [
          { type: "sgv", sgv: 120, date: start + 60_000, direction: "Flat" },
          { type: "sgv", sgv: 120, date: start + 61_000 },
          { type: "mbg", mbg: 100, date: start + 62_000 },
        ];
      },
      profile: () => [pumpProfile],
    });
    const data = await source.read(from, to);
    expect(data.readings).toHaveLength(28);
    expect(data.readings[0]).toEqual({ ts: from.getTime() + 60_000, mgdl: 120 });
    const entries = calls.filter((call) => call.url.pathname === "/api/v1/entries/sgv.json");
    expect(entries).toHaveLength(14);
    for (const call of entries) {
      const start = Number(call.url.searchParams.get("find[date][$gte]"));
      expect(Number(call.url.searchParams.get("find[date][$lt]")) - start).toBe(DAY);
      expect(call.url.searchParams.get("count")).toBe(String(REVIEW_PAGE_COUNT));
    }
  });

  it("only ever sends the allow-listed GETs, with the credential in the header", async () => {
    const { source, calls } = site({ profile: () => [pumpProfile] });
    await source.read(from, to);
    expect(new Set(calls.map((call) => `${call.method} ${call.url.pathname}`))).toEqual(
      new Set([
        "GET /api/v1/profile.json",
        "GET /api/v1/entries/sgv.json",
        "GET /api/v1/treatments.json",
      ]),
    );
    for (const call of calls) {
      expect(call.headers["api-secret"]).toBe(TOKEN);
      expect(call.url.href).not.toContain(TOKEN);
    }
    const types = calls
      .filter((call) => call.url.pathname.endsWith("treatments.json"))
      .map((call) => call.url.searchParams.get("find[eventType]"));
    expect(new Set(types)).toEqual(new Set(["Combo Bolus", "Profile Switch", "Temp Basal"]));
  });

  it("reads the profile in use: the three settings by minute of the day, mg/dL", async () => {
    const { source } = site({ profile: () => [{ ...pumpProfile, mills: 1 }, pumpProfile] });
    expect((await source.read(from, to)).profile).toEqual({
      basal: [
        { minute: 0, value: 0.45 },
        { minute: 180, value: 0.5 },
      ],
      carbRatio: [
        { minute: 0, value: 12 },
        { minute: 360, value: 8.5 },
      ],
      sensitivityMgdl: [{ minute: 0, value: 54 }],
    });
  });

  it("reads a profile typed into Nightscout: values as text, mmol/L, the newest document", async () => {
    const typed = {
      defaultProfile: "Default",
      startDate: "2026-11-01T00:00:00.000Z",
      store: {
        Default: {
          carbratio: [{ time: "00:00", value: "10" }],
          sens: [{ time: "00:00", value: "3" }],
          basal: [{ time: "0:00", value: "0.6" }],
          units: "mmol",
        },
      },
    };
    const older = { ...pumpProfile, mills: undefined, startDate: "2026-01-01T00:00:00.000Z" };
    const { source } = site({ profile: () => [older, typed] });
    const profile = (await source.read(from, to)).profile;
    expect(profile?.basal).toEqual([{ minute: 0, value: 0.6 }]);
    expect(profile?.sensitivityMgdl[0]?.value).toBeCloseTo(54.05, 1);
  });

  describe("which profile is in use", () => {
    const switched = (rows: unknown[]) =>
      site({
        profile: () => [pumpProfile],
        treatments: (url) =>
          url.searchParams.get("find[eventType]") === "Profile Switch" ? rows : [],
      });
    const at = (daysBefore: number) => new Date(to.getTime() - daysBefore * DAY).toISOString();
    const profileSwitch = (profile: string, daysBefore: number, more: object = {}) => ({
      eventType: "Profile Switch",
      created_at: at(daysBefore),
      profile,
      ...more,
    });
    const basalOf = async (rows: unknown[]) => {
      const { source, lines } = switched(rows);
      const data = await source.read(from, to);
      return { basal: data.profile?.basal[0]?.value ?? null, lines };
    };

    it("asks for the switches by type, newest first, and takes the one in force", async () => {
      const { source, calls } = switched([profileSwitch("Weekend", 2)]);
      const data = await source.read(from, to);
      expect(data.profile?.basal).toEqual([{ minute: 0, value: 0.2 }]);
      const asked = calls.filter(
        (call) => call.url.searchParams.get("find[eventType]") === "Profile Switch",
      );
      expect(asked.map((call) => [call.method, call.url.searchParams.get("count")])).toEqual([
        ["GET", "20"],
      ]);
    });

    it("keeps the default when there is no switch, or the newest names it", async () => {
      expect((await basalOf([])).basal).toBe(0.45);
      expect(
        (await basalOf([profileSwitch("Hverdag", 1), profileSwitch("Weekend", 3)])).basal,
      ).toBe(0.45);
    });

    it("looks past a switch for a while that has ended, and not past one still running", async () => {
      // Sixty minutes, two days ago: over. The one before it stands.
      expect(
        (
          await basalOf([
            profileSwitch("Hverdag", 2, { duration: 60 }),
            profileSwitch("Weekend", 3),
          ])
        ).basal,
      ).toBe(0.2);
      expect(
        (
          await basalOf([
            profileSwitch("Weekend", 0.01, { duration: 60 }),
            profileSwitch("Hverdag", 3),
          ])
        ).basal,
      ).toBe(0.2);
      // A switch after the window's end is not yet in force for it.
      expect((await basalOf([profileSwitch("Weekend", -1)])).basal).toBe(0.45);
    });

    it("gives no profile when it cannot tell which is in use, and says why as a code", async () => {
      for (const [rows, code] of [
        [[profileSwitch("Weekend", 1, { percentage: 80 })], "switch-scaled"],
        [[profileSwitch("Hverdag", 1, { timeshift: 2 })], "switch-scaled"],
        [[profileSwitch("Ferie", 1)], "switch-unknown-profile"],
        // The document is from 2026-11-18; a switch from before it may have been overruled.
        [[profileSwitch("Weekend", 13)], "switch-older-than-profile"],
        [[{ eventType: "Profile Switch", created_at: "not a time" }], "switch-unread"],
        [
          Array.from({ length: 20 }, (_, index) =>
            profileSwitch("Weekend", 1 + index / 100, { duration: 5 }),
          ),
          "switch-unread",
        ],
      ] as const) {
        const { basal, lines } = await basalOf([...rows]);
        expect([code, basal]).toEqual([code, null]);
        expect(lines.join("\n")).toContain(`"code":"${code}"`);
        expect(lines.join("\n")).not.toContain("Weekend");
      }
    });

    it("reads the profiles in use over the window: a new document when the pump's profile changes", async () => {
      const before = { ...pumpProfile, defaultProfile: "Weekend", mills: to.getTime() - 20 * DAY };
      const since = { ...pumpProfile, mills: to.getTime() - 6 * DAY };
      const { source, calls } = site({ profile: () => [since, before] });
      const data = await source.read(from, to);
      expect(data.history.map((span) => [span.from, span.profile?.basal[0]?.value])).toEqual([
        [from.getTime(), 0.2],
        [to.getTime() - 6 * DAY, 0.45],
      ]);
      expect(data.profile?.basal[0]?.value).toBe(0.45);
      // Nightscout sends ten documents unless asked for more.
      const asked = calls.find((call) => call.url.pathname.endsWith("/profile.json"));
      expect(asked?.url.searchParams.get("count")).toBe("50");
    });

    it("leaves the time before the oldest document untold, and one span for settings that did not change", async () => {
      const first = { ...pumpProfile, mills: to.getTime() - 9 * DAY };
      const rewritten = { ...pumpProfile, mills: to.getTime() - 3 * DAY };
      const { source } = site({ profile: () => [rewritten, first] });
      const data = await source.read(from, to);
      expect(
        data.history.map((span) => [span.from, span.profile?.basal[0]?.value ?? null]),
      ).toEqual([
        [from.getTime(), null],
        [to.getTime() - 9 * DAY, 0.45],
      ]);
    });

    it("follows the switches through the window, and leaves a span untold when it cannot say", async () => {
      const rows = [
        profileSwitch("Weekend", 10, { duration: 2 * 1440 }),
        profileSwitch("Hverdag", 5, { duration: 1440, percentage: 80 }),
      ];
      // A document from long before the window, so only the switches move the profile.
      const { source, lines } = site({
        profile: () => [{ ...pumpProfile, mills: 1 }],
        treatments: (url) =>
          url.searchParams.get("find[eventType]") === "Profile Switch" ? rows : [],
      });
      const data = await source.read(from, to);
      expect(
        data.history.map((span) => [span.from, span.profile?.basal[0]?.value ?? null]),
      ).toEqual([
        [from.getTime(), 0.45],
        [to.getTime() - 10 * DAY, 0.2],
        [to.getTime() - 8 * DAY, 0.45],
        [to.getTime() - 5 * DAY, null],
        [to.getTime() - 4 * DAY, 0.45],
      ]);
      expect(data.profile?.basal[0]?.value).toBe(0.45);
      // Only what holds now is worth a line in the log.
      expect(lines.join("\n")).not.toContain("profile-undecided");
    });

    it("does not read past a profile document it cannot read", async () => {
      const first = { ...pumpProfile, mills: 1 };
      // A newer document with no store: the pump's profile changed and the site cannot say to what.
      const broken = { defaultProfile: "Hverdag", mills: to.getTime() - 4 * DAY };
      const { source, lines } = site({ profile: () => [broken, first] });
      const data = await source.read(from, to);
      expect(data.profile).toBeNull();
      expect(
        data.history.map((span) => [span.from, span.profile?.basal[0]?.value ?? null]),
      ).toEqual([
        [from.getTime(), 0.45],
        [to.getTime() - 4 * DAY, null],
      ]);
      expect(lines.join("\n")).toContain("profile-unread");
      // Read again later, the days under the unread document stay untold.
      const later = { ...pumpProfile, mills: to.getTime() - 1 * DAY };
      const healed = await site({ profile: () => [later, broken, first] }).source.read(from, to);
      expect(healed.history.map((span) => span.profile?.basal[0]?.value ?? null)).toEqual([
        0.45,
        null,
        0.45,
      ]);
      // One with no time at all could be in force at any moment.
      const timeless = await site({ profile: () => [first, { store: 1 }] }).source.read(from, to);
      expect(timeless).toMatchObject({ profile: null, history: [] });
    });

    it("does not guess between several profiles when the document names no default", async () => {
      const { defaultProfile: _unused, ...unnamed } = pumpProfile;
      const { source } = site({ profile: () => [unnamed] });
      expect((await source.read(from, to)).profile).toBeNull();
      const only = { ...unnamed, store: { Hverdag: pumpProfile.store.Hverdag } };
      const one = site({ profile: () => [only] });
      expect((await one.source.read(from, to)).profile?.basal[0]?.value).toBe(0.45);
    });
  });

  it("answers no profile when there is none, or one without all three settings", async () => {
    expect((await site({ profile: () => [] }).source.read(from, to)).profile).toBeNull();
    const partial = {
      defaultProfile: "x",
      store: { x: { basal: pumpProfile.store.Hverdag.basal } },
    };
    expect((await site({ profile: () => [partial] }).source.read(from, to)).profile).toBeNull();
    const missing = { defaultProfile: "gone", store: {} };
    expect((await site({ profile: () => [missing] }).source.read(from, to)).profile).toBeNull();
  });

  it("reads the boluses and the stretches of basal the pump recorded, inside the window", async () => {
    const at = (offset: number) => new Date(from.getTime() + offset).toISOString();
    const { source } = site({
      profile: () => [pumpProfile],
      treatments: (url) =>
        url.searchParams.get("find[eventType]") === "Temp Basal"
          ? [
              {
                eventType: "Temp Basal",
                created_at: at(3_600_000),
                rate: 0.6,
                absolute: 0.6,
                duration: 5,
              },
              { eventType: "Temp Basal", created_at: at(3_600_000), rate: 0.7, duration: 5 },
              { eventType: "Temp Basal", created_at: at(0), absolute: 0.45, duration: 30 },
              { eventType: "Temp Basal", created_at: at(-2 * DAY), rate: 1, duration: 30 },
              { eventType: "Temp Basal", created_at: at(60_000), rate: 0.5, duration: null },
              { eventType: "Combo Bolus", created_at: at(0), insulin: 2 },
            ]
          : [
              {
                eventType: "Combo Bolus",
                pump_event_id: "1",
                created_at: at(7_200_000),
                insulin: 2.4,
                carbs: 30,
                notes: "Standard Bolus",
              },
              {
                eventType: "Combo Bolus",
                pump_event_id: 2,
                created_at: at(9_000_000),
                insulin: 0.3,
                carbs: null,
                notes: "Automatic Bolus",
              },
              {
                eventType: "Combo Bolus",
                pump_event_id: "3",
                created_at: to.toISOString(),
                insulin: 1,
                carbs: null,
              },
            ],
    });
    const data = await source.read(from, to);
    expect(data.basal).toEqual([
      { ts: from.getTime(), rate: 0.45, minutes: 30 },
      { ts: from.getTime() + 3_600_000, rate: 0.6, minutes: 5 },
    ]);
    expect(data.boluses).toEqual([
      { ts: from.getTime() + 7_200_000, units: 2.4, carbs: 30, automatic: false },
      { ts: from.getTime() + 9_000_000, units: 0.3, carbs: null, automatic: true },
    ]);
  });

  it("pages through a fortnight of basal, and stops at the page cap", async () => {
    let page = 0;
    const { source, lines } = site({
      profile: () => [pumpProfile],
      treatments: (url) => {
        if (url.searchParams.get("find[eventType]") !== "Temp Basal") return [];
        page += 1;
        const newest = to.getTime() - page * REVIEW_PAGE_COUNT * 60_000;
        return Array.from({ length: REVIEW_PAGE_COUNT }, (_, index) => ({
          eventType: "Temp Basal",
          created_at: new Date(newest - index * 60_000).toISOString(),
          rate: 0.5,
          duration: 1,
        }));
      },
    });
    const data = await source.read(from, to);
    expect(page).toBe(REVIEW_MAX_PAGES);
    expect(data.basal).toHaveLength(REVIEW_MAX_PAGES * REVIEW_PAGE_COUNT);
    expect(lines.join("\n")).toContain("review.page-cap");
    expect(lines.join("\n")).not.toContain("example-ns");
  });

  it("fails with a code and nothing of the site when a read is refused or the body is no list", async () => {
    await expect(site({ profile: () => 401 }).source.read(from, to)).rejects.toEqual(
      new NightscoutError("401", 401),
    );
    await expect(
      site({ profile: () => [pumpProfile], entries: () => ({ not: "a list" }) }).source.read(
        from,
        to,
      ),
    ).rejects.toEqual(new NightscoutError("UnexpectedShape", 200));
    await expect(
      site({ profile: () => new Error("https://example-ns.example.invalid is down") }).source.read(
        from,
        to,
      ),
    ).rejects.toEqual(new NightscoutError("Network", 0));
  });
});
