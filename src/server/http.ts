import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { AppError, badRequest } from "./errors";
import { getStorage } from "./storage";
import { otpCookieName, resolveToken, type SignerContext, type SignerRequest } from "./services/signing";
import type { RequestMeta } from "./services/audit";

export function requestMeta(request: Request | NextRequest): RequestMeta {
  const forwarded = request.headers.get("x-forwarded-for");
  return {
    ipAddress: forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || null,
    userAgent: request.headers.get("user-agent")?.slice(0, 500) ?? null,
  };
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof AppError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message, ...error.details } },
      { status: error.status },
    );
  }
  console.error(error);
  return NextResponse.json(
    { error: { code: "internal_error", message: "Something went wrong. Please try again." } },
    { status: 500 },
  );
}

type Params = Record<string, string | string[] | undefined>;
type Handler<P extends Params> = (
  request: NextRequest,
  context: { params: P },
) => Promise<Response>;

/** Wraps a route handler with awaited params and consistent error responses. */
export function route<P extends Params = Params>(handler: Handler<P>) {
  return async (request: NextRequest, context: { params: Promise<P> }) => {
    try {
      return await handler(request, { params: await context.params });
    } catch (error) {
      return errorResponse(error);
    }
  };
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw badRequest("Expected a JSON body");
  }
}

export async function signerRequest(request: NextRequest): Promise<SignerRequest> {
  const store = await cookies();
  return {
    meta: requestMeta(request),
    sessionFor: (partyId) => store.get(otpCookieName(partyId))?.value,
  };
}

export async function resolveSigner(
  request: NextRequest,
  token: string,
): Promise<{ signer: SignerRequest; context: SignerContext }> {
  const signer = await signerRequest(request);
  return { signer, context: await resolveToken(token, signer) };
}

function contentDisposition(type: "inline" | "attachment", fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** Streams a private object. Only reached after the caller has been authorized. */
export async function streamObject(
  key: string,
  options: {
    contentType: string;
    fileName: string;
    disposition: "inline" | "attachment";
  },
): Promise<Response> {
  const object = await getStorage().get(key);
  if (!object) throw new AppError(404, "not_found", "File not found");
  const headers = new Headers({
    "Content-Type": options.contentType,
    "Content-Disposition": contentDisposition(options.disposition, options.fileName),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    // If an uploaded file is ever opened directly, it can't run script against this origin.
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  if (object.size !== null) headers.set("Content-Length", String(object.size));
  return new Response(object.stream, { headers });
}

export function pdfFileName(title: string, suffix = ""): string {
  const base = title.replace(/[\\/:*?"<>|]/g, "_").trim() || "document";
  return `${base}${suffix}.pdf`;
}
