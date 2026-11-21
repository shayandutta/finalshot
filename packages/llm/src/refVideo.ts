import { RefLookSchema, RefShotDescriptionsSchema } from "@frameloop/shared";
import type { LlmClient } from "./client";
import { REF_VIDEO_DESCRIBE_SYSTEM, REF_VIDEO_LOOK_SYSTEM, refVideoDescribePrompt } from "./prompts/screenwriter";

/**
 * The vision half of the reference video analyzer (A2.5): shots described in batches (first +
 * last frame each, one call per batch) and the overall look from a few middle frames. Uses the
 * text model (flash-lite), never the judge's flash quota.
 */
export function refVideoDescribers(llm: LlmClient, projectId?: string) {
  return {
    describe: async (batch: { index: number; frames: Buffer[] }[]) => {
      const { value } = await llm.structured(RefShotDescriptionsSchema, {
        purpose: "refvideo", system: REF_VIDEO_DESCRIBE_SYSTEM, prompt: refVideoDescribePrompt(batch.map((b) => b.index)),
        images: batch.flatMap((b) => b.frames.map((data) => ({ mimeType: "image/jpeg", data }))), ...(projectId ? { projectId } : {}),
      });
      return value.shots;
    },
    look: async (frames: Buffer[]) => {
      const { value } = await llm.structured(RefLookSchema, {
        purpose: "refvideo", system: REF_VIDEO_LOOK_SYSTEM, prompt: "The look of this video:",
        images: frames.map((data) => ({ mimeType: "image/jpeg", data })), ...(projectId ? { projectId } : {}),
      });
      return value;
    },
  };
}
