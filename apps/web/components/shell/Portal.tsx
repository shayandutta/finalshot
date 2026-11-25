"use client";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renders a dialog straight into <body>, so no ancestor's stacking context (a transform, an overflow box, the sidebar's
 * z-index) can trap it: a fixed overlay then always covers the whole window, sidebar included.
 */
export function Portal({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? createPortal(children, document.body) : null;
}
