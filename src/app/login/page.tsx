import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { auth } from "@/server/auth";
import { Logo } from "@/components/logo";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage() {
  const session = await auth();
  if (session?.user) redirect("/dashboard");
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-10">
      <Logo className="mb-6 text-lg" />
      <LoginForm allowSignups={process.env.ALLOW_SIGNUPS !== "false"} />
    </div>
  );
}
