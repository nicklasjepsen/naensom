import { app } from "@azure/functions";
import { createSecretsFromEnv, log, prisma, type Secrets } from "@naensom/shared";
import { aiProviders, type AiProvider } from "@naensom/shared/ai";

import { RateLimiter } from "../live/register";
import {
  createLiveReviewHandler,
  createReviewReader,
  PrismaReviewCallStore,
  reviewSettings,
} from "../live/review";
import { PrismaLiveStore } from "../live/store";

/** Requests one client address may make for a review in an hour, whatever they answer. */
const REVIEW_REQUEST_LIMIT = { max: 12, windowMs: 60 * 60_000 } as const;

/**
 * One model call's deadline. A review asks at most twice, and the answer has to leave inside
 * Azure's 230 seconds for an HTTP function, the site read included.
 */
const MODEL_TIMEOUT_MS = 90_000;

const requests = new RateLimiter(REVIEW_REQUEST_LIMIT.max, REVIEW_REQUEST_LIMIT.windowMs);
const store = new PrismaLiveStore(prisma);
const calls = new PrismaReviewCallStore(prisma);
let secrets: Secrets | undefined;
const secretsOnce = () => (secrets ??= createSecretsFromEnv());

/** The provider `LIVE_REVIEW_PROVIDER` names, when this Function App is set up with it. */
function provider(id: string | undefined): AiProvider | undefined {
  if (id === undefined) return undefined;
  const registry: Partial<Record<string, AiProvider>> = aiProviders(process.env, {
    timeout: MODEL_TIMEOUT_MS,
  });
  return registry[id];
}

let handler: ReturnType<typeof createLiveReviewHandler> | undefined;
/** One handler for the process, so its one-review-at-a-time guard holds between requests. */
function handlerOnce() {
  if (handler === undefined) {
    const settings = reviewSettings(process.env);
    handler = createLiveReviewHandler({
      store,
      calls,
      settings,
      provider: provider(settings.provider),
      read: createReviewReader({ secrets: secretsOnce(), log }),
      requests,
      now: Date.now,
      log,
    });
  }
  return handler;
}

// Anonymous like `live-register`: the phone proves itself with its device secret. The advisory
// review (plan 2026-12-14-ios-advisory-review §5) is the one function that gives a model pump
// settings; it is off until `LIVE_REVIEW_PROVIDER` is set and open only to `LIVE_REVIEW_HOSTS`.
app.http("live-review", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "live/review",
  handler: (request) => handlerOnce()(request),
});
