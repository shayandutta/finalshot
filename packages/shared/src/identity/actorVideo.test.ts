import { describe, expect, it } from "vitest";
import { ActorPhotosSchema, ActorVideoBody, actorVideoOf, withActorVideo } from "./actor";

/** Leftovers L2 (gap #14): the actor's video lives in LibraryItem.photos as an entry of its own (no migration). */
describe("an actor's video entry next to the photos", () => {
  const photos = [{ assetId: "p2", angle: "profile_left" as const, expression: "neutral" as const }];
  const video = { kind: "video" as const, assetId: "v1", durationSec: 5, singlePerson: true as const };
  it("photo readers never see it; actorVideoOf finds it", () => {
    expect(ActorPhotosSchema.safeParse([...photos, video]).data).toEqual(photos);
    expect(actorVideoOf([...photos, video])).toEqual(video);
    expect(actorVideoOf(photos)).toBeUndefined();
    expect(actorVideoOf([{ ...video, durationSec: 30 }])).toBeUndefined(); // outside 3-8 s: not a usable entry
    expect(actorVideoOf(null)).toBeUndefined();
  });
  it("withActorVideo keeps, replaces or removes the stored video; one per actor", () => {
    expect(withActorVideo(photos, [...photos, video])).toEqual([...photos, video]);
    expect(withActorVideo(photos, [...photos, video], { ...video, assetId: "v2" })).toEqual([...photos, { ...video, assetId: "v2" }]);
    expect(withActorVideo(photos, [...photos, video], null)).toEqual(photos);
  });
  it("the body needs the single-person confirmation", () => {
    expect(ActorVideoBody.safeParse({ assetId: "v1" }).success).toBe(false);
    expect(ActorVideoBody.safeParse({ assetId: "v1", singlePerson: true }).success).toBe(true);
  });
});
