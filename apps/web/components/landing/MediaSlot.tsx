"use client";
import type { MediaSlotData } from "@frameloop/shared";
import { useEffect, useRef } from "react";
import { playVideo } from "@/lib/playVideo";

/**
 * A CMS media slot (VISUAL_PASS §2). With an asset: video plays only while in
 * view (poster first) or an image. Without one: a designed placeholder, an
 * unlit stage with slow drifting light, a hairline frame and a mono label.
 * `fill` makes it cover its parent (full-bleed sections); otherwise the ratio sets its height.
 */
export function MediaSlot({ media, fill = false, className = "", showLabel = true }: { media: MediaSlotData; fill?: boolean; className?: string; showLabel?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = video.current;
    // reduced motion: never autoplay, the poster stays (VISUAL_PASS §4)
    if (!v || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const io = new IntersectionObserver(([e]) => (e?.isIntersecting ? playVideo(v) : v.pause()), { threshold: 0.2 });
    io.observe(v);
    return () => io.disconnect();
  }, [media.src]);

  const box = fill ? "absolute inset-0" : "relative w-full";
  const style = fill ? undefined : { aspectRatio: media.ratio.replace("/", " / ") };

  if (media.src) {
    return (
      <div className={`${box} overflow-hidden ${className}`} style={style}>
        {media.kind === "video" ? (
          <video ref={video} src={media.src} poster={media.poster} muted loop playsInline preload="none" aria-label={media.alt} className="h-full w-full object-cover" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={media.src} alt={media.alt} loading="lazy" decoding="async" className="h-full w-full object-cover" />
        )}
      </div>
    );
  }
  return (
    <div role="img" aria-label={`${media.alt} (placeholder)`} className={`${box} slot-ph ${fill ? "drift" : ""} overflow-hidden ${className}`} style={style}>
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] border border-[var(--border)]" />
      {showLabel && (
        <span className="label absolute bottom-3 left-3 text-[10px] text-text-muted">
          {media.slot.split(".")[0]} · {media.kind} · {media.ratio.replace("/", ":")}
        </span>
      )}
    </div>
  );
}
