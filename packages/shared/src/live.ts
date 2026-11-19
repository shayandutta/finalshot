/**
 * Live updates over SSE that survive API restarts (QUICKSTART_MASTERPLAN D10).
 * The browser's EventSource retries network drops by itself, but gives up for good
 * (readyState CLOSED) when the API answers with an error, e.g. while it restarts.
 * That froze the progress card on "3 generating". Here we reconnect after `retryMs`
 * and call onOpen on every (re)connect so the caller can refetch what it missed.
 */
export interface EventSourceLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
}
export type EventSourceCtor = new (url: string) => EventSourceLike;

export const SSE_CLOSED = 2; // EventSource.CLOSED

export function connectLive(
  url: string,
  handlers: { onMessage: (data: string) => void; onOpen?: () => void },
  deps: { EventSource: EventSourceCtor; retryMs?: number; setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (t: unknown) => void },
): () => void {
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let source: EventSourceLike | null = null;
  let retry: unknown;
  let stopped = false;

  const connect = () => {
    if (stopped) return;
    source = new deps.EventSource(url);
    source.onopen = () => handlers.onOpen?.();
    source.onmessage = (m) => handlers.onMessage(m.data);
    source.onerror = () => {
      if (source?.readyState === SSE_CLOSED && !stopped) retry = later(connect, deps.retryMs ?? 3000);
    };
  };
  connect();
  return () => {
    stopped = true;
    cancel(retry);
    source?.close();
  };
}
