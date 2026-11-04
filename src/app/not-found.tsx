import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md py-24 text-center">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="mt-2 text-sm text-zinc-600">
        It may have been deleted, or you may not have access to it.
      </p>
      <Button className="mt-5" nativeButton={false} render={<Link href="/dashboard" />}>
        Go to dashboard
      </Button>
    </div>
  );
}
