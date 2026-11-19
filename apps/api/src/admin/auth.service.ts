import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit, UnauthorizedException } from "@nestjs/common";
import * as argon2 from "argon2";
import { Redis } from "ioredis";
import { env } from "../env";
import { logger } from "../logger";
import { PrismaService } from "../prisma.service";
import { audit } from "./audit";
import { checkLoginRate, clearLoginRate } from "./rateLimit";
import { newToken, SESSION_DAYS, sessionId } from "./session";

const ARGON = { type: argon2.argon2id } as const;
// verify a dummy hash when the email is unknown, so timing doesn't reveal which emails exist
let dummyHash: Promise<string> | undefined;

@Injectable()
export class AdminAuthService implements OnModuleInit, OnModuleDestroy {
  readonly redis = new Redis(env.REDIS_URL, { lazyConnect: true });

  constructor(private readonly prisma: PrismaService) {}

  /** Seed the first admin from ADMIN_EMAIL / ADMIN_PASSWORD; they must change the password on first login. */
  async onModuleInit() {
    await this.redis.connect();
    if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) return;
    if ((await this.prisma.db.adminUser.count()) > 0) return;
    const user = await this.prisma.db.adminUser.create({
      data: { email: env.ADMIN_EMAIL.toLowerCase(), passwordHash: await argon2.hash(env.ADMIN_PASSWORD, ARGON), role: "ADMIN", mustChangePassword: true },
    });
    await audit(this.prisma.db, null, "admin.seed", "AdminUser", user.id, { email: user.email });
    logger.info({ email: user.email }, "first admin created from env");
  }

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }

  async login(email: string, password: string, ip: string, userAgent: string | undefined) {
    await checkLoginRate(this.redis, ip, email);
    const user = await this.prisma.db.adminUser.findUnique({ where: { email: email.toLowerCase() } });
    const ok = user?.active ? await argon2.verify(user.passwordHash, password) : (await argon2.verify(await (dummyHash ??= argon2.hash("x", ARGON)), password), false);
    if (!user || !ok) {
      await audit(this.prisma.db, user?.id ?? null, "login.failed", "AdminUser", user?.id ?? null, { email: email.toLowerCase(), ip });
      throw new UnauthorizedException("wrong email or password");
    }
    await clearLoginRate(this.redis, email);
    const token = newToken();
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    await this.prisma.db.session.create({ data: { id: sessionId(token), userId: user.id, expiresAt, ip, userAgent: userAgent?.slice(0, 300) } });
    await audit(this.prisma.db, user.id, "login", "AdminUser", user.id, { ip });
    return { token, expiresAt, user };
  }

  logout(sessionIdValue: string) {
    return this.prisma.db.session.deleteMany({ where: { id: sessionIdValue } });
  }

  /** "Log out everywhere": every session of this user. */
  async logoutAll(userId: string) {
    const { count } = await this.prisma.db.session.deleteMany({ where: { userId } });
    await audit(this.prisma.db, userId, "logout.all", "AdminUser", userId, { sessions: count });
  }

  async changePassword(userId: string, current: string, next: string, keepSessionId: string) {
    const user = await this.prisma.db.adminUser.findUniqueOrThrow({ where: { id: userId } });
    if (!(await argon2.verify(user.passwordHash, current))) throw new BadRequestException("current password is wrong");
    if (current === next) throw new BadRequestException("choose a different password");
    await this.prisma.db.$transaction(async (tx) => {
      await tx.adminUser.update({ where: { id: userId }, data: { passwordHash: await argon2.hash(next, ARGON), mustChangePassword: false } });
      await tx.session.deleteMany({ where: { userId, id: { not: keepSessionId } } }); // other devices signed out
      await audit(tx, userId, "password.change", "AdminUser", userId);
    });
  }

  hash(password: string) {
    return argon2.hash(password, ARGON);
  }
}
