"use client";

import { ArrowDown, ArrowUp, Check, Copy, Loader2, Mail, Pencil, Plus, RefreshCw, Send, Trash2, Unlink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PartyStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Document, Party } from "@/db/schema";
import { api, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/status";

export interface PartyRow extends Party {
  fieldCount: number;
  link: { expiresAt: string; openedAt: string | null; copyable: boolean } | null;
  lastEmail: { status: string; sentAt: string | null } | null;
}

interface Issued {
  role: string;
  name: string;
  url: string;
}

const EMAIL_LABEL: Record<string, string> = {
  pending: "Email queued",
  sending: "Sending email",
  sent: "Email sent",
  failed: "Email failed",
  skipped: "Email skipped",
};

export function RecipientsManager({
  document: doc,
  parties,
  emailConfigured,
}: {
  document: Pick<Document, "id" | "title" | "status" | "signingMode" | "message" | "allowDrafts" | "signerCanDownload" | "deliveryMode" | "expiresAt">;
  parties: PartyRow[];
  emailConfigured: boolean;
}) {
  const router = useRouter();
  const isDraft = doc.status === "draft";
  const active = doc.status === "pending" || doc.status === "partially_signed";
  const [message, setMessage] = useState(doc.message ?? "");
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [mode, setMode] = useState<"email" | "links">(emailConfigured ? "email" : "links");
  const [sending, setSending] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  const [issued, setIssued] = useState<Issued[] | null>(null);
  const [editing, setEditing] = useState<PartyRow | "new" | null>(null);
  const [removing, setRemoving] = useState<PartyRow | null>(null);
  const [revoking, setRevoking] = useState<PartyRow | null>(null);
  const [regenerating, setRegenerating] = useState<PartyRow | null>(null);
  const [copiedPartyId, setCopiedPartyId] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, success?: string) {
    try {
      await action();
      if (success) toast.success(success);
      router.refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const patchDocument = (json: object) =>
    run(() => api(`/api/documents/${doc.id}`, { method: "PATCH", json }));

  function move(index: number, delta: number) {
    const order = parties.map((p) => p.id);
    const [id] = order.splice(index, 1);
    order.splice(index + delta, 0, id);
    run(() => api(`/api/documents/${doc.id}/parties/reorder`, { method: "PUT", json: { order } }));
  }

  async function send() {
    setSending(true);
    try {
      const { links } = await api<{ links: Issued[] }>(`/api/documents/${doc.id}/send`, {
        json: { mode, message: message.trim() || null, expiresInDays },
      });
      if (mode === "links") setIssued(links);
      else toast.success("Invitations are on their way");
      router.refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  async function copyLink(party: PartyRow) {
    let url: string;
    try {
      ({ url } = await api<{ url: string }>(
        `/api/documents/${doc.id}/parties/${party.id}/invitation`,
        { json: { action: "copy" } },
      ));
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPartyId(party.id);
      setTimeout(() => setCopiedPartyId((current) => (current === party.id ? null : current)), 1500);
      toast.success(`Link for ${party.role} copied`);
    } catch {
      // Some browsers block clipboard writes after a network request, so show the link instead.
      setIssued([{ role: party.role, name: party.name, url }]);
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-zinc-600">Signing parties</h2>
          {isDraft && (
            <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
              <Plus /> Add party
            </Button>
          )}
        </div>
        {parties.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-white px-4 py-10 text-center text-sm text-zinc-600">
            Add at least one party, then assign fields to them in the editor.
          </p>
        ) : (
          <ol className="divide-y rounded-xl border bg-white">
            {parties.map((party, index) => (
              <li key={party.id} data-party={party.role} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  {doc.signingMode === "sequential" && (
                    <span className="flex size-5 items-center justify-center rounded-full bg-zinc-100 text-xs tabular-nums">
                      {index + 1}
                    </span>
                  )}
                  <span className="size-3 rounded-full" style={{ background: party.color }} aria-hidden />
                  <span className="font-medium">{party.role}</span>
                  <span className="min-w-0 break-all text-zinc-600">
                    {[party.name, party.email].filter(Boolean).join(" · ") || "No details yet"}
                  </span>
                  <span className="text-xs text-zinc-500">
                    {party.fieldCount} fields
                    {!party.required && " · optional"}
                    {party.verification === "email_otp" && " · email code required"}
                  </span>
                  <span className="ml-auto flex items-center gap-1">
                    {!isDraft && <PartyStatusBadge status={party.status} />}
                    {isDraft && doc.signingMode === "sequential" && (
                      <>
                        <Button variant="ghost" size="icon-xs" aria-label={`Move ${party.role} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                          <ArrowUp />
                        </Button>
                        <Button variant="ghost" size="icon-xs" aria-label={`Move ${party.role} down`} disabled={index === parties.length - 1} onClick={() => move(index, 1)}>
                          <ArrowDown />
                        </Button>
                      </>
                    )}
                    {(isDraft || (active && party.status !== "signed" && party.status !== "declined")) && (
                      <Button variant="ghost" size="icon-xs" aria-label={`Edit ${party.role}`} onClick={() => setEditing(party)}>
                        <Pencil />
                      </Button>
                    )}
                    {isDraft && (
                      <Button variant="ghost" size="icon-xs" aria-label={`Remove ${party.role}`} onClick={() => setRemoving(party)}>
                        <Trash2 />
                      </Button>
                    )}
                  </span>
                </div>
                {active && party.status !== "signed" && party.status !== "declined" && (
                  <div className="flex flex-wrap items-center gap-1.5 pl-6">
                    <span className="mr-1 text-xs text-zinc-500">
                      {party.link
                        ? `Link active until ${formatDateTime(party.link.expiresAt)}`
                        : "No active link"}
                      {party.lastEmail && ` · ${EMAIL_LABEL[party.lastEmail.status] ?? party.lastEmail.status}`}
                    </span>
                    {party.link?.copyable && (
                      <Button variant="outline" size="xs" onClick={() => void copyLink(party)}>
                        {copiedPartyId === party.id ? <Check /> : <Copy />} Copy link
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => setRegenerating(party)}
                    >
                      <RefreshCw /> New link
                    </Button>
                    {party.email && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          run(
                            () =>
                              api(`/api/documents/${doc.id}/parties/${party.id}/invitation`, {
                                json: { action: "resend" },
                              }),
                            "Invitation queued",
                          )
                        }
                      >
                        <Mail /> Resend email
                      </Button>
                    )}
                    {party.link && (
                      <Button variant="outline" size="xs" onClick={() => setRevoking(party)}>
                        <Unlink /> Revoke
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>

      {isDraft ? (
        <>
          <section className="space-y-4 rounded-xl border bg-white p-4">
            <h2 className="text-sm font-medium">Workflow</h2>
            <div className="space-y-1.5">
              <Label htmlFor="signing-mode">Signing order</Label>
              <NativeSelect
                id="signing-mode"
                value={doc.signingMode}
                onChange={(e) => patchDocument({ signingMode: e.target.value })}
                className="sm:max-w-xs"
              >
                <option value="parallel">Parallel: everyone signs in any order</option>
                <option value="sequential">Sequential: parties sign one after another</option>
              </NativeSelect>
            </div>
            <label className="flex items-center justify-between gap-4 text-sm">
              <span>Signers can save a draft and return later</span>
              <Switch checked={doc.allowDrafts} onCheckedChange={(allowDrafts) => patchDocument({ allowDrafts })} />
            </label>
            <label className="flex items-center justify-between gap-4 text-sm">
              <span>Signers can download the completed document</span>
              <Switch checked={doc.signerCanDownload} onCheckedChange={(signerCanDownload) => patchDocument({ signerCanDownload })} />
            </label>
          </section>

          <section className="space-y-4 rounded-xl border bg-white p-4">
            <h2 className="text-sm font-medium">Send</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="delivery">How recipients get their link</Label>
                <NativeSelect id="delivery" value={mode} onChange={(e) => setMode(e.target.value as "email" | "links")}>
                  <option value="email">Email an invitation to each party</option>
                  <option value="links">I&apos;ll share each link myself</option>
                </NativeSelect>
                {!emailConfigured && mode === "email" && (
                  <p className="text-xs text-amber-700">Email isn&apos;t configured on this server, so messages only go to its log.</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="expires">Links expire after (days)</Label>
                <Input id="expires" type="number" min={1} max={365} value={expiresInDays} onChange={(e) => setExpiresInDays(Number(e.target.value))} />
              </div>
            </div>
            {mode === "email" && (
              <div className="space-y-1.5">
                <Label htmlFor="message">Message (optional)</Label>
                <Textarea id="message" value={message} maxLength={2000} rows={3} onChange={(e) => setMessage(e.target.value)} />
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="lg" onClick={() => setConfirmSend(true)} disabled={sending || parties.length === 0}>
                {sending ? <Loader2 className="animate-spin" /> : <Send />} Send for signing
              </Button>
              <Button size="lg" variant="outline" nativeButton={false} render={<Link href={`/documents/${doc.id}/edit`} />}>
                <Pencil /> Edit fields
              </Button>
            </div>
          </section>
        </>
      ) : (
        <p className="text-sm text-zinc-600">
          Sent with {doc.signingMode} signing. <Link className="underline underline-offset-2" href={`/documents/${doc.id}`}>View document details</Link>
        </p>
      )}

      <ConfirmDialog
        open={confirmSend}
        onOpenChange={setConfirmSend}
        title="Send for signing?"
        description="Once it's sent, the fields and parties are locked. You can void the document and duplicate it if something needs to change."
        confirmLabel="Send"
        onConfirm={send}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.role ?? "party"}?`}
        description="Their fields on the document are removed too."
        confirmLabel="Remove party"
        destructive
        onConfirm={() =>
          removing &&
          run(() => api(`/api/documents/${doc.id}/parties/${removing.id}`, { method: "DELETE" }))
        }
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title="Revoke this link?"
        description={`${revoking?.name || revoking?.role || "This party"} won't be able to sign until you issue a new link.`}
        confirmLabel="Revoke link"
        destructive
        onConfirm={() =>
          revoking &&
          run(
            () =>
              api(`/api/documents/${doc.id}/parties/${revoking.id}/invitation`, {
                json: { action: "revoke" },
              }),
            "Link revoked",
          )
        }
      />
      <ConfirmDialog
        open={regenerating !== null}
        onOpenChange={(open) => !open && setRegenerating(null)}
        title="Create a new link?"
        description="The party's current link stops working, so you'll need to share the new one."
        confirmLabel="Create new link"
        onConfirm={async () => {
          if (!regenerating) return;
          const party = regenerating;
          try {
            const { url } = await api<{ url: string }>(
              `/api/documents/${doc.id}/parties/${party.id}/invitation`,
              { json: { action: "regenerate" } },
            );
            setIssued([{ role: party.role, name: party.name, url }]);
            router.refresh();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      />

      {editing && (
        <PartyDialog
          documentId={doc.id}
          party={editing === "new" ? null : editing}
          locked={!isDraft}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      )}

      <Dialog open={issued !== null} onOpenChange={(open) => !open && setIssued(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Signing links</DialogTitle>
            <DialogDescription>
              Each link is unique to one party. You can copy them again later from the Recipients page.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-3">
            {issued?.map((link) => <LinkRow key={link.url} link={link} />)}
          </ul>
          <DialogFooter>
            <Button onClick={() => setIssued(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function LinkRow({ link }: { link: Issued }) {
  const [copied, setCopied] = useState(false);
  return (
    <li data-signing-link={link.role} className="space-y-1">
      <p className="text-sm font-medium">
        {link.role} <span className="font-normal text-zinc-500">{link.name}</span>
      </p>
      <div className="flex gap-1.5">
        <Input readOnly value={link.url} aria-label={`Signing link for ${link.role}`} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button
          variant="outline"
          aria-label={`Copy link for ${link.role}`}
          onClick={async () => {
            await navigator.clipboard.writeText(link.url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </li>
  );
}

function PartyDialog({
  documentId,
  party,
  locked,
  onClose,
  onSaved,
}: {
  documentId: string;
  party: PartyRow | null;
  locked: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [role, setRole] = useState(party?.role ?? "");
  const [name, setName] = useState(party?.name ?? "");
  const [email, setEmail] = useState(party?.email ?? "");
  const [required, setRequired] = useState(party?.required ?? true);
  const [verify, setVerify] = useState(party?.verification === "email_otp");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const json = locked
      ? { name, email: email || null }
      : {
          role,
          name,
          email: email || null,
          required,
          verification: verify ? "email_otp" : "none",
        };
    try {
      await api(
        party ? `/api/documents/${documentId}/parties/${party.id}` : `/api/documents/${documentId}/parties`,
        { method: party ? "PATCH" : "POST", json },
      );
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{party ? `Edit ${party.role}` : "Add a party"}</DialogTitle>
          </DialogHeader>
          {!locked && (
            <div className="space-y-1.5">
              <Label htmlFor="party-role">Role</Label>
              <Input id="party-role" required value={role} maxLength={100} placeholder="Employer" onChange={(e) => setRole(e.target.value)} />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="party-name">Full name</Label>
            <Input id="party-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="party-email">Email</Label>
            <Input id="party-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {!locked && (
            <>
              <label className="flex items-center justify-between gap-4 text-sm">
                <span>Must sign for the document to complete</span>
                <Switch checked={required} onCheckedChange={setRequired} />
              </label>
              <label className="flex items-center justify-between gap-4 text-sm">
                <span>Require a code sent to their email before they can open it</span>
                <Switch checked={verify} onCheckedChange={setVerify} />
              </label>
            </>
          )}
          {locked && <p className="text-xs text-zinc-500">A corrected email address isn&apos;t emailed automatically. Use Resend email after saving.</p>}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <DialogFooter>
            <Button type="submit">Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
