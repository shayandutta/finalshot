import { estimateCredits } from "@frameloop/shared";
import type { GenInput, ProviderAdapter } from "../types";
import { ffmpeg, hasDrawtext, safeText } from "./ffmpeg";
import { colours, shapeFilter } from "./look";
import { createMockJob, mockPath, readState, runInBackground } from "../local/jobStore";

/**
 * Placeholder images made locally with ffmpeg: a seeded colour gradient,
 * a shape per node type, and the prompt as text when ffmpeg supports it.
 * Free, offline, and deterministic. The default in dev.
 */
export class MockImageAdapter implements ProviderAdapter {
  readonly id = "mock:image";
  readonly capabilities = { kind: "image" as const, imageRefs: 4 };

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const id = await createMockJob();
    runInBackground(id, input.prompt, async () => {
      const out = mockPath(`${id}.png`);
      const [c0, c1] = colours(input.prompt, input.seed);
      const filters = [shapeFilter(input.nodeType, input.width, input.height)];
      if (await hasDrawtext()) {
        filters.push(`drawtext=text='${safeText(input.prompt)}':x=24:y=h-48:fontsize=22:fontcolor=white`);
      }
      await ffmpeg([
        "-f", "lavfi",
        "-i", `gradients=s=${input.width}x${input.height}:c0=${c0}:c1=${c1}:n=2:seed=${input.seed % 2 ** 31}`,
        "-vf", filters.join(","),
        "-frames:v", "1",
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
