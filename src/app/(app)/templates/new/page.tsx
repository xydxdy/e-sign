import type { Metadata } from "next";
import { UploadForm } from "@/components/documents/upload-form";
import { requirePageUser } from "@/server/auth";
import { storageDriverName } from "@/server/storage";

export const metadata: Metadata = { title: "New template" };

export default async function NewTemplatePage() {
  const user = await requirePageUser();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">New template</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Place fields once and reuse them. You&apos;ll add the signers&apos; details each time you use it.
        </p>
      </div>
      <UploadForm isTemplate blobUploads={storageDriverName() === "blob" ? { userId: user.id } : null} />
    </div>
  );
}
