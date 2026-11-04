import { notFound, redirect } from "next/navigation";
import { FieldEditor } from "@/components/editor/field-editor";
import { requirePageUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { getDocumentDetail } from "@/server/services/documents";

/** Shared by the document and template editors. */
export async function EditorPage({ id, template }: { id: string; template: boolean }) {
  const user = await requirePageUser();
  const detail = await getDocumentDetail(user.id, id).catch((error) => {
    if (error instanceof AppError && error.status === 404) notFound();
    throw error;
  });
  const { document, version, parties, fields } = detail;
  if (document.isTemplate !== template) notFound();
  if (document.status !== "draft") redirect(`/documents/${id}`);
  return (
    <FieldEditor
      document={{ id: document.id, title: document.title, isTemplate: document.isTemplate }}
      pages={version.pages}
      initialParties={parties}
      initialFields={fields.map((field) => ({
        id: field.id,
        partyId: field.partyId,
        pageNumber: field.pageNumber,
        fieldType: field.fieldType,
        label: field.label,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        required: field.required,
        configuration: field.configuration,
      }))}
    />
  );
}
