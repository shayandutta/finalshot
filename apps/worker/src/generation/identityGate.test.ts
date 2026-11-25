import { describe, expect, it } from "vitest";
import { FakeIdentityScore } from "@frameloop/providers";
import { IDENTITY_THRESHOLD } from "@frameloop/shared";
import { needsPhoto, NeedsPhotoError, scoreIdentity } from "./identityGate";
import { isSoftProblem } from "./keyframeGate";

const frame = Buffer.from("png"), refs = [Buffer.from("r1"), Buffer.from("r2")];

describe("identity gate (fake provider, $0)", () => {
  it("a matching face passes; every reference photo goes to the scorer", async () => {
    const id = new FakeIdentityScore([{ faceFound: true, similarity: 0.9 }]);
    const r = await scoreIdentity(id, { frame, references: refs, attempt: 0 });
    expect(r.problems).toEqual([]);
    expect(r.identity.decision).toBe("pass");
    expect(id.calls).toEqual([{ references: 2 }]);
  });
  it("a drifting face is a HARD problem (redrawn, never picked as a last resort)", async () => {
    const r = await scoreIdentity(new FakeIdentityScore([{ faceFound: true, similarity: IDENTITY_THRESHOLD - 0.2 }]), { frame, references: refs, attempt: 0 });
    expect(r.identity.decision).toBe("redraw");
    expect(r.problems[0]).toMatch(/^identity score: face similarity/);
    expect(isSoftProblem(r.problems[0]!)).toBe(false);
  });
  it("pause-and-ask: drift after the redraws stops the shot with the photo it needs", async () => {
    const r = await scoreIdentity(new FakeIdentityScore([{ faceFound: true, similarity: 0.3 }]), { frame, references: refs, attempt: 2 });
    const ask = needsPhoto(r.identity, { label: "Shot sh4", facing: "left" });
    expect(ask).toBeInstanceOf(NeedsPhotoError);
    expect(ask!.message).toBe("Shot sh4 needs your left side: add one photo and we'll redo it.");
    expect(ask!.angle).toBe("profile_left");
  });
  it("no ask when it passed, or when the consented face-refine takes over", async () => {
    expect(needsPhoto({ similarity: 0.9, faceFound: true, decision: "pass" }, { label: "Shot 1", facing: "toward" })).toBeUndefined();
    const r = await scoreIdentity(new FakeIdentityScore([{ faceFound: true, similarity: 0.3 }]), { frame, references: refs, attempt: 2, refineConsented: true });
    expect(r.identity.decision).toBe("refine");
    expect(needsPhoto(r.identity, { label: "Shot 1", facing: "toward" })).toBeUndefined();
    expect(needsPhoto(undefined, { label: "Shot 1", facing: "toward" })).toBeUndefined();
  });
});
