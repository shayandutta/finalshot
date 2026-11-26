import { AUDIO_UPLOAD, CONVERT_UPLOAD } from "@frameloop/shared";

/**
 * Leftovers L3: the file types every upload button accepts, the same as the composer's: the native ones plus the types
 * the server converts with ffmpeg (CONVERT_UPLOAD: gif / heic -> PNG, webm / mkv -> MP4, ogg / flac -> M4A).
 */
const converted = (prefix: string) => Object.keys(CONVERT_UPLOAD).filter((t) => t.startsWith(prefix));
export const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp", ...converted("image/")];
/** A voice recording, or a video with the user's voice. */
export const VOICE_TYPES = [...Object.keys(AUDIO_UPLOAD.types), ...converted("audio/"), "video/mp4", "video/quicktime", ...converted("video/")];
