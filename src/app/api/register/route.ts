import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { hashPassword } from "@/server/crypto";
import { AppError, badRequest } from "@/server/errors";
import { readJson, requestMeta, route } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";

const schema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(200),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(8, "Use at least 8 characters").max(200),
});

export const POST = route(async (request) => {
  if (process.env.ALLOW_SIGNUPS === "false") {
    throw new AppError(403, "signups_disabled", "New accounts are disabled on this server.");
  }
  await enforceRateLimit(`register:${requestMeta(request).ipAddress ?? "unknown"}`, 10, 3600);
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw badRequest(parsed.error.issues[0].message);
  const { name, email, password } = parsed.data;
  const [created] = await getDb()
    .insert(users)
    .values({ name, email, passwordHash: await hashPassword(password) })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (!created) {
    throw new AppError(409, "email_taken", "An account with this email already exists.");
  }
  return NextResponse.json({ ok: true }, { status: 201 });
});
