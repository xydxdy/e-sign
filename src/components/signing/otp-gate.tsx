"use client";

import { Loader2, MailCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api";

export function OtpGate({
  token,
  title,
  maskedEmail,
}: {
  token: string;
  title: string;
  maskedEmail: string;
}) {
  const router = useRouter();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function request() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/sign/${token}/otp/request`, { method: "POST" });
      setSent(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/sign/${token}/otp/verify`, { json: { code } });
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-10">
      <Logo className="mb-6 text-lg" />
      <div className="w-full max-w-sm space-y-4 rounded-xl border bg-white p-6 shadow-sm">
        <MailCheck className="size-7 text-zinc-500" />
        <div>
          <h1 className="text-lg font-semibold">Verify your email</h1>
          <p className="mt-1 text-sm text-zinc-600">
            To open &ldquo;{title}&rdquo;, enter the code we send to {maskedEmail}.
          </p>
        </div>
        {sent && (
          <form onSubmit={verify} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="otp">6-digit code</Label>
              <Input
                id="otp"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
              />
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={code.length !== 6 || busy}>
              {busy && <Loader2 className="animate-spin" />} Continue
            </Button>
          </form>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <Button variant={sent ? "ghost" : "default"} size="lg" className="w-full" onClick={request} disabled={busy}>
          {sent ? "Send a new code" : "Email me a code"}
        </Button>
      </div>
    </div>
  );
}
