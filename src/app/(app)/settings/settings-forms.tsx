"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api";

export function SettingsForms({ name, email }: { name: string; email: string }) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(name);
  return (
    <>
      <form
        className="space-y-4 rounded-xl border bg-white p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            await api("/api/settings/profile", { method: "PATCH", json: { name: displayName } });
            toast.success("Profile saved");
            router.refresh();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      >
        <h2 className="font-medium">Profile</h2>
        <div className="space-y-1.5">
          <Label htmlFor="settings-name">Full name</Label>
          <Input id="settings-name" value={displayName} required onChange={(e) => setDisplayName(e.target.value)} />
          <p className="text-xs text-zinc-500">Recipients see this as the sender of your documents.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="settings-email">Email</Label>
          <Input id="settings-email" value={email} disabled />
        </div>
        <Button type="submit">Save profile</Button>
      </form>
      <form
        className="space-y-4 rounded-xl border bg-white p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          try {
            await api("/api/settings/password", {
              json: {
                currentPassword: data.get("currentPassword"),
                newPassword: data.get("newPassword"),
              },
            });
            toast.success("Password changed");
            form.reset();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      >
        <h2 className="font-medium">Password</h2>
        <div className="space-y-1.5">
          <Label htmlFor="currentPassword">Current password</Label>
          <Input id="currentPassword" name="currentPassword" type="password" required autoComplete="current-password" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="newPassword">New password</Label>
          <Input id="newPassword" name="newPassword" type="password" required minLength={8} autoComplete="new-password" />
        </div>
        <Button type="submit">Change password</Button>
      </form>
    </>
  );
}
