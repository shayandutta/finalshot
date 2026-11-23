/**
 * video.play() returns a promise that rejects with an AbortError when a pause() (or a new src)
 * interrupts it, e.g. hover in then out quickly. That is expected, not an error: swallow it so
 * the console stays clean. Anything else (autoplay blocked etc.) is only warned about.
 */
export function playVideo(v: HTMLVideoElement | null | undefined): void {
  if (!v) return;
  const p = v.play();
  if (p && typeof p.catch === "function") {
    p.catch((err: unknown) => {
      if ((err as { name?: string } | null)?.name === "AbortError") return;
      console.warn("video play() failed:", err);
    });
  }
}
