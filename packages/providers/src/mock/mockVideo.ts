import { estimateCredits } from "@frameloop/shared";
import { writeFile } from "node:fs/promises";
import type { GenInput, ProviderAdapter } from "../types";
import { ffmpeg } from "./ffmpeg";
import { colours } from "./look";
import { createMockJob, mockPath, readState, runInBackground } from "../local/jobStore";

const FPS = 24;

/**
 * Placeholder video: a slow zoom into the keyframe (the first ref image),
 * H.264 MP4, 24fps. Without a keyframe it zooms into a seeded gradient instead.
 */
export class MockVideoAdapter implements ProviderAdapter {
  readonly id = "mock:video";
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 10, audio: false };

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const id = await createMockJob();
    const seconds = input.durationSec ?? 3;
    const frames = seconds * FPS;

    runInBackground(id, input.prompt, async () => {
      const out = mockPath(`${id}.mp4`);
      const still = mockPath(`${id}-in.png`);
      if (input.refImages[0]) {
        await writeFile(still, input.refImages[0]);
      } else {
        const [c0, c1] = colours(input.prompt, input.seed);
        await ffmpeg(["-f", "lavfi", "-i", `gradients=s=${input.width}x${input.height}:c0=${c0}:c1=${c1}`, "-frames:v", "1", still]);
      }
      // one still in, `frames` frames out: zoompan's d= is how many frames it emits per input image
      const zoom = `zoompan=z='min(zoom+0.0015,1.3)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${input.width}x${input.height}:fps=${FPS}`;
      await ffmpeg([
        "-i", still,
        "-vf", `scale=${input.width}:${input.height},${zoom},format=yuv420p`,
        "-frames:v", String(frames),
        "-c:v", "libx264", "-preset", "veryfast",
        "-movflags", "+faststart",
        out,
      ]);
      return out;
    });
    return { providerJobId: id };
  }

  getStatus(providerJobId: string) {
    return readState(providerJobId);
  }
}
