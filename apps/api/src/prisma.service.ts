import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { createPrisma, type PrismaClient } from "@frameloop/db";

/** Wraps one PrismaClient so Nest can inject it and close it on shutdown. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db: PrismaClient = createPrisma();

  async onModuleDestroy() {
    await this.db.$disconnect();
  }
}
