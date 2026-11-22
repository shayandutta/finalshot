import { describe, expect, it } from "vitest";
import { filmProgress, movieView, type FilmViewNode } from "./filmView";

/** A small project: 2 cast/place photos, 3 shots (keyframe + clip each), the final film. */
function project(s: { images?: string; videos?: string[]; film?: string; filmUrl?: string | null }): FilmViewNode[] {
  const img = s.images ?? "succeeded";
  const vids = s.videos ?? ["succeeded", "succeeded", "succeeded"];
  const done = (st: string) => st === "succeeded";
  return [
    { id: "cast1", type: "character_sheet", status: img, outputUrl: done(img) ? "u/cast1.png" : null },
    { id: "loc1", type: "location_ref", status: img, outputUrl: done(img) ? "u/loc1.png" : null },
    ...vids.flatMap((v, i) => [
      { id: `kf${i + 1}`, type: "shot_keyframe", status: img, outputUrl: done(img) ? `u/kf${i + 1}.png` : null },
      { id: `v${i + 1}`, type: "shot_video", status: v, outputUrl: done(v) ? `u/clip${i + 1}.mp4` : null },
    ]),
    { id: "film", type: "final_film", status: s.film ?? "succeeded", outputKey: "projects/p/nodes/film/out.mp4", outputUrl: s.filmUrl === undefined ? "u/film-finished.mp4" : s.filmUrl },
  ];
}
const clipUrls = (nodes: FilmViewNode[]) => nodes.filter((n) => n.type === "shot_video").map((n) => n.outputUrl).filter(Boolean);

describe("movie view (PHASE 2a): the page shows the film, not clips", () => {
  it("one player with the final film; Download is the same node's file", () => {
    const nodes = project({});
    const v = movieView(nodes, { finish: { applied: true, reason: null } });
    expect(v.progress).toMatchObject({ done: true, label: "Movie ready" });
    expect(v.player).toEqual({ nodeId: "film", url: "u/film-finished.mp4" });
    expect(v.download).toEqual({ nodeId: v.player!.nodeId }); // the API presigns this node's outputKey: the file the player shows
    expect(clipUrls(nodes)).not.toContain(v.player!.url);
    expect(v.note).toBeNull();
  });

  it("clips and keyframes appear only in 'Show how it was made'", () => {
    const nodes = project({});
    const v = movieView(nodes);
    expect(v.howItWasMade.clips.map((c) => c.outputUrl)).toEqual(["u/clip1.mp4", "u/clip2.mp4", "u/clip3.mp4"]);
    expect(v.howItWasMade.keyframes.map((k) => k.id)).toEqual(["kf1", "kf2", "kf3"]);
    // nothing outside that section carries a clip URL
    const { howItWasMade: _hidden, ...main } = v;
    for (const url of clipUrls(nodes)) expect(JSON.stringify(main)).not.toContain(url!);
  });

  it("finishing failed: the assembled film with a note, never clips", () => {
    const nodes = project({ filmUrl: "u/film-assembled.mp4" });
    const v = movieView(nodes, { finish: { applied: false, reason: "finisher timed out after 600 s" } });
    expect(v.player?.url).toBe("u/film-assembled.mp4");
    expect(v.note).toBe("Shown without finishing: finisher timed out after 600 s");
  });

  it("finishing off (no record): no note", () => {
    expect(movieView(project({}), { finish: null }).note).toBeNull();
  });

  it("while the film is made: no player, no download, no clip in the main view", () => {
    const nodes = project({ videos: ["succeeded", "running", "queued"], film: "queued", filmUrl: null });
    const v = movieView(nodes);
    expect(v.player).toBeNull();
    expect(v.download).toBeNull();
    expect(v.progress.label).toBe("Shots 1/3");
  });

  it("a Remake in flight keeps the previous take on the player, with the progress line above it (Shayan, 2026-11-22)", () => {
    const v = movieView(project({ videos: ["queued", "queued", "queued"], film: "queued" }));
    expect(v.player).toMatchObject({ previous: true });
    expect(v.download?.nodeId).toBe(v.player?.nodeId); // Download = the file the player shows
    expect(v.progress.label).toBe("Shots 0/3");
  });
  it("the very first take: no player until the film lands", () => {
    const v = movieView(project({ videos: ["queued", "queued", "queued"], film: "queued", filmUrl: null }));
    expect(v.player).toBeNull();
    expect(v.download).toBeNull();
  });
});

describe("progress: Planning -> Frames -> Shots x/N -> Editing -> Finishing", () => {
  const label = (s: Parameters<typeof project>[0], msg?: string) => filmProgress(project(s), msg).label;
  it("walks the steps from the node statuses", () => {
    expect(label({ images: "idle", videos: ["idle", "idle", "idle"], film: "idle", filmUrl: null })).toBe("Planning");
    expect(label({ images: "running", videos: ["queued", "queued", "queued"], film: "queued", filmUrl: null })).toBe("Frames");
    expect(label({ images: "succeeded", videos: ["queued", "queued", "queued"], film: "queued", filmUrl: null })).toBe("Shots 0/3");
    expect(label({ videos: ["succeeded", "succeeded", "running"], film: "queued", filmUrl: null })).toBe("Shots 2/3");
    expect(label({ videos: ["succeeded", "succeeded", "waiting_quota"], film: "queued", filmUrl: null })).toBe("Shots 2/3");
    expect(label({ film: "queued", filmUrl: null })).toBe("Editing");
    expect(label({ film: "running", filmUrl: null }, "editing")).toBe("Editing");
    expect(label({ film: "running", filmUrl: null }, "finishing")).toBe("Finishing");
    expect(label({})).toBe("Movie ready");
  });
  it("a stale 'finishing' message does not skip Editing on the next take", () => {
    expect(label({ film: "queued", filmUrl: null }, "finishing")).toBe("Editing");
  });
  it("step index follows the order", () => {
    const idx = (s: Parameters<typeof project>[0], msg?: string) => filmProgress(project(s), msg).index;
    expect([
      idx({ images: "idle", videos: ["idle"], film: "idle", filmUrl: null }),
      idx({ images: "running", videos: ["queued"], film: "queued", filmUrl: null }),
      idx({ videos: ["running"], film: "queued", filmUrl: null }),
      idx({ film: "running", filmUrl: null }),
      idx({ film: "running", filmUrl: null }, "finishing"),
      idx({}),
    ]).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it("a failed shot with nothing running: stopped at that step", () => {
    const p = filmProgress(project({ videos: ["succeeded", "failed", "succeeded"], film: "idle", filmUrl: null }));
    expect(p).toMatchObject({ stopped: true, label: "Stopped at Shots 2/3", done: false });
  });
});
