import type { Metadata } from "next";
import { EditorPage } from "../../../load-editor";

export const metadata: Metadata = { title: "Edit fields" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EditorPage id={id} template={false} />;
}
