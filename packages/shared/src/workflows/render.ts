/**
 * Phase 2 (docs/WORKFLOWS_PLAN.md §3): how a shot video is rendered = the preset's `render` defaults, with the old env
 * switches kept as GLOBAL overrides / kill-switches. Order: env kill-switch > env override > preset > code default.
 * The API's estimate and the worker's route both call this, so the price always matches the route. Pure.
 *
 *   PREMIUM_VIDEO=off        -> no Veo anywhere (kill-switch; also no Veo bridges)
 *   PREMIUM_VIDEO=all|hero   -> that scope for every preset (as before presets); PREMIUM_HERO=1 = hero
 *   PREMIUM_VIDEO unset      -> the preset: engine veo-* = every shot, heroEngine veo-* = the hero close-up, else Wan
 *   GEMINI_BACKEND!=vertex   -> Veo is unavailable: Wan everywhere, whatever the preset says (as before)
 *   HERO_TIER / BEST_OF      -> set = they win; unset = the preset's heroTier / bestOf
 *   MORPH_BRIDGES=1          -> Wan first-last-frame bridges (as before); =0 -> no bridges (kill-switch)
 *   PREMIUM_VIDEO=all        -> Veo bridges (as before); else the preset's `bridges` (veo-flf needs Veo available)
 */
import type { HeroTier, WorkflowPreset } from "./types";
import { workflowPresetFor, type WorkflowSelection } from "./index";

type Env = Record<string, string | undefined>;
const val = (env: Env, k: string) => (env[k] ?? "").trim().toLowerCase();

export interface RenderRoute {
  /** which shot videos go to Veo: every one, the hero close-up only, or none */
  veo: "all" | "hero" | "off";
  /** the Veo tier of a non-hero Veo shot (engine veo-full = "full") */
  shotTier: HeroTier;
  /** the Veo tier of the hero close-up */
  heroTier: HeroTier;
  bestOf: 1 | 2;
  /** the Veo tier of a bridge clip (the preset's; fast unless it says otherwise) */
  bridgeTier: HeroTier;
  /** who makes morph / world_swap bridges; undefined = none (the edit cuts, or uses an edit-side switch) */
  bridges: "veo" | "wan" | undefined;
  /** where each decision came from (for logs and the estimate's note) */
  source: { veo: "env" | "preset" | "unavailable"; heroTier: "env" | "preset"; bestOf: "env" | "preset"; bridges: "env" | "preset" | "unavailable" };
}

/** Veo can run at all: the Vertex backend (the Veo client lives there). Same test as premiumVideoMode in packages/llm. */
export const veoAvailable = (env: Env) => val(env, "GEMINI_BACKEND") === "vertex";

export function renderRoute(preset: WorkflowPreset, env: Env): RenderRoute {
  const r = preset.render;
  const pv = val(env, "PREMIUM_VIDEO");
  const available = veoAvailable(env);
  // which shots on Veo
  let veo: RenderRoute["veo"];
  let veoSrc: RenderRoute["source"]["veo"];
  if (!available) { veo = "off"; veoSrc = "unavailable"; }
  else if (pv === "off" || pv === "all" || pv === "hero") { veo = pv; veoSrc = "env"; }
  else if (env.PREMIUM_HERO === "1") { veo = "hero"; veoSrc = "env"; }
  else { veo = r.engine !== "wan" ? "all" : r.heroEngine ? "hero" : "off"; veoSrc = "preset"; }
  // tiers
  const ht = val(env, "HERO_TIER");
  const envTier = ht === "fast" || ht === "full" || ht === "full1080" ? (ht as HeroTier) : undefined;
  const presetHero: HeroTier = r.heroEngine === "veo-full" ? (r.heroTier === "fast" ? "full" : r.heroTier) : r.heroTier;
  const heroTier = envTier ?? presetHero;
  const shotTier: HeroTier = veoSrc === "preset" && r.engine === "veo-full" ? "full" : "fast";
  // takes
  const bo = val(env, "BEST_OF");
  const bestOf: 1 | 2 = bo === "2" ? 2 : bo === "1" ? 1 : r.bestOf;
  // bridges
  let bridges: RenderRoute["bridges"];
  let bSrc: RenderRoute["source"]["bridges"];
  if (env.MORPH_BRIDGES === "0") { bridges = undefined; bSrc = "env"; }
  else if (pv === "all") { bridges = "veo"; bSrc = "env"; } // as before presets (bridgeEngine)
  else if (env.MORPH_BRIDGES === "1") { bridges = "wan"; bSrc = "env"; }
  else if (r.bridges === "veo-flf") { bridges = available && pv !== "off" ? "veo" : undefined; bSrc = available && pv !== "off" ? "preset" : "unavailable"; }
  else if (r.bridges === "wan-flf") { bridges = "wan"; bSrc = "preset"; }
  else { bridges = undefined; bSrc = "preset"; }
  return { veo, shotTier, heroTier, bestOf, bridges, bridgeTier: r.bridgeTier ?? "fast", source: { veo: veoSrc, heroTier: envTier ? "env" : "preset", bestOf: bo === "1" || bo === "2" ? "env" : "preset", bridges: bSrc } };
}

/** The route for a session, plan or resolved spec (style + look are enough; see workflowFor). */
export function renderRouteFor(sel: WorkflowSelection | null | undefined, env: Env): RenderRoute {
  return renderRoute(workflowPresetFor(sel), env);
}
