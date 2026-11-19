import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { AuthedRequest } from "./auth.guard";

/** Injects the authenticated user's id into a controller method. */
export const UserId = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  return ctx.switchToHttp().getRequest<AuthedRequest>().userId;
});
