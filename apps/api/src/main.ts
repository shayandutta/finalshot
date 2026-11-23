import "reflect-metadata";
import { env } from "./env";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { logger } from "./logger";

// started by nest --watch (dev) or node dist/main (prod)
async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: false, rawBody: true }); // rawBody: webhook signatures
  // credentials: the admin area uses an httpOnly session cookie
  app.enableCors({ origin: env.PUBLIC_SITE_URL, credentials: true });
  app.enableShutdownHooks();
  await app.listen(env.API_PORT);
  logger.info({ port: env.API_PORT }, "api listening");
}

bootstrap().catch((err) => {
  logger.error({ err }, "api failed to start");
  process.exit(1);
});
// reload marker: the API restarts when this file changes (picks up rebuilt workspace packages) 3
