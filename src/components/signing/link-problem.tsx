import { CircleAlert } from "lucide-react";
import { Logo } from "@/components/logo";

export function LinkProblem({ title, message }: { title: string; message: string }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-10">
      <Logo className="mb-6 text-lg" />
      <div className="w-full max-w-md rounded-xl border bg-white p-6 text-center shadow-sm">
        <CircleAlert className="mx-auto size-8 text-zinc-400" />
        <h1 className="mt-3 text-lg font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-zinc-600">{message}</p>
      </div>
    </div>
  );
}
