import {
  createSecretsFromEnv,
  log,
  NightscoutReviewSource,
  parseNightscoutCredential,
  REVIEW_DAILY_CAP,
  REVIEW_DAYS,
} from "@naensom/shared";
import { aiProviders, CappedAiProvider, type AiProvider } from "@naensom/shared/ai";
import { reviewGuard } from "@naensom/shared/ai/review/guard";
import { writeReview } from "@naensom/shared/ai/review/review";
import { buildReviewInput } from "@naensom/shared/review/stats";

import { MemoryReviewCallStore, reviewCalls } from "./live/review";

export const USAGE = `pnpm --filter ./poller review-figures [options]

Prints the figures an advisory review is computed from for one Nightscout site, so they can be
held against the pump's own reports. With --ask it also asks the model and prints the review as
the phone would get it, and how many sentences or proposals the checks left out.

  --timezone <IANA zone>   the day's blocks are counted in it (default: this machine's)
  --unit mmolL|mgdL        default mmolL
  --lang da|en             default en
  --records                also the records themselves, a day at a time, as a phone whose user
                           has agreed to that gets them sent to the model
  --ask                    also ask the provider LIVE_REVIEW_PROVIDER names (its key in the environment)

Environment: NS_URL and NS_TOKEN (the Nightscout site and a read-only token), or
NS_CREDENTIAL_SECRET (a Key Vault secret with a stored Nightscout credential). Runs on an
operator's machine, never in the Function App. The output holds computed figures and pump
settings: it is the person's health data, so do not paste it into an issue or a log.`;

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

async function credential(): Promise<{ url: string; token?: string; apiSecret?: string }> {
  const secretName = process.env.NS_CREDENTIAL_SECRET;
  if (secretName) {
    const stored = await createSecretsFromEnv().get(secretName);
    if (!stored) throw new Error("the NS_CREDENTIAL_SECRET secret was not found");
    try {
      const parsed = parseNightscoutCredential(stored);
      return parsed.token
        ? { url: parsed.url, token: parsed.token }
        : { url: parsed.url, apiSecret: parsed.apiSecret ?? "" };
    } catch {
      // The parse error could quote the value; say only that it is not a credential.
      throw new Error("the NS_CREDENTIAL_SECRET secret is not a Nightscout credential");
    }
  }
  const url = process.env.NS_URL;
  const token = process.env.NS_TOKEN;
  if (!url || !token) {
    throw new Error("set NS_URL and NS_TOKEN (a read-only token), or NS_CREDENTIAL_SECRET");
  }
  return { url, token };
}

async function main(): Promise<void> {
  if (process.argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const now = Date.now();
  const source = new NightscoutReviewSource({
    ...(await credential()),
    now: () => new Date(now),
    log,
  });
  const data = await source.read(new Date(now - REVIEW_DAYS * 24 * 60 * 60_000), new Date(now));
  if (data.profile === null)
    throw new Error("the site has no pump profile with all three settings");
  process.stderr.write(
    `read ${String(data.readings.length)} entries, ${String(data.boluses.length)} boluses, ${String(data.basal.length)} stretches of basal\n`,
  );
  const stats = buildReviewInput({
    ...data,
    profile: data.profile,
    history: data.history,
    records: process.argv.includes("--records"),
    timezone: option("--timezone", Intl.DateTimeFormat().resolvedOptions().timeZone),
    now,
    unit: option("--unit", "mmolL") === "mgdL" ? "mgdL" : "mmolL",
    locale: option("--lang", "en") === "da" ? "da" : "en",
  });
  if (!stats.ok) throw new Error(`no review: ${stats.reason}`);
  process.stdout.write(`${JSON.stringify(stats.input, null, 2)}\n`);
  if (!process.argv.includes("--ask")) return;

  const id = process.env.LIVE_REVIEW_PROVIDER ?? "";
  const registry: Partial<Record<string, AiProvider>> = aiProviders(process.env);
  const provider = registry[id];
  if (!provider) throw new Error("set LIVE_REVIEW_PROVIDER and that provider's settings");
  const capped = new CappedAiProvider(
    provider,
    reviewCalls(new MemoryReviewCallStore(), { id: "local", nightscoutHost: "local" }),
    {
      spaceId: "local",
      timezone: "UTC",
      dailyCap: REVIEW_DAILY_CAP,
      use: "review",
      guard: reviewGuard,
    },
  );
  const written = await writeReview(capped, stats.input);
  process.stdout.write(`${JSON.stringify(written, null, 2)}\n`);
}

main().catch((error: unknown) => {
  // The message only: a stack or a cause could carry the site's address.
  process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = 1;
});
