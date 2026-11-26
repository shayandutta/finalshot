import { z } from "zod";
import { REF_VIDEO_MAX_SEC } from "./referenceVideo";

/** Upload rules (SPEC_ADDENDUM_2 §3.3). Anything else is rejected. */
export const UPLOAD_RULES = {
  image: { maxBytes: 15 * 1024 * 1024, types: { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" } },
  video: { maxBytes: 300 * 1024 * 1024, types: { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" } },
} as const;

export type UploadKind = keyof typeof UPLOAD_RULES;

/** Returns { kind, ext } for an allowed type and size, or an error message. */
export function checkUpload(mimeType: string, sizeBytes: number): { kind: UploadKind; ext: string } | { error: string } {
  for (const kind of ["image", "video"] as const) {
    const rule = UPLOAD_RULES[kind];
    const ext = (rule.types as Record<string, string>)[mimeType];
    if (!ext) continue;
    if (sizeBytes > rule.maxBytes) return { error: `${kind}s can be at most ${rule.maxBytes / 1024 / 1024} MB` };
    if (sizeBytes <= 0) return { error: "empty file" };
    return { kind, ext };
  }
  return { error: `unsupported file type ${mimeType}: images jpg/png/webp/avif, videos mp4/mov/webm` };
}

export const LoginBody = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });
export const ChangePasswordBody = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(12, "use at least 12 characters").max(200),
});
export const CreateAdminBody = z.object({ email: z.string().email().max(254), role: z.enum(["ADMIN", "EDITOR"]) });
export const UpdateAdminBody = z.object({ role: z.enum(["ADMIN", "EDITOR"]).optional(), active: z.boolean().optional() }).refine((b) => b.role !== undefined || b.active !== undefined, "send role and/or active");
export const CreateUploadBody = z.object({ filename: z.string().min(1).max(255), mimeType: z.string().min(1).max(100), sizeBytes: z.number().int().positive() });
export const UpdateMediaBody = z.object({ altText: z.string().max(300).optional(), credit: z.string().max(200).nullable().optional() });

export interface AdminMe {
  id: string;
  email: string;
  role: "ADMIN" | "EDITOR";
  mustChangePassword: boolean;
}

export interface MediaAssetView {
  id: string;
  kind: "image" | "video";
  status: "uploading" | "processing" | "ready" | "failed";
  width: number | null;
  height: number | null;
  durationSec: number | null;
  sizeBytes: number;
  mimeType: string;
  altText: string;
  credit: string | null;
  error: string | null;
  createdAt: string;
  url: string | null; // optimized (video) or original (image)
  posterUrl: string | null;
  previewUrl: string | null;
}

/** WORKFLOWS_PLAN §4h (Phase 6e): the user's voice recordings (mp3 / wav / m4a, at most 50 MB, 10 min); the CMS never takes audio. */
export const AUDIO_UPLOAD = { maxBytes: 50 * 1024 * 1024, maxSec: 600, types: { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac" } as Record<string, string> } as const;
/**
 * Round 2c: other common types are converted with ffmpeg after upload instead of being refused (where ffmpeg can read
 * them): stills -> PNG, videos -> MP4 (H.264 + AAC), recordings -> M4A (AAC). The size limits stay those of the kind.
 */
export const CONVERT_UPLOAD: Record<string, { kind: UploadKind | "audio"; ext: string; to: { mimeType: string; ext: string } }> = {
  "image/gif": { kind: "image", ext: "gif", to: { mimeType: "image/png", ext: "png" } },
  "image/bmp": { kind: "image", ext: "bmp", to: { mimeType: "image/png", ext: "png" } },
  "image/tiff": { kind: "image", ext: "tiff", to: { mimeType: "image/png", ext: "png" } },
  "image/heic": { kind: "image", ext: "heic", to: { mimeType: "image/png", ext: "png" } },
  "video/webm": { kind: "video", ext: "webm", to: { mimeType: "video/mp4", ext: "mp4" } },
  "video/x-matroska": { kind: "video", ext: "mkv", to: { mimeType: "video/mp4", ext: "mp4" } },
  "video/x-msvideo": { kind: "video", ext: "avi", to: { mimeType: "video/mp4", ext: "mp4" } },
  "audio/webm": { kind: "audio", ext: "webm", to: { mimeType: "audio/mp4", ext: "m4a" } },
  "audio/ogg": { kind: "audio", ext: "ogg", to: { mimeType: "audio/mp4", ext: "m4a" } },
  "audio/opus": { kind: "audio", ext: "opus", to: { mimeType: "audio/mp4", ext: "m4a" } },
  "audio/flac": { kind: "audio", ext: "flac", to: { mimeType: "audio/mp4", ext: "m4a" } },
  "audio/x-flac": { kind: "audio", ext: "flac", to: { mimeType: "audio/mp4", ext: "m4a" } },
};
export const USER_UPLOAD_MAX = { image: 15 * 1024 * 1024, video: 200 * 1024 * 1024, audio: AUDIO_UPLOAD.maxBytes } as const;

/** The chat's uploads: images and videos as the CMS, plus audio; other common types are converted (CONVERT_UPLOAD). */
export function checkUserUpload(mimeType: string, sizeBytes: number): { kind: UploadKind | "audio"; ext: string; convert?: { mimeType: string; ext: string } } | { error: string } {
  const conv = CONVERT_UPLOAD[mimeType];
  if (conv) {
    if (sizeBytes <= 0) return { error: "empty file" };
    const max = USER_UPLOAD_MAX[conv.kind];
    if (sizeBytes > max) return { error: `${conv.kind === "audio" ? "recordings" : `${conv.kind}s`} can be at most ${max / 1024 / 1024} MB` };
    return { kind: conv.kind, ext: conv.ext, convert: conv.to };
  }
  const ext = AUDIO_UPLOAD.types[mimeType];
  if (!ext) return checkUpload(mimeType, sizeBytes);
  if (sizeBytes <= 0) return { error: "empty file" };
  if (sizeBytes > AUDIO_UPLOAD.maxBytes) return { error: `recordings can be at most ${AUDIO_UPLOAD.maxBytes / 1024 / 1024} MB` };
  return { kind: "audio", ext };
}

/** Round 2c: the longest reference video / recording the chat keeps (a longer one opens the in / out picker). */
export const USER_UPLOAD_MAX_SEC = { video: REF_VIDEO_MAX_SEC, audio: AUDIO_UPLOAD.maxSec } as const;

/**
 * Round 2c, in the browser before any upload: the type and size (the server says the same), and when the length is known
 * (the file's own metadata) a too-long video / recording asks for in / out instead of failing after the upload.
 */
export function precheckUpload(mimeType: string, sizeBytes: number, durationSec?: number): { ok: true; kind: UploadKind | "audio"; convert: boolean } | { error: string } | { trim: { kind: "video" | "audio"; durationSec: number; maxSec: number } } {
  const r = checkUserUpload(mimeType, sizeBytes);
  if ("error" in r) return r;
  if ((r.kind === "video" || r.kind === "audio") && durationSec !== undefined && durationSec > USER_UPLOAD_MAX_SEC[r.kind] + 1) return { trim: { kind: r.kind, durationSec, maxSec: USER_UPLOAD_MAX_SEC[r.kind] } };
  return { ok: true, kind: r.kind, convert: !!r.convert };
}
