"use client";
import { ProgressEventSchema, type ProgressEvent } from "@frameloop/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "./api";
import type { ApiProject } from "./types";

/**
 * Loads a project and keeps it live via SSE (SPEC §5.8):
 * - every event patches the node's status immediately (cheap, instant badge)
 * - terminal events trigger a debounced refetch for fresh preview URLs
 */
export function useProject(
  projectId: string,
  onEvent?: (e: ProgressEvent) => void,
) {
  const [project, setProject] = useState<ApiProject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const refresh = useCallback(async () => {
    try {
      setProject(await api.getProject(projectId));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [projectId]);

  const refreshSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), 300);
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    // EventSource retries by itself on network drops, but gives up for good if the
    // API answers with an error (e.g. while it restarts); then we reconnect ourselves
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const connect = () => {
      source = new EventSource(api.eventsUrl(projectId));
      source.onerror = () => {
        if (source.readyState === EventSource.CLOSED && !closed)
          retry = setTimeout(connect, 3000);
      };
      source.onmessage = (msg) => {
        const parsed = ProgressEventSchema.safeParse(JSON.parse(msg.data));
        if (!parsed.success) return;
        const ev = parsed.data;
        setProject(
          (p) =>
            p && {
              ...p,
              nodes: p.nodes.map((n) =>
                n.id !== ev.nodeId
                  ? n
                  : ev.continuity
                    ? {
                        ...n,
                        status: ev.status,
                        continuity: { ...n.continuity, ...ev.continuity },
                        continuityJob: null,
                      }
                    : { ...n, status: ev.status },
              ),
            },
        );
        if (ev.message)
          setMessages((m) => ({ ...m, [ev.nodeId]: ev.message! }));
        if (ev.status === "waiting_quota" && ev.message)
          toast.warning(
            `Free daily limit reached. ${ev.message.split(" · ").pop()}`,
          );
        if (ev.status !== "running" && ev.status !== "queued") refreshSoon();
        onEventRef.current?.(ev);
      };
      // EventSource reconnects by itself; refetch on reconnect to catch missed events
      source.onopen = () => refreshSoon();
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      source.close();
    };
  }, [projectId, refreshSoon]);

  return { project, error, messages, refresh };
}

export function useCredits() {
  const [available, setAvailable] = useState<number | null>(null);
  const refresh = useCallback(async () => {
    try {
      setAvailable((await api.credits()).available);
    } catch {
      /* top bar just shows "—" */
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { available, refresh };
}
