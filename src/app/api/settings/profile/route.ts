import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { badRequest } from "@/server/errors";
import { readJson, route } from "@/server/http";

const schema = z.object({ name: z.string().trim().min(1, "Enter your name").max(200) });

export const PATCH = route(async (request) => {
  const userId = await requireUserId();
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw badRequest(parsed.error.issues[0].message);
  await getDb().update(users).set({ name: parsed.data.name }).where(eq(users.id, userId));
  return NextResponse.json({ ok: true });
});
