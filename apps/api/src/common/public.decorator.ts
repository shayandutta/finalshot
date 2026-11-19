import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "isPublic";

/** Marks a route as not needing the API token (health, webhooks). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
