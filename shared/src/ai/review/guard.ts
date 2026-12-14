import { HttpError } from "../../schemas/api";
import { directive, spelled } from "../guard";

/**
 * The advisory review's guard. Everywhere else a generated text may not name insulin at all
 * (`assertNoDosing`); the review may name pump settings, so its line is drawn elsewhere: nothing
 * may read as a dose to give now, and every figure has to be one the reader can find in the input.
 */

/** An amount of units that is not a rate an hour: "2 E", "1,5 units", but not "0,45 E/t". */
const unitAmount =
  /(?<![\p{L}\p{N}_])\p{N}+(?:[.,]\p{N}+)?\s*(?:E|U|IE|IU|enhed(?:er)?|units?)(?![\p{L}\p{N}_])(?!\s*(?:\/|pr\.?\s|per\s|i timen|an hour))/iu;

/** The same amount written out: "two units", "en halv enhed", "to E"; a rate an hour still passes. */
const spelledUnitAmount = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:${spelled}|a|an|couple of|few|par)\s+(?:(?:a|an|en|et|halv|half)\s+)?(?:E|U|IE|IU|enhed(?:er)?|units?)(?![\p{L}\p{N}_])(?!\s*(?:\/|pr\.?\s|per\s|i timen|an hour))`,
  "iu",
);

/** A dose beside a word for this moment: "en bolus nu", "a correction dose tonight". */
const doseWord =
  /(?<![\p{L}\p{N}_])(?:bolus\p{L}*|dos(?:e|es|is|er|ering\p{L}*))(?![\p{L}\p{N}_])/iu;
const nowWord =
  /(?<![\p{L}\p{N}_])(?:now|right away|immediately|tonight|this evening|next meal|nu|straks|med det samme|i aften|i nat|næste måltid)(?![\p{L}\p{N}_])/iu;

/**
 * A change to a setting, said in running text: a setting's name beside a word for changing it, or
 * an arrow. Changes belong in the fields of `proposals`, where the bounds check them
 * (`checkProposals`); said in an observation or in a proposal's reason they would reach the phone
 * unchecked.
 */
const settingWord =
  /(?<![\p{L}\p{N}_])(?:basal\p{L}*|carb(?:ohydrate)?[\s-]ratio|ratio(?:en|s)?|kulhydratforhold\p{L}*|correction factor|korrektionsfaktor\p{L}*|faktor(?:en)?|sensitivity|insulinfølsomhed\p{L}*|setting(?:s)?|indstilling\p{L}*)(?![\p{L}\p{N}_])/iu;
const changeWord =
  /(?:(?<![\p{L}\p{N}_])(?:rais\p{L}*|lower(?:ed|ing|s)?|increas\p{L}*|decreas\p{L}*|reduc\p{L}*|chang\p{L}*|adjust\p{L}*|set to|turn(?:ed|ing)? (?:up|down)|hæv\p{L}*|sænk\p{L}*|øg(?:e|es|er|et|ede|ning\p{L}*)?|ændr\p{L}*|juster\p{L}*|skru\p{L}*|sæt(?:te|tes|ter)? (?:op|ned|til))(?![\p{L}\p{N}_])|\u2192|->)/iu;

export type ReviewTextTrip = "directive" | "unit-amount" | "unknown-number" | "setting-change";

/** Every number in a text, without its sign; a hyphen between two numbers is a range, not a minus. */
export function reviewNumerals(value: unknown): number[] {
  if (typeof value === "number") return [Math.abs(value)];
  if (typeof value === "string")
    return [...value.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(",", ".")));
  if (Array.isArray(value)) return value.flatMap(reviewNumerals);
  if (value && typeof value === "object") return Object.values(value).flatMap(reviewNumerals);
  return [];
}

/** A word of instruction or an amount of units: what makes a text read as a dose to give now. */
export function findDoseNow(text: string): "directive" | "unit-amount" | null {
  const normalized = text.normalize("NFKC");
  if (directive.test(normalized)) return "directive";
  if (unitAmount.test(normalized) || spelledUnitAmount.test(normalized)) return "unit-amount";
  if (doseWord.test(normalized) && nowWord.test(normalized)) return "directive";
  return null;
}

/** Whether a text speaks of changing a setting: said in a proposal's own fields, never in words. */
export function namesSettingChange(text: string): boolean {
  const normalized = text.normalize("NFKC");
  return settingWord.test(normalized) && changeWord.test(normalized);
}

/**
 * Why a sentence of a review is not shown, or null when it may be. No sentence may speak of
 * changing a setting, a proposal's reason included: the change a proposal makes stands in its own
 * fields, which the bounds check, and its reason gives the figures it rests on.
 */
export function findReviewTextTrip(
  text: string,
  allowed: ReadonlySet<number>,
): ReviewTextTrip | null {
  const doseNow = findDoseNow(text);
  if (doseNow !== null) return doseNow;
  if (namesSettingChange(text)) return "setting-change";
  return reviewNumerals(text).some((n) => !allowed.has(n)) ? "unknown-number" : null;
}

/**
 * What the capped provider runs on the model's whole answer in place of `guardOutput`: an answer
 * with a dose to give now anywhere in it is refused as a whole. The checks that drop one sentence
 * or one proposal are the service's (`writeReview`).
 */
export function reviewGuard(value: unknown): void {
  if (typeof value === "string") {
    if (findDoseNow(value) === "unit-amount") throw new HttpError(502, "ai-rejected");
  } else if (Array.isArray(value)) value.forEach(reviewGuard);
  else if (value !== null && typeof value === "object") Object.values(value).forEach(reviewGuard);
}
