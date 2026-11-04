"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";

export function UseTemplateButton({ templateId }: { templateId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const { id } = await api<{ id: string }>(`/api/documents/${templateId}/duplicate`, {
            json: { asTemplate: false },
          });
          router.push(`/documents/${id}/recipients`);
        } catch (e) {
          toast.error(errorMessage(e));
          setBusy(false);
        }
      }}
    >
      Use template
    </Button>
  );
}

export function TemplateRowActions({ templateId, title }: { templateId: string; title: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex shrink-0 flex-wrap gap-1.5">
      <UseTemplateButton templateId={templateId} />
      <Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/templates/${templateId}/edit`} />}>
        Edit
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={async () => {
          try {
            await api(`/api/documents/${templateId}/duplicate`, { json: { asTemplate: true } });
            toast.success("Template duplicated");
            router.refresh();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      >
        Duplicate
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
        Delete
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete this template?"
        description={`"${title}" will be removed. Documents already created from it aren't affected.`}
        confirmLabel="Delete template"
        destructive
        onConfirm={async () => {
          try {
            await api(`/api/documents/${templateId}`, { method: "DELETE" });
            router.refresh();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      />
    </div>
  );
}
