import { Resend } from "resend";

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
}

export interface EmailDriver {
  send(email: OutgoingEmail): Promise<{ id: string | null }>;
}

/** Captured messages when EMAIL_DRIVER=memory. Used by the tests. */
export const memoryMailbox: OutgoingEmail[] = [];

/** Test hook: makes the next `count` sends fail, to exercise retries. */
export const memoryFailures = { remaining: 0 };

const memoryDriver: EmailDriver = {
  async send(email) {
    if (memoryFailures.remaining > 0) {
      memoryFailures.remaining -= 1;
      throw new Error("Simulated provider failure");
    }
    memoryMailbox.push(email);
    return { id: `memory-${memoryMailbox.length}` };
  },
};

/** Writes to the server log. Handy in development, never selected on Vercel. */
const logDriver: EmailDriver = {
  async send(email) {
    console.info(`\n[email] to=${email.to} subject="${email.subject}"\n${email.text}\n`);
    return { id: null };
  },
};

const resendDriver: EmailDriver = {
  async send(email) {
    const client = new Resend(process.env.RESEND_API_KEY);
    const from = process.env.EMAIL_FROM;
    if (!from) throw new Error("EMAIL_FROM is not set");
    const { data, error } = await client.emails.send(
      { from, to: email.to, subject: email.subject, html: email.html, text: email.text },
      { idempotencyKey: email.idempotencyKey },
    );
    if (error) throw new Error(`Resend: ${error.message}`);
    return { id: data?.id ?? null };
  },
};

export function getEmailDriver(): EmailDriver {
  const name =
    process.env.EMAIL_DRIVER ?? (process.env.RESEND_API_KEY ? "resend" : "log");
  if (name === "memory") return memoryDriver;
  if (name === "resend") return resendDriver;
  if (process.env.VERCEL_ENV === "production") {
    throw new Error("RESEND_API_KEY is required in production");
  }
  return logDriver;
}

export function appUrl(): string {
  const configured = process.env.APP_URL;
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL && process.env.VERCEL_ENV === "production") {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface LayoutInput {
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footnote?: string;
}

/** All dynamic text goes through escapeHtml, and URLs come from the server's APP_URL. */
export function renderEmail({ heading, paragraphs, action, footnote }: LayoutInput) {
  const body = paragraphs
    .map((p) => `<p style="margin:0 0 14px;line-height:1.55;color:#3f3f46">${escapeHtml(p)}</p>`)
    .join("");
  const button = action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(action.url)}" style="background:#18181b;color:#fff;padding:11px 20px;border-radius:7px;text-decoration:none;font-weight:600;display:inline-block">${escapeHtml(action.label)}</a></p>`
    : "";
  const foot = footnote
    ? `<p style="margin:22px 0 0;font-size:12px;line-height:1.5;color:#71717a">${escapeHtml(footnote)}</p>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;background:#f4f4f5;padding:24px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif"><div style="max-width:520px;margin:0 auto;background:#fff;border-radius:10px;padding:28px"><h1 style="margin:0 0 16px;font-size:19px;color:#18181b">${escapeHtml(heading)}</h1>${body}${button}${foot}</div></body></html>`;
  const text = [
    heading,
    "",
    ...paragraphs,
    ...(action ? ["", `${action.label}: ${action.url}`] : []),
    ...(footnote ? ["", footnote] : []),
  ].join("\n");
  return { html, text };
}
