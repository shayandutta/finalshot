/** Early-access waitlist (the public landing page). */
import { z } from "zod";

export const WAITLIST_ROLES = ["brand", "creator", "filmmaker", "other"] as const;
export type WaitlistRole = (typeof WAITLIST_ROLES)[number];

export const WaitlistBody = z.object({
  email: z.string().trim().toLowerCase().max(254).email("enter a valid email"),
  role: z.enum(WAITLIST_ROLES).default("other"),
  note: z.string().trim().max(500).default(""),
  /** honeypot: a hidden field people never fill; bots do */
  website: z.string().max(200).optional(),
});
export type WaitlistInput = z.infer<typeof WaitlistBody>;
