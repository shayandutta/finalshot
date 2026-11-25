/// <reference types="@cloudflare/workers-types" />
/** /thaw/* : .mp4 files answer Range requests with 206 (iOS Safari needs it to play video); see ../_range.ts. */
export { onRequest } from "../_range";
