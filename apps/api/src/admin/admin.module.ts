import { Module } from "@nestjs/common";
import { AdminGuard } from "./admin.guard";
import { AdminGoldenController } from "./golden.controller";
import { AdminAuthController } from "./auth.controller";
import { AdminAuthService } from "./auth.service";
import { AdminPagesController, AdminShowcaseController, PublicPagesController } from "./cms.controller";
import { CmsService } from "./cms.service";
import { AdminMediaController } from "./media.controller";
import { MediaService } from "./media.service";
import { AdminAuditController, AdminUsersController } from "./users.controller";

@Module({
  controllers: [AdminGoldenController, AdminAuthController, AdminUsersController, AdminAuditController, AdminMediaController, AdminPagesController, AdminShowcaseController, PublicPagesController],
  providers: [AdminAuthService, MediaService, CmsService, AdminGuard],
})
export class AdminModule {}
