import type { NodeType } from "@frameloop/shared";
import { Clapperboard, Film, Image as ImageIcon, MapPin, UserRound, type LucideIcon } from "lucide-react";

/** Display info per node type. Lane = canvas column (SPEC_ADDENDUM B4.3). */
export const NODE_META: Record<NodeType, { label: string; icon: LucideIcon; lane: number; media: "image" | "video" }> = {
  character_sheet: { label: "Character", icon: UserRound, lane: 0, media: "image" },
  location_ref: { label: "Location", icon: MapPin, lane: 0, media: "image" },
  shot_keyframe: { label: "Keyframe", icon: ImageIcon, lane: 1, media: "image" },
  shot_video: { label: "Shot video", icon: Clapperboard, lane: 2, media: "video" },
  final_film: { label: "Final film", icon: Film, lane: 3, media: "video" },
};

export const LANES = ["Characters & Locations", "Keyframes", "Videos", "Film"];

/** Params a freshly added node starts with (all valid per the shared Zod schemas). */
export const DEFAULT_PARAMS: Record<NodeType, Record<string, unknown>> = {
  character_sheet: { description: "A new character", style: "" },
  location_ref: { description: "A new location" },
  shot_keyframe: { action: "Describe what happens", camera: "medium" },
  shot_video: { motionPrompt: "slow push in", durationSec: 3 },
  final_film: { shotOrder: [] },
};

/** One-line summary shown on the node card. */
export function summary(type: NodeType, params: Record<string, unknown>): string {
  switch (type) {
    case "character_sheet":
    case "location_ref":
      return String(params.description ?? "");
    case "shot_keyframe":
      return `${String(params.camera).replace("_", " ")} · ${params.action}`;
    case "shot_video":
      return `${params.durationSec}s · ${params.motionPrompt}`;
    case "final_film":
      return "All shots, in order";
  }
}
