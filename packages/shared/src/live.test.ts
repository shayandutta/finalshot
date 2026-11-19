import { describe, expect, it } from "vitest";
import { connectLive, SSE_CLOSED, type EventSourceLike } from "./live";

/** A fake EventSource the test drives by hand. */
class FakeSource implements EventSourceLike {
  static all: FakeSource[] = [];
  readyState = 0;
  onopen: EventSourceLike["onopen"] = null;
  onmessage: EventSourceLike["onmessage"] = null;
  onerror: EventSourceLike["onerror"] = null;
  closed = false;
  constructor(readonly url: string) { FakeSource.all.push(this); }
  open() { this.readyState = 1; this.onopen?.({}); }
  send(data: string) { this.onmessage?.({ data }); }
  fail(closed: boolean) { this.readyState = closed ? SSE_CLOSED : 0; this.onerror?.({}); }
  close() { this.closed = true; this.readyState = SSE_CLOSED; }
}

function setup() {
  FakeSource.all = [];
  const timers: (() => void)[] = [];
  const messages: string[] = [];
  let opens = 0;
  const stop = connectLive("/events", { onMessage: (d) => messages.push(d), onOpen: () => opens++ }, {
    EventSource: FakeSource, retryMs: 3000, setTimeout: (fn) => timers.push(fn), clearTimeout: () => undefined,
  });
  return { stop, timers, messages, opens: () => opens };
}

describe("connectLive (D10: the progress card froze on '3 generating')", () => {
  it("delivers messages and calls onOpen", () => {
    const t = setup();
    FakeSource.all[0]!.open();
    FakeSource.all[0]!.send("a");
    expect(t.messages).toEqual(["a"]);
    expect(t.opens()).toBe(1);
  });

  it("after the API answers with an error (EventSource gives up), it reconnects and refetches", () => {
    const t = setup();
    FakeSource.all[0]!.open();
    FakeSource.all[0]!.fail(true); // API restarting: browser closes the stream for good
    expect(t.timers).toHaveLength(1);
    t.timers[0]!(); // 3s later
    expect(FakeSource.all).toHaveLength(2);
    FakeSource.all[1]!.open();
    expect(t.opens()).toBe(2); // the caller refetches on every (re)connect: missed "succeeded" events show up
    FakeSource.all[1]!.send("b");
    expect(t.messages).toEqual(["b"]);
  });

  it("leaves plain network blips to the browser's own retry", () => {
    const t = setup();
    FakeSource.all[0]!.fail(false);
    expect(t.timers).toHaveLength(0);
    expect(FakeSource.all).toHaveLength(1);
  });

  it("stop() closes the stream and never reconnects", () => {
    const t = setup();
    t.stop();
    expect(FakeSource.all[0]!.closed).toBe(true);
    FakeSource.all[0]!.fail(true);
    t.timers.forEach((fn) => fn());
    expect(FakeSource.all).toHaveLength(1);
  });
});
