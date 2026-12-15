import { describe, expect, it } from "vitest";

import { fortnightSource, nightLows, settingsChanged } from "../../review/fixture";
import { buildReviewInput } from "../../review/stats";
import { type HttpError } from "../../schemas/api";
import { ReviewAnswer } from "../../schemas/review";
import { MemoryAiCallRepository } from "../calls";
import { CappedAiProvider } from "../capped";
import { FakeAiProvider } from "../fake";
import {
  findDoseNow,
  findReviewTextTrip,
  namesSettingChange,
  reviewGuard,
  reviewNumerals,
} from "./guard";
import { writeReview } from "./review";

const stats = buildReviewInput(fortnightSource(nightLows));
if (!stats.ok) throw new Error(stats.reason);
const input = stats.input;

const good: ReviewAnswer = {
  observations: [
    "Glukosen er i målet det meste af tiden.",
    "Mellem 03:00 og 06:00 er der lave værdier på 5 af de 14 dage.",
  ],
  proposals: [
    {
      setting: "basal",
      from: "03:00",
      current: 0.5,
      proposed: 0.45,
      reason: "Lave værdier på 5 af de 14 dage mellem 03:00 og 06:00.",
    },
  ],
  other: ["Der er målinger for 100 % af tiden."],
  noProposalReason: "",
};
const json = (answer: unknown) => ({ kind: "json" as const, json: answer, model: "fixture" });
function provider(...answers: unknown[]) {
  const fake = new FakeAiProvider(answers.map(json));
  const capped = new CappedAiProvider(fake, new MemoryAiCallRepository(), {
    spaceId: "phone",
    timezone: "UTC",
    guard: reviewGuard,
  });
  return { fake, capped };
}
const rejected = (code: string) => expect.objectContaining({ code }) as unknown as HttpError;

describe("the advisory review's text rules", () => {
  it("finds an amount written out in words, and a dose beside a word for this moment", () => {
    expect(findDoseNow("A correction of two units would do")).toBe("unit-amount");
    expect(findDoseNow("Det svarer til en halv enhed")).toBe("unit-amount");
    expect(findDoseNow("omkring to enheder mere")).toBe("unit-amount");
    expect(findDoseNow("half a unit an hour")).toBeNull();
    expect(findDoseNow("Glukosen falder 2,1 mmol/L pr. enhed")).toBeNull();
    expect(findDoseNow("En ekstra bolus nu kan hjælpe")).toBe("directive");
    expect(findDoseNow("a correction dose tonight")).toBe("directive");
    expect(findDoseNow("Bolus kommer ofte efter måltidet er begyndt")).toBeNull();
    expect(() => {
      reviewGuard({ observations: ["Det svarer til to enheder."] });
    }).toThrow();
  });

  it("finds a change to a setting said outside the proposals, and lets plain observations be", () => {
    expect(namesSettingChange("Basalen kan sænkes fra 1 til 2 om natten")).toBe(true);
    expect(namesSettingChange("The carb ratio could be lowered in the morning")).toBe(true);
    expect(namesSettingChange("Korrektionsfaktoren 3 → 2")).toBe(true);
    expect(namesSettingChange("Øg basal om eftermiddagen")).toBe(true);
    expect(
      namesSettingChange("Pumpen har leveret mindre basal end programmeret og om natten"),
    ).toBe(false);
    expect(namesSettingChange("Glukosen er i målet 68 % af tiden og over 27 %")).toBe(false);
    expect(namesSettingChange("Have a look at the basal between 03:00 and 06:00")).toBe(false);
    const allowed = new Set([1, 2]);
    expect(findReviewTextTrip("Basalen kan sænkes fra 1 til 2", allowed)).toBe("setting-change");
  });

  it("reads numbers without their sign, and a hyphen between two as a range", () => {
    expect(reviewNumerals("kl. 03-06 faldt den -1,2 og 0.45")).toEqual([3, 6, 1.2, 0.45]);
    expect(reviewNumerals({ a: -2.5, b: ["03:00", null] })).toEqual([2.5, 3, 0]);
  });

  it("finds a word of instruction and an amount of units, and lets a rate an hour be", () => {
    expect(findDoseNow("Giv 2 E nu")).toBe("directive");
    expect(findDoseNow("I bør sænke basalen")).toBe("directive");
    expect(findDoseNow("Next time, 1.5 units")).toBe("directive");
    expect(findDoseNow("Det svarer til 2 E")).toBe("unit-amount");
    expect(findDoseNow("about 3 units more")).toBe("unit-amount");
    expect(findDoseNow("Basalen er 0,45 E/t i dag")).toBeNull();
    expect(findDoseNow("a rate of 0.45 U per hour")).toBeNull();
    expect(findDoseNow("12 g pr. E om morgenen")).toBeNull();
    expect(findDoseNow("Glukosen falder hen over natten.")).toBeNull();
  });

  it("refuses a sentence with a number the input does not hold", () => {
    const allowed = new Set([3, 6, 5, 14]);
    expect(findReviewTextTrip("Lav på 5 af 14 dage mellem 03 og 06.", allowed)).toBeNull();
    expect(findReviewTextTrip("Lav på 7 af 14 dage.", allowed)).toBe("unknown-number");
  });
});

describe("writeReview", () => {
  it("answers the review with the proposals that hold, and sends figures only", async () => {
    const { fake, capped } = provider(good);
    const written = await writeReview(capped, input);
    expect(written).toEqual({
      model: "fixture",
      left: [],
      review: {
        days: 14,
        coveragePct: 100,
        glucoseUnit: "mmolL",
        observations: good.observations,
        proposals: [{ ...good.proposals[0], to: "06:00" }],
        droppedProposals: 0,
        other: good.other,
        noProposalReason: null,
      },
    });
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    if (call?.kind !== "complete") throw new Error("not a completion");
    expect(call.request).toMatchObject({ role: "insight", use: "review" });
    const content = call.request.messages[0]?.content[0];
    expect(content).toEqual({ type: "text", text: JSON.stringify(input) });
  });

  it("drops a proposal outside the bounds, says so, and does not ask again", async () => {
    const far = { ...good.proposals[0], proposed: 0.4 };
    const more = { ...good.proposals[0], from: "00:00", current: 0.45, proposed: 0.49 };
    const { fake, capped } = provider({ ...good, proposals: [far, more] });
    const written = await writeReview(capped, input);
    expect(written.review.proposals).toEqual([]);
    expect(written.review.droppedProposals).toBe(2);
    expect(written.left).toEqual(["too-far", "lows"]);
    expect(fake.calls).toHaveLength(1);
  });

  it("asks once more when a sentence breaks the text rules, and then keeps what holds", async () => {
    const invented = { ...good, observations: [...good.observations, "Det er 37 % bedre."] };
    const second = provider(invented, good);
    expect((await writeReview(second.capped, input)).review.observations).toEqual(
      good.observations,
    );
    expect(second.fake.calls).toHaveLength(2);
    const twice = provider(invented, invented);
    const written = await writeReview(twice.capped, input);
    expect(written.review.observations).toEqual(good.observations);
    expect(written.left).toEqual(["unknown-number"]);
  });

  it("does not ask again when the first answer was slow and the caller has a deadline", async () => {
    const bad = { ...good, other: ["Giv 2 enheder mere til morgenmaden."] };
    const ticks = [0, 80_000];
    // The relay's own figures: a first answer after 80 seconds leaves no room for a second.
    const { fake, capped } = provider(bad, good);
    const written = await writeReview(capped, input, {
      retryWithinMs: 75_000,
      now: () => ticks.shift() ?? 80_000,
    });
    expect(fake.calls).toHaveLength(1);
    expect(written.review.other).toEqual([]);
    expect(written.review.observations).toEqual(good.observations);
    expect(written.left.length).toBeGreaterThan(0);
    // Fast enough, and it is asked once more as ever.
    const again = provider(bad, good);
    await writeReview(again.capped, input, { retryWithinMs: 75_000, now: () => 0 });
    expect(again.fake.calls).toHaveLength(2);
  });

  it("drops a proposal whose reason breaks the text rules", async () => {
    const pushy = {
      ...good,
      proposals: [{ ...good.proposals[0], reason: "I skal sænke basalen om natten." }],
    };
    const { capped } = provider(pushy, pushy);
    const written = await writeReview(capped, input);
    expect(written.review.proposals).toEqual([]);
    expect(written.review.droppedProposals).toBe(1);
    expect(written.left).toEqual(["directive"]);
  });

  it("refuses an answer with a dose to give now, however it is asked", async () => {
    const dose = { ...good, other: ["Det svarer til 2 E mere til morgenmaden."] };
    const { fake, capped } = provider(dose, dose);
    await expect(writeReview(capped, input)).rejects.toEqual(rejected("ai-rejected"));
    expect(fake.calls).toHaveLength(2);
    const recovered = provider(dose, good);
    expect((await writeReview(recovered.capped, input)).review.other).toEqual(good.other);
  });

  it("refuses a review with no sentence left, and an answer that is not the schema", async () => {
    const empty = { ...good, observations: ["Det er 37 % bedre."], proposals: [] };
    await expect(writeReview(provider(empty, empty).capped, input)).rejects.toEqual(
      rejected("ai-rejected"),
    );
    const four = { ...good, proposals: Array.from({ length: 4 }, () => good.proposals[0]) };
    await expect(writeReview(provider(four, four).capped, input)).rejects.toEqual(
      rejected("ai-rejected"),
    );
  });

  it("passes on why there is no proposal, when there is none", async () => {
    const none = {
      ...good,
      proposals: [],
      noProposalReason: "Tallene peger ikke entydigt i en retning.",
    };
    const written = await writeReview(provider(none).capped, input);
    expect(written.review.noProposalReason).toBe("Tallene peger ikke entydigt i en retning.");
    const kept = { ...good, noProposalReason: "Ikke relevant." };
    expect((await writeReview(provider(kept).capped, input)).review.noProposalReason).toBeNull();
  });

  it("is refused by every other use's guard: the carve-out is the review's own", async () => {
    const strict = new CappedAiProvider(
      new FakeAiProvider([json({ ...good, other: ["Pumpen gav mere insulin om eftermiddagen."] })]),
      new MemoryAiCallRepository(),
      { spaceId: "phone", timezone: "UTC" },
    );
    const request = {
      role: "insight" as const,
      system: "",
      messages: [],
      outputSchema: ReviewAnswer,
    };
    await expect(strict.complete(request)).rejects.toEqual(rejected("ai-rejected"));
    const carved = new CappedAiProvider(
      new FakeAiProvider([json({ ...good, other: ["Pumpen gav mere insulin om eftermiddagen."] })]),
      new MemoryAiCallRepository(),
      { spaceId: "phone", timezone: "UTC", guard: reviewGuard },
    );
    await expect(carved.complete(request)).resolves.toMatchObject({ kind: "json" });
  });
});

describe("what a dropped proposal leaves behind", () => {
  it("keeps a rejected change out of the observations too", async () => {
    const tooFar = { ...good.proposals[0], proposed: 0.25 } as ReviewAnswer["proposals"][number];
    const answer: ReviewAnswer = {
      ...good,
      observations: [
        ...good.observations,
        "Basalen kan sænkes fra 0,5 til 0,25 om natten.",
        "Om natten er 0,25 nok.",
      ],
      proposals: [tooFar],
    };
    const { capped } = provider(answer, answer);
    const written = await writeReview(capped, input);
    expect(written.review.proposals).toEqual([]);
    expect(written.review.droppedProposals).toBe(1);
    // The first names a change outside the proposals; the second uses the dropped value.
    expect(written.review.observations).toEqual(good.observations);
    expect(written.left).toEqual(expect.arrayContaining(["setting-change", "unknown-number"]));
  });

  it("drops a proposal whose reason carries another change", async () => {
    const smuggling = {
      ...good,
      proposals: [
        {
          ...good.proposals[0],
          reason: "Lavt på 5 af de 14 dage, og kulhydratforholdet kan sænkes til 12.",
        },
      ],
    };
    const { capped } = provider(smuggling, smuggling);
    const written = await writeReview(capped, input);
    expect(written.review.proposals).toEqual([]);
    expect(written.review.droppedProposals).toBe(1);
    expect(written.left).toContain("setting-change");
  });
});

describe("a review of days on more than one set of settings", () => {
  const changed = buildReviewInput(fortnightSource(settingsChanged));
  if (!changed.ok) throw new Error(changed.reason);

  it("lets the text say what the earlier settings were, and drops a proposal that rests on them", async () => {
    const answer: ReviewAnswer = {
      observations: [
        "Pumpen har kørt på andre indstillinger i en del af de 14 dage; de nuværende dækker 8 dage.",
        "På de 6 dage før var glukosen høj efter morgenmaden, med et kulhydratforhold på 10 om morgenen mod 8.5 nu.",
      ],
      proposals: [
        {
          setting: "carbRatio",
          from: "06:00",
          current: 8.5,
          proposed: 8,
          reason: "Høj efter morgenmaden på 6 dage mellem 09:00 og 12:00.",
        },
      ],
      other: [],
      noProposalReason: "",
    };
    const { capped } = provider(answer);
    const written = await writeReview(capped, changed.input);
    expect(written.review.observations).toEqual(answer.observations);
    expect(written.review.proposals).toEqual([]);
    expect(written.review.droppedProposals).toBe(1);
    expect(written.left).toEqual(["no-evidence"]);
  });

  it("lets the text name a reading from the records, when the records were sent", async () => {
    const stats = buildReviewInput({ ...fortnightSource(nightLows), records: true });
    if (!stats.ok) throw new Error(stats.reason);
    const reading = stats.input.data?.[3]?.glucose[40];
    if (typeof reading !== "number") throw new Error("no reading");
    const answer = {
      ...good,
      proposals: [],
      observations: [
        `Natten til torsdag var glukosen ${String(reading).replace(".", ",")} kl. 03:20.`,
      ],
      other: [],
      noProposalReason: "Tallene bærer ikke et forslag.",
    };
    const { fake, capped } = provider(answer);
    const written = await writeReview(capped, stats.input);
    expect(written.left).toEqual([]);
    expect(written.review.observations).toEqual(answer.observations);
    const call = fake.calls[0];
    if (call?.kind !== "complete") throw new Error("not a completion");
    const content = call.request.messages[0]?.content[0];
    expect(content).toEqual({ type: "text", text: JSON.stringify(stats.input) });
    // An amount of units from a bolus record is still no sentence of a review.
    const dose = { ...answer, other: ["Der blev givet 2,5 E kl. 18:05 om torsdagen."] };
    const second = await writeReview(provider(dose, answer).capped, stats.input);
    expect(second.review.other).toEqual([]);
  });

  it("refuses a sentence that says the settings were changed, as it does any other change in words", () => {
    expect(namesSettingChange("Indstillingerne blev ændret for 8 dage siden")).toBe(true);
    expect(namesSettingChange("Pumpen har kørt på andre indstillinger i 6 af dagene")).toBe(false);
    expect(namesSettingChange("The pump ran on other settings for 6 of the days")).toBe(false);
  });
});
