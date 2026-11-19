import { FalWebhookController } from "./falWebhook.controller";
import { Module } from "@nestjs/common";
import { kaggleConfigFromEnv, ProviderRegistry } from "@frameloop/providers";
import { env } from "../env";
import { CreditsController } from "./credits.controller";
import { JobsController } from "./jobs.controller";
import { JobsService } from "./jobs.service";

@Module({
  controllers: [JobsController, CreditsController, FalWebhookController],
  providers: [
    JobsService,
    // the API only uses adapters to estimate cost; the worker does the calls
    {
      provide: ProviderRegistry,
      useFactory: () =>
        new ProviderRegistry(env.PROVIDER_MODE, {
          cloudflare: { accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN, model: env.CF_IMAGE_MODEL },
          kaggle: kaggleConfigFromEnv(process.env), // the API only estimates; the worker runs Kaggle
          modal: { url: env.MODAL_VIDEO_URL, proxyKey: env.MODAL_PROXY_KEY, proxySecret: env.MODAL_PROXY_SECRET },
          paid: {
            fal: { key: env.FAL_KEY, webhookUrl: env.FAL_WEBHOOK_URL || undefined },
            draftModel: env.SEEDANCE_DRAFT_MODEL,
            finalModel: env.SEEDANCE_FINAL_MODEL,
            openai: { apiKey: env.OPENAI_API_KEY, model: env.OPENAI_IMAGE_MODEL, quality: env.OPENAI_IMAGE_QUALITY },
          },
        }),
    },
  ],
  exports: [JobsService],
})
export class JobsModule {}
