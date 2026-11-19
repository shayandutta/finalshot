import { Module } from "@nestjs/common";
import { AdminGuard } from "./admin.guard";
import { AdminAuthController } from "./auth.controller";
import { AdminAuthService } from "./auth.service";
import { AdminMediaController } from "./media.controller";
import { MediaService } from "./media.service";
import { AdminAuditController, AdminUsersController } from "./users.controller";

@Module({
  controllers: [AdminAuthController, AdminUsersController, AdminAuditController, AdminMediaController],
  providers: [AdminAuthService, MediaService, AdminGuard],
})
export class AdminModule {}
