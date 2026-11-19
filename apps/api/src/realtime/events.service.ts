import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AgentEventSchema, ProgressEventSchema, type AgentEvent, type ProgressEvent } from "@frameloop/shared";
import { Redis } from "ioredis";
import { filter, Subject, type Observable } from "rxjs";
import { env } from "../env";
import { logger } from "../logger";

/**
 * One Redis subscriber per API process, listening to every project's channel.
 * Each SSE connection then filters that single stream by projectId, so 100
 * open browser tabs still mean one Redis connection.
 */
@Injectable()
export class EventsService implements OnModuleInit, OnModuleDestroy {
  private readonly subscriber = new Redis(env.REDIS_URL, { lazyConnect: true });
  private readonly events$ = new Subject<ProgressEvent | AgentEvent>();

  async onModuleInit() {
    await this.subscriber.connect();
    await this.subscriber.psubscribe("frameloop:project:*");
    this.subscriber.on("pmessage", (_pattern, _channel, message) => {
      // worker messages are still external input: validate before forwarding
      const json = safeJson(message);
      const parsed = ProgressEventSchema.safeParse(json);
      const agent = parsed.success ? null : AgentEventSchema.safeParse(json); // Quickstart agent.step / plan.ready
      if (parsed.success) this.events$.next(parsed.data);
      else if (agent?.success) this.events$.next(agent.data);
      else logger.warn({ message: message.slice(0, 200) }, "dropped invalid progress event");
    });
  }

  async onModuleDestroy() {
    this.events$.complete();
    await this.subscriber.quit();
  }

  forProject(projectId: string): Observable<ProgressEvent | AgentEvent> {
    return this.events$.pipe(filter((e) => e.projectId === projectId));
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
