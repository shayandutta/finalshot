import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { StorageService } from "./storage.service";

/** Global so every module can inject these without importing this module. */
@Global()
@Module({ providers: [PrismaService, StorageService], exports: [PrismaService, StorageService] })
export class PrismaModule {}
