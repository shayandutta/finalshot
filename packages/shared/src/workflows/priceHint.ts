/**
 * The picker's "~$X for N s" line (WORKFLOWS_PLAN §5). A ROUGH hint from the plan's §7 unit prices, never a quote: the
 * real estimate comes after planning (apps/api/src/quickstart/estimate.ts, the same route the worker takes) and the cap
 * is checked on THAT number. NOT MEASURED: about one shot per 4 s, 2 reference images, Gemini 2K keyframes ~$0.16, Wan
 * clips $0.45 cold + $0.154 warm, Veo 3.1 Fast $0.08/s, full $0.20/s (720p, no audio), a 4 s world-switch bridge.
 */
import type { WorkflowPreset } from "./types";

export const PRICE_HINT_RATES = { keyframe: 0.16, wanCold: 0.45, wanWarm: 0.154, veoFastPerSec: 0.08, veoFullPerSec: 0.2, plan: 0.05, judgePerShot: 0.01 } as const;

export function presetPriceHint(p: WorkflowPreset, durationSec: number): number {
  const r = PRICE_HINT_RATES;
  const shots = Math.max(1, Math.ceil(durationSec / 4));
  const clipSec = durationSec / shots;
  const veoSec = Math.max(4, Math.min(8, Math.ceil(clipSec / 2) * 2)); // Veo makes 4 / 6 / 8 s
  const images = (shots + 2) * r.keyframe;
  const veoRate = (engine: string) => (engine === "veo-full" ? r.veoFullPerSec : r.veoFastPerSec);
  let clips: number;
  if (p.render.engine !== "wan") {
    clips = (shots - 1) * veoSec * veoRate(p.render.engine) + veoSec * (p.render.heroEngine ? veoRate(p.render.heroEngine) : veoRate(p.render.engine));
  } else {
    const heroVeo = p.render.heroEngine ? veoSec * veoRate(p.render.heroEngine) : 0;
    const wanShots = p.render.heroEngine ? shots - 1 : shots;
    clips = heroVeo + (wanShots > 0 ? r.wanCold + (wanShots - 1) * r.wanWarm : 0);
  }
  const bridge = p.render.bridges === "veo-flf" ? 4 * r.veoFullPerSec : 0;
  const takes = p.render.bestOf === 2 ? veoSec * r.veoFastPerSec : 0;
  return Math.round((r.plan + images + clips + bridge + takes + shots * r.judgePerShot) * 10) / 10;
}
