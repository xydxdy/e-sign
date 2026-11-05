"use client";

import { Pencil, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Party } from "@/db/schema";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

export function PartyPanel({
  documentId,
  parties,
  activePartyId,
  onActivate,
  onPartiesChange,
  fieldCount,
}: {
  documentId: string;
  isTemplate: boolean;
  parties: Party[];
  activePartyId: string | null;
  onActivate: (id: string) => void;
  onPartiesChange: (parties: Party[]) => void;
  fieldCount: (partyId: string) => number;
}) {
  const [role, setRole] = useState("");
  const [removing, setRemoving] = useState<Party | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const renameCancelled = useRef(false);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const name = role.trim() || `Party ${parties.length + 1}`;
    try {
      const { party } = await api<{ party: Party }>(`/api/documents/${documentId}/parties`, {
        json: { role: name },
      });
      onPartiesChange([...parties, party]);
      onActivate(party.id);
      setRole("");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function startRename(party: Party) {
    renameCancelled.current = false;
    setDraft(party.role);
    setRenamingId(party.id);
  }

  async function finishRename(party: Party) {
    setRenamingId(null);
    const next = draft.trim();
    if (renameCancelled.current || !next || next === party.role) return;
    try {
      const { party: updated } = await api<{ party: Party }>(
        `/api/documents/${documentId}/parties/${party.id}`,
        { method: "PATCH", json: { role: next } },
      );
      onPartiesChange(parties.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <section className="space-y-2 border-b p-4">
      <h2 className="text-sm font-semibold">Signing parties</h2>
      {parties.length === 0 && (
        <p className="text-sm text-zinc-500">Add a party before placing fields. For example: Employer, Employee, Witness.</p>
      )}
      <ul className="space-y-1">
        {parties.map((party) => (
          <li key={party.id} className="group flex items-center">
            {renamingId === party.id ? (
              <Input
                autoFocus
                aria-label="Party name"
                value={draft}
                maxLength={100}
                onChange={(e) => setDraft(e.target.value)}
                onFocus={(e) => e.target.select()}
                onBlur={() => void finishRename(party)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") {
                    renameCancelled.current = true;
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <>
                <button
                  type="button"
                  aria-pressed={party.id === activePartyId}
                  onClick={() => onActivate(party.id)}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm",
                    party.id === activePartyId ? "border-zinc-400 bg-zinc-50" : "border-transparent hover:bg-zinc-50",
                  )}
                >
                  <span className="size-3 shrink-0 rounded-full" style={{ background: party.color }} aria-hidden />
                  <span className="truncate">{party.role}</span>
                  <span className="ml-auto text-xs text-zinc-500 tabular-nums">{fieldCount(party.id)}</span>
                </button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="ml-1"
                  aria-label={`Rename ${party.role}`}
                  onClick={() => startRename(party)}
                >
                  <Pencil />
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              className="ml-1"
              aria-label={`Remove ${party.role}`}
              onClick={() => setRemoving(party)}
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex gap-1.5">
        <Input
          value={role}
          onChange={(e) => setRole(e.target.value)}
          placeholder={`Party ${parties.length + 1}`}
          aria-label="New party role"
          maxLength={100}
        />
        <Button type="submit" variant="outline">
          <Plus /> Add
        </Button>
      </form>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.role ?? "party"}?`}
        description={
          removing && fieldCount(removing.id) > 0
            ? `Their ${fieldCount(removing.id)} fields are also removed.`
            : "This party has no fields yet."
        }
        confirmLabel="Remove party"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api(`/api/documents/${documentId}/parties/${removing.id}`, { method: "DELETE" });
            onPartiesChange(parties.filter((p) => p.id !== removing.id));
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      />
    </section>
  );
}
