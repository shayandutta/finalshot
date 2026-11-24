/**
 * E1 libraries + @mentions (docs/ENTERPRISE_PLAN.md §4): a user's saved actors (real people, with consent), products,
 * places and looks, reused across films. "@maya drinks @northfield at dawn" binds those items to the plan by role and
 * by name, instead of the planner guessing what an attached photo is for.
 */
import { z } from "zod";

export const LIBRARY_KINDS = ["actor", "product", "location", "style", "logo"] as const; // logo: E5 brand finishing only (never a planner reference)
export type LibraryKind = (typeof LIBRARY_KINDS)[number];
export type ReferenceRole = "character" | "subject" | "location" | "style";

/** @handle: lowercase letters, digits, - and _, 2-32 chars, starts with a letter or digit. */
export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export const LibraryItemBody = z.object({
  kind: z.enum(LIBRARY_KINDS),
  handle: z.string().trim().toLowerCase().regex(HANDLE_RE, "handle: 2-32 lowercase letters, digits, - or _"),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(400).default(""),
  labelText: z.string().trim().max(300).optional(), // products: the exact printed label (E2 checks every frame against it)
  assetId: z.string().min(1).max(40),
  /** actors: "this is me, or I have this person's permission" (required when the photo shows a face) */
  consent: z.boolean().optional(),
});
export type LibraryItemInput = z.infer<typeof LibraryItemBody>;

export const LibraryItemPatch = LibraryItemBody.omit({ kind: true, assetId: true }).partial();

/** The @handles a text mentions, lowercased, unique, in order (an e-mail address is not a mention). */
export function parseMentions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(^|[^a-z0-9_.@])@([a-z0-9][a-z0-9_-]{1,31})/gi)) {
    const h = m[2]!.toLowerCase();
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

export function mentionRole(kind: LibraryKind): ReferenceRole | null {
  return kind === "actor" ? "character" : kind === "product" ? "subject" : kind === "logo" ? null : kind;
}

export interface MentionedItem { handle: string; kind: LibraryKind; name: string; description: string; labelText?: string | null }

/** The planner's note for a mentioned item: its role is known, and it must keep the item's NAME (binding is by name). */
export function mentionNote(it: MentionedItem): string {
  const d = it.description ? `: ${it.description}` : "";
  if (it.kind === "actor") return `The user's cast member "${it.name}" (@${it.handle}), a real PERSON from their photo. Use exactly the name "${it.name}" for this character; their look comes from the photo${d}`;
  if (it.kind === "product") return `The user's PRODUCT "${it.name}" (@${it.handle}) must appear in the film as a subject of kind product named exactly "${it.name}"${it.labelText ? `; its printed label reads "${it.labelText}"` : ""}${d}`;
  if (it.kind === "logo") return `The user's LOGO "${it.name}" (@${it.handle}) is added to the finished ad by code: do not draw it in any shot`;
  if (it.kind === "location") return `The user's PLACE "${it.name}" (@${it.handle}) from their photo: set the film in it${d}`;
  return `The user's LOOK "${it.name}" (@${it.handle}): copy its colours, light and mood only${d}`;
}

/** The text the planner reads: "@maya" -> "Maya" (handles are for the user, names are for the story). */
export function resolveMentions(text: string, items: readonly Pick<MentionedItem, "handle" | "name">[]): string {
  const byHandle = new Map(items.map((i) => [i.handle.toLowerCase(), i.name]));
  return text.replace(/(^|[^a-z0-9_.@])@([a-z0-9][a-z0-9_-]{1,31})/gi, (all, pre: string, h: string) => (byHandle.has(h.toLowerCase()) ? `${pre}${byHandle.get(h.toLowerCase())}` : all));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Which plan entity a named reference belongs to: the character/subject whose name matches (exact, then contains),
 * else the first one no other reference took. Returns undefined when nothing fits.
 */
export function bindByName(name: string | undefined, entities: readonly { id: string; name: string }[], taken: ReadonlySet<string>): string | undefined {
  const free = entities.filter((e) => !taken.has(e.id));
  if (name) {
    const n = norm(name);
    const hit = free.find((e) => norm(e.name) === n) ?? free.find((e) => norm(e.name).includes(n) || n.includes(norm(e.name)));
    if (hit) return hit.id;
  }
  return free[0]?.id;
}
