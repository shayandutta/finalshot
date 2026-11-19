import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import { ApproveBody, QuickstartBody } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { QuickstartService } from "./quickstart.service";

@Controller("projects/:id/quickstart")
export class QuickstartController {
  constructor(private readonly quickstart: QuickstartService) {}

  /** { script, fictional: true } -> { shotList, repairs }. Not saved. */
  @Post()
  @HttpCode(200)
  breakDown(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    const { script } = validate(QuickstartBody, body);
    return this.quickstart.breakDown(userId, id, script);
  }

  /** { shotList } -> builds the canvas graph. */
  @Post("approve")
  approve(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    return this.quickstart.approve(userId, id, validate(ApproveBody, body).shotList);
  }
}
