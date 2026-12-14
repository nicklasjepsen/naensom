// Public surface of @naensom/shared. Append-only after task 1 (plan §2): add lines, never reorder.
// The in-memory fakes are deliberately not here; tests, the seed and the CLI import them by path.

export * from "./schemas/index";

export type { GlucoseSource } from "./glucose/types";
export { MGDL_PER_MMOL, fromMmol, mgdlToMmol, mmolToMgdl } from "./glucose/units";

export type { ClientToken, ClientTokenRequest, EventSink, LiveTokenIssuer } from "./events/types";
export {
  configureEmit,
  createEmit,
  emit,
  groupFor,
  type EmitDb,
  type EmitDeps,
  type EmitFn,
  type EmitTx,
} from "./events/emit";
export {
  DEFAULT_HUB,
  NoopEventSink,
  WebPubSubEventSink,
  createEventSinkFromEnv,
} from "./events/pubsub";

export type { SecretListing, Secrets } from "./secrets/types";
export { formatSecretRef, glucoseSecretName, parseSecretRef } from "./secrets/types";
export type { SecretRef } from "./secrets/types";
export { KeyVaultSecrets, createSecretsFromEnv } from "./secrets/keyvault";
export { FileSecrets } from "./secrets/file";

export { prisma, type PrismaClient } from "./db/client";

export { LOG_KEYS, createLogger, log, type LogFields, type LogKey, type Logger } from "./log";
export {
  PII_PROPERTY_NAMES,
  piiLogRecordProcessor,
  piiSpanProcessor,
  startTelemetry,
  stripPii,
  trackEvent,
} from "./telemetry";

export {
  DOSE_ADVICE_ALLOW_LIST,
  DOSING_WORDS,
  findDoseAdvice,
  findDosingVocabulary,
  type DoseAdviceFinding,
  type DosingFinding,
} from "./dosing-vocabulary";

export {
  DexcomShareCredential,
  DexcomShareError,
  DexcomShareSource,
  parseCredential,
  serializeCredential,
  type DexcomShareSourceOptions,
  type FetchLike,
} from "./glucose/dexcom-share/index";
export {
  NightscoutError,
  NightscoutSource,
  parseNightscoutCredential,
  serializeNightscoutCredential,
  type NightscoutEntry,
  type NightscoutFetch,
  type NightscoutSourceOptions,
} from "./glucose/nightscout/index";
export {
  FAILURES_BEFORE_DISCONNECTED,
  FIRST_RUN_MINUTES,
  WINDOW_MINUTES,
  runPollCycle,
  sinceFor,
  type PollCycleDeps,
  type PollCycleOptions,
  type PollDb,
  type PollOutcomeCode,
  type PolledSourceConfig,
  type PollSpaceRow,
  type SourceFactory,
  type SpaceOutcome,
} from "./glucose/poll-cycle";
export { CREDENTIAL_RETRY_MS } from "./glucose/dexcom-share/index";
export type { LiveGroupRevoker } from "./events/types";
export * from "./schemas/food";
export * from "./schemas/meal";
export { normaliseBarcode } from "./food/barcode";
export { foldForSearch } from "./food/search";
export { carbsFor } from "./food/portions";
export type {
  FoodContributor,
  FoodRepository,
  FoodSource,
  FoodSourceResult,
  CacheFoodInput,
  LibraryOptions,
} from "./food/types";
export { lookup, type LookupOptions } from "./food/lookup";
export { PrismaFoodRepository } from "./food/repository";
export { dayRange } from "./meals/day-range";
export { mealTitle, mealSlot } from "./meals/title";
export * from "./stats";
export {
  GLUCOSE_IMPORT_SOURCES,
  GlucoseImportError,
  IMPORT_BATCH,
  IMPORT_TOLERANCE_MS,
  clarityImport,
  isTimezone,
  localToUtc,
  parseGlucoseImport,
  storeImportedReadings,
  trendFromRate,
  type GlucoseImportOptions,
  type GlucoseImportParse,
  type GlucoseImportSource,
  type ImportDb,
  type ImportedCarbs,
  type StoreImportDeps,
  type StoredImport,
} from "./glucose/import/index";
export { Prisma } from "@prisma/client";
export { mealSymbol, storedSymbol, type SymbolItem } from "./meals/symbol";
export {
  DEFAULT_KIND_LABELS,
  isKnownKind,
  parseSpaceKinds,
  symptomKindLabel,
} from "./symptoms/index";
export { liveSecretName, pumpSecretName } from "./secrets/types";
export {
  formatLiveAge,
  formatLiveValue,
  liveAlertText,
  liveRestartText,
  type LiveAlertKind,
  type LiveTrendKind,
  type LiveAlertText,
} from "./live/messages/index";
export {
  AFTER_MINUTES,
  BEFORE_MINUTES,
  diffLinks,
  formatUnits,
  matchBoluses,
  pumpMealItemName,
  type LinkDiff,
  type MatchBolus,
  type MatchBolusKind,
  type MatchLink,
  type MatchMeal,
  type PumpSource,
  type UnitsLocale,
} from "./pump/index";
export {
  SUGGESTION_WORDS,
  UNIT_AMOUNT,
  findPumpFieldsInAiInput,
  findSuggestionVocabulary,
  findUnitAmounts,
  type SuggestionFinding,
  type UnitAmountFinding,
} from "./dosing-vocabulary";
export { NightscoutPumpSource, type NightscoutPumpSourceOptions } from "./glucose/nightscout/index";
export {
  NightscoutReviewSource,
  type NightscoutReviewSourceOptions,
  type ReviewData,
} from "./glucose/nightscout/index";
export {
  PUMP_CHANGES_DAYS,
  PUMP_CONCURRENCY,
  PUMP_FAILURES_BEFORE_DISCONNECTED,
  PUMP_FIRST_RUN_DAYS,
  PUMP_MEAL_GRACE_MINUTES,
  PUMP_OVERLAP_HOURS,
  PUMP_WINDOW_HOURS,
  pumpSinceFor,
  runPumpCycle,
  type PumpCycleDeps,
  type PumpCycleOptions,
  type PumpOutcomeCode,
  type PumpSourceFactory,
  type PumpSpaceOutcome,
} from "./pump/poll-cycle";
export {
  PUMP_MEAL_SOURCE,
  PUMP_TX_TIMEOUT_MS,
  CHANGE_COLUMNS,
  commitPumpDay,
  createPumpWriter,
  writePumpChanges,
  pumpMealData,
  type PumpDb,
  type PumpSpaceRow,
  type PumpTx,
  type PumpWriter,
} from "./pump/store";
