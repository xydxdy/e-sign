"use client";

import { upload } from "@vercel/blob/client";
import { FileUp, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

const MAX_BYTES = 50 * 1024 * 1024;
// Vercel Functions cap request bodies at 4.5 MB, so anything larger goes straight to Blob.
const DIRECT_BLOB_THRESHOLD = 4 * 1024 * 1024;

export function UploadForm({
  isTemplate,
  blobUploads,
}: {
  isTemplate: boolean;
  blobUploads: { userId: string } | null;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function choose(next: File | null | undefined) {
    if (!next) return;
    setError(null);
    if (next.type !== "application/pdf" && !next.name.toLowerCase().endsWith(".pdf")) {
      setError("Choose a PDF file.");
      return;
    }
    if (next.size > MAX_BYTES) {
      setError("PDFs can be at most 50 MB.");
      return;
    }
    setFile(next);
    if (!title) setTitle(next.name.replace(/\.pdf$/i, ""));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      let id: string;
      if (blobUploads && file.size > DIRECT_BLOB_THRESHOLD) {
        const blob = await upload(`uploads/${blobUploads.userId}/${crypto.randomUUID()}.pdf`, file, {
          access: "private",
          handleUploadUrl: "/api/uploads/blob",
          contentType: "application/pdf",
        });
        ({ id } = await api<{ id: string }>("/api/documents/from-blob", {
          json: { pathname: blob.pathname, fileName: file.name, title, isTemplate, defaultParty: true },
        }));
      } else {
        const form = new FormData();
        form.set("file", file);
        form.set("title", title);
        form.set("isTemplate", String(isTemplate));
        form.set("defaultParty", "true");
        ({ id } = await api<{ id: string }>("/api/documents", { form }));
      }
      router.push(isTemplate ? `/templates/${id}/edit` : `/documents/${id}/edit`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-xl space-y-5">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          choose(e.dataTransfer.files[0]);
        }}
        className={cn(
          "flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed bg-white px-6 py-14 text-center transition-colors",
          dragging ? "border-zinc-900 bg-zinc-50" : "border-zinc-300 hover:border-zinc-400",
        )}
      >
        <FileUp className="size-7 text-zinc-500" />
        {file ? (
          <>
            <span className="font-medium break-all">{file.name}</span>
            <span className="text-sm text-zinc-500">{(file.size / 1024 / 1024).toFixed(2)} MB. Click to replace.</span>
          </>
        ) : (
          <>
            <span className="font-medium">Drop a PDF here, or click to choose one</span>
            <span className="text-sm text-zinc-500">Up to 50 MB</span>
          </>
        )}
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        aria-label="PDF file"
        onChange={(e) => choose(e.target.files?.[0])}
      />
      <div className="space-y-1.5">
        <Label htmlFor="title">Title</Label>
        <Input id="title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Employment Agreement" />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={!file || busy}>
        {busy && <Loader2 className="animate-spin" />}
        {busy ? "Uploading…" : "Upload and place fields"}
      </Button>
    </form>
  );
}
