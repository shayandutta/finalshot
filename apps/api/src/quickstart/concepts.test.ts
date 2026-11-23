import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { FixtureTransport, LlmClient, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import type { ChatMessage } from "@frameloop/shared";
import { conceptsOn, developConcepts, latestOffer, seenLoglines, supersedeOffers } from "./concepts";

const fixtures = join(__dirname, "../../../../fixtures/llm");

/** Records every request; optionally fails one purpose (the judge). */
class Spy implements LlmTransport {
  readonly name = "spy";
  calls: LlmRequest[] = [];
  constructor(private readonly inner: LlmTransport, private readonly fail?: string) {}
  async complete(req: LlmRequest) {
    this.calls.push(req);
    if (req.purpose === this.fail) throw new Error("judge down");
    return this.inner.complete(req);
  }
}

describe("Part 1 concept step (fixture LLM)", () => {
  it("writes 3 concepts, scores them and pre-selects the best total", async () => {
    const spy = new Spy(new FixtureTransport(fixtures));
    const offer = await developConcepts(new LlmClient(spy), { text: "A keeper relights an old lighthouse.", durationSec: 30, mode: "idea" });
    expect(offer.concepts).toHaveLength(3);
    expect(offer.scores.map((s) => s.total)).toEqual([31, 26, 25]);
    expect(offer.selected).toBe(0);
    expect(offer.mode).toBe("idea");
    expect(spy.calls.map((c) => [c.purpose, c.planMode])).toEqual([["concepts", "idea"], ["concept_judge", "idea"]]);
    // the judge sees the concepts the writer made
    expect(spy.calls[1]!.prompt).toContain(offer.concepts[2]!.worldRule);
  });

  it("a failed judge leaves the concepts unscored instead of failing the stage", async () => {
    const offer = await developConcepts(new LlmClient(new Spy(new FixtureTransport(fixtures), "concept_judge")), { text: "idea", durationSec: 20, mode: "script" });
    expect(offer.concepts).toHaveLength(3);
    expect(offer.scores).toEqual([]);
    expect(offer.selected).toBe(0);
  });

  it("Regenerate supersedes the open card, keeps a picked one, and avoids every logline already shown", async () => {
    const offer = await developConcepts(new LlmClient(new FixtureTransport(fixtures)), { text: "idea", durationSec: 30, mode: "idea" });
    const msg = (id: string, o = offer): ChatMessage => ({ id, role: "assistant", kind: "concepts", ts: "", offer: structuredClone(o) });
    const messages: ChatMessage[] = [{ id: "u", role: "user", kind: "text", ts: "", text: "idea", concepts: true }, msg("a"), msg("b")];
    expect(latestOffer(messages)?.id).toBe("b");
    supersedeOffers(messages);
    expect(latestOffer(messages)).toBeUndefined();
    const picked = msg("c", { ...offer, chosen: 1 });
    messages.push(picked);
    supersedeOffers(messages);
    expect(latestOffer(messages)?.id).toBe("c");
    expect(seenLoglines(messages.map((m) => m.offer))).toHaveLength(9);
    expect(seenLoglines([offer])[0]).toBe(`${offer.concepts[0]!.title}: ${offer.concepts[0]!.logline}`);
  });
});

describe("concepts default (Shayan 2026-11-23)", () => {
  it("on in Idea mode unless turned off; off in Script mode unless asked for", () => {
    expect(conceptsOn({})).toBe(true);
    expect(conceptsOn({ inputKind: "idea" })).toBe(true);
    expect(conceptsOn({ inputKind: "idea", concepts: false })).toBe(false);
    expect(conceptsOn({ inputKind: "script" })).toBe(false);
    expect(conceptsOn({ inputKind: "script", concepts: true })).toBe(true);
  });
});
