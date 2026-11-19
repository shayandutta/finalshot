import { Controller, Get, Injectable, Module, OnModuleDestroy } from "@nestjs/common";
import { createNeuronBudget } from "@frameloop/providers";
import { Redis } from "ioredis";
import { env } from "../env";

/** Free-tier usage for the top bar quota chips (SPEC_ADDENDUM B4.3). */
@Injectable()
export class UsageService implements OnModuleDestroy {
  private readonly redis = new Redis(env.REDIS_URL, { lazyConnect: true });
  private readonly budget = createNeuronBudget(this.redis, env.CF_DAILY_NEURON_BUDGET);

  async get() {
    return {
      providerMode: env.PROVIDER_MODE,
      cloudflare: { neuronsToday: Math.round(await this.budget.usedToday()), neuronBudget: env.CF_DAILY_NEURON_BUDGET },
    };
  }

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }
}

@Controller("usage")
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get()
  get() {
    return this.usage.get();
  }
}

@Module({ controllers: [UsageController], providers: [UsageService] })
export class UsageModule {}
