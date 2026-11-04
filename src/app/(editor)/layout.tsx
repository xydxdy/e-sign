import { requirePageUser } from "@/server/auth";

export default async function EditorLayout({ children }: { children: React.ReactNode }) {
  await requirePageUser();
  return children;
}
