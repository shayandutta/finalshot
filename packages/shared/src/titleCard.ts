import { z } from "zod";

/**
 * Ads gap #14 (title card): an opening card with the film's title, joined BEFORE the first shot by assembly
 * (apps/worker/src/assembly/brand.ts joinBrandCard "start"), in the brand kit's font and colours, else Instrument Serif
 * on the film's first-frame edge colour. Only when the user's text asks for a title: the planner may set plan.titleCard
 * (creative path), and code decides from the session's user text (titleCardFor), so a planner that adds one unasked
 * never puts a card on the film. Pure.
 */
export const TitleCardSchema = z.object({
  text: z.string().trim().min(1).max(60),
  style: z.enum(["serif", "sans"]).default("serif"),
});
export type TitleCard = z.infer<typeof TitleCardSchema>;

/** The user's text asks for an opening title ("a title card", "opening title", "titled "X"", "title: X"). */
const ASKS = /\b(title[- ]cards?|opening titles?|title screens?|intro titles?|titled|with (?:a|the) title|title\s*:)/i;
const QUOTED = /(?:title(?:[- ]card)?(?:\s*(?:reads|reading|says|saying|is|of))?\s*:?|titled|called)\s*["“'‘]([^"”'’]{1,60})["”'’]/i;
const COLON = /\btitle(?:[- ]card)?\s*:\s*([^\n.;"“]{1,60})/i;

export const asksForTitleCard = (text: string): boolean => ASKS.test(text);

/** The title the user's text spells out, if any ("titled "Morning Run"", "title: Morning Run"). */
export function titleFromText(text: string): string | undefined {
  const t = QUOTED.exec(text)?.[1] ?? COLON.exec(text)?.[1];
  return t?.trim() || undefined;
}

/**
 * The film's title card, or undefined. Asked for in the user's text only; the words: the user's own title, else the
 * planner's titleCard text, else the plan's title. Style: "sans" when the text says sans(-serif), else the planner's,
 * else serif.
 */
export function titleCardFor(userText: string, plan: { title?: string; titleCard?: { text?: string; style?: string } } | null | undefined): TitleCard | undefined {
  if (!asksForTitleCard(userText)) return undefined;
  const text = titleFromText(userText) ?? plan?.titleCard?.text?.trim() ?? plan?.title?.trim();
  if (!text) return undefined;
  const style = /\bsans(?:[- ]serif)?\b/i.test(userText) ? "sans" : plan?.titleCard?.style === "sans" ? "sans" : "serif";
  const parsed = TitleCardSchema.safeParse({ text: text.slice(0, 60), style });
  return parsed.success ? parsed.data : undefined;
}

/** Every user message's text in a session's messages, joined (the title card is asked for anywhere in the chat). */
export function sessionUserText(messages: unknown): string {
  return Array.isArray(messages) ? (messages as { role?: string; text?: unknown }[]).filter((m) => m?.role === "user" && typeof m.text === "string").map((m) => m.text as string).join("\n") : "";
}
