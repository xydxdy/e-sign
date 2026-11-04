import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { requirePageUser } from "@/server/auth";
import { SettingsForms } from "./settings-forms";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const session = await requirePageUser();
  const [user] = await getDb()
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, session.id));
  return (
    <div className="max-w-xl space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <SettingsForms name={user.name} email={user.email} />
      <section className="rounded-xl border bg-white p-5 text-sm">
        <h2 className="font-medium">Signer identity</h2>
        <p className="mt-2 text-zinc-600">
          A drawn or typed signature doesn&apos;t prove who signed. By default, access to the invitation link is the
          only check (assurance level L1). To also require a one-time code sent to the recipient&apos;s email (L2),
          turn on email verification for that party on the document&apos;s Recipients page.
        </p>
      </section>
    </div>
  );
}
