import { eq } from "drizzle-orm";
import NextAuth, { type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { hashPassword, verifyPassword } from "./crypto";
import { unauthorized } from "./errors";
import { consumeRateLimit } from "./rate-limit";

declare module "next-auth" {
  interface Session {
    user: { id: string } & DefaultSession["user"];
  }
}

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});

// Checked when the account doesn't exist, so response time doesn't reveal which emails do.
let decoyHash: Promise<string> | null = null;

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt", maxAge: 30 * 24 * 3600 },
  trustHost: true,
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(raw) {
        const parsed = credentialsSchema.safeParse(raw);
        if (!parsed.success) return null;
        const { email, password } = parsed.data;
        if (!(await consumeRateLimit(`login:${email}`, 10, 900))) return null;
        const [user] = await getDb().select().from(users).where(eq(users.email, email));
        if (!user) {
          decoyHash ??= hashPassword("decoy-password");
          await verifyPassword(password, await decoyHash);
          return null;
        }
        if (!(await verifyPassword(password, user.passwordHash))) return null;
        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user?.id) token.sub = user.id;
      return token;
    },
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
});

/** For route handlers: responds 401 when there is no session. */
export async function requireUserId(): Promise<string> {
  const session = await auth();
  if (!session?.user?.id) throw unauthorized();
  return session.user.id;
}

/** For pages: redirects to the login screen when there is no session. */
export async function requirePageUser() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  return session.user;
}
