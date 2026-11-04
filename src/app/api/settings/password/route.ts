import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { hashPassword, verifyPassword } from "@/server/crypto";
import { AppError, badRequest } from "@/server/errors";
import { readJson, route } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";

const schema = z.object({
  currentPassword: z.string().min(1, "Enter your current password").max(200),
  newPassword: z.string().min(8, "Use at least 8 characters").max(200),
});

export const POST = route(async (request) => {
  const userId = await requireUserId();
  await enforceRateLimit(`password:${userId}`, 10, 900);
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw badRequest(parsed.error.issues[0].message);
  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
    throw new AppError(400, "wrong_password", "Your current password isn't correct.");
  }
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(parsed.data.newPassword) })
    .where(eq(users.id, userId));
  return NextResponse.json({ ok: true });
});
