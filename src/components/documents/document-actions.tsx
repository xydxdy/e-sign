"use client";

import { Copy, Download, FileStack, Pencil, RotateCw, Trash2, Users, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { DocumentStatus } from "@/db/schema";
import { api, errorMessage } from "@/lib/api";

export function DocumentActions({
  id,
  title,
  status,
  hasFinal,
  finalizationFailed,
  signedCount = 0,
}: {
  id: string;
  title: string;
  status: DocumentStatus;
  hasFinal: boolean;
  finalizationFailed: boolean;
  /** Parties who have already signed, whose signatures editing would discard. */
  signedCount?: number;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<"rename" | "edit" | "void" | "delete" | null>(null);
  const [name, setName] = useState(title);
  const active = status === "pending" || status === "partially_signed";

  async function run(action: () => Promise<unknown>, success?: string) {
    try {
      await action();
      if (success) toast.success(success);
      router.refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="flex flex-wrap gap-1.5">
      {hasFinal && (
        <Button nativeButton={false} render={<a href={`/api/documents/${id}/final?download`} />}>
          <Download /> Download signed PDF
        </Button>
      )}
      {status === "draft" && (
        <>
          <Button nativeButton={false} render={<Link href={`/documents/${id}/edit`} />}>
            <Pencil /> Edit fields
          </Button>
          <Button variant="outline" nativeButton={false} render={<Link href={`/documents/${id}/recipients`} />}>
            <Users /> Recipients and send
          </Button>
        </>
      )}
      {active && (
        <>
          <Button variant="outline" onClick={() => setDialog("edit")}>
            <Pencil /> Edit
          </Button>
          <Button variant="outline" nativeButton={false} render={<Link href={`/documents/${id}/recipients`} />}>
            <Users /> Manage recipients
          </Button>
        </>
      )}
      {finalizationFailed && (
        <Button
          variant="outline"
          onClick={() =>
            run(() => api(`/api/documents/${id}/retry-finalization`, { method: "POST" }), "Retrying finalization")
          }
        >
          <RotateCw /> Retry finalization
        </Button>
      )}
      <Button variant="outline" onClick={() => setDialog("rename")}>
        Rename
      </Button>
      <Button
        variant="outline"
        onClick={async () => {
          try {
            const copy = await api<{ id: string }>(`/api/documents/${id}/duplicate`, { json: {} });
            router.push(`/documents/${copy.id}`);
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      >
        <Copy /> Duplicate
      </Button>
      <Button
        variant="outline"
        onClick={async () => {
          try {
            const copy = await api<{ id: string }>(`/api/documents/${id}/duplicate`, {
              json: { asTemplate: true, title },
            });
            router.push(`/templates/${copy.id}/edit`);
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      >
        <FileStack /> Save as template
      </Button>
      {active ? (
        <Button variant="destructive" onClick={() => setDialog("void")}>
          <XCircle /> Void
        </Button>
      ) : (
        <Button variant="destructive" onClick={() => setDialog("delete")}>
          <Trash2 /> Delete
        </Button>
      )}

      <Dialog open={dialog === "rename"} onOpenChange={(open) => setDialog(open ? "rename" : null)}>
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setDialog(null);
              run(() => api(`/api/documents/${id}`, { method: "PATCH", json: { title: name } }));
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>Rename document</DialogTitle>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="rename">Title</Label>
              <Input id="rename" value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={dialog === "edit"}
        onOpenChange={(open) => setDialog(open ? "edit" : null)}
        title="Edit this document?"
        description={
          signedCount > 0
            ? `It goes back to draft until you send it again. ${signedCount === 1 ? "The signature already collected is" : `The ${signedCount} signatures already collected are`} discarded, so everyone signs again. Recipients keep their current links.`
            : "It goes back to draft until you send it again. Recipients keep their current links, which show that the document is being updated in the meantime."
        }
        confirmLabel="Edit document"
        destructive={signedCount > 0}
        onConfirm={async () => {
          try {
            await api(`/api/documents/${id}/recall`, { json: {} });
            router.push(`/documents/${id}/edit`);
            router.refresh();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      />
      <ConfirmDialog
        open={dialog === "void"}
        onOpenChange={(open) => setDialog(open ? "void" : null)}
        title="Void this document?"
        description="All signing links stop working, and signatures collected so far won't be used. This can't be undone. Recipients who were already invited will be notified."
        confirmLabel="Void document"
        destructive
        onConfirm={() =>
          run(() => api(`/api/documents/${id}/void`, { json: {} }), "Document voided")
        }
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        title="Delete this document?"
        description="Its PDF and collected signatures are permanently removed from storage. A record of its audit history is kept."
        confirmLabel="Delete document"
        destructive
        onConfirm={async () => {
          try {
            await api(`/api/documents/${id}`, { method: "DELETE" });
            router.push("/documents");
            router.refresh();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      />
    </div>
  );
}
