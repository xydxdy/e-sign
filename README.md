# Countersign

A multi-party e-signature application. Upload a PDF, place fields, assign each field to a signing party, and send every party a unique link. Each party fills in only their own fields, and the result is one finalized PDF containing everyone's signatures and a completion certificate.

Built with Next.js (App Router), TypeScript, PostgreSQL with Drizzle, PDF.js, pdf-lib, Auth.js, and Tailwind CSS with shadcn/ui.

## Quick start

Requires Node.js 22 or later and PostgreSQL.

```bash
npm install
docker compose up -d            # or point DATABASE_URL at your own Postgres
cp .env.example .env.local      # then set AUTH_SECRET: openssl rand -base64 32
npm run db:migrate
npm run dev
```

Open http://localhost:3000 and create an account. Without an email provider, messages print to the server log, including one-time codes. On the Recipients page, choose **I'll share each link myself** to get signing links directly.

## How signing works

1. **Prepare.** Upload a PDF, add parties (each gets a color), and drag fields onto the pages. Positions are stored as fractions of the displayed page, so they don't depend on zoom or screen size.
2. **Send.** Choose parallel or sequential order. Sending locks the fields and parties.
3. **Sign.** Each party opens their link, with no account needed. They see their own fields, plus values other parties have already submitted. They explicitly consent, then finish.
4. **Finalize.** Once every required party has signed, a background job draws all values onto the original pages, appends the certificate, stores one final PDF, and marks the document Completed.

To change a sent document, void it and duplicate it as a new draft. Submitted values can't be edited.

### Document statuses

| Status | Meaning |
|---|---|
| Draft | Being prepared. Fields and parties can change. |
| Pending | Sent. Nobody has signed yet. |
| Partially Signed | At least one party has signed. Also shown while the final PDF is generated. |
| Completed | All required parties signed, and the final PDF is stored. |
| Declined | A required party declined. |
| Expired | The deadline passed before all required parties signed. |
| Voided | Cancelled by the owner. All links are revoked. |

## Assurance levels

A drawn or typed signature doesn't prove who signed. The certificate records one of these levels for each party:

| Level | What it shows | How to enable |
|---|---|---|
| **L1** | The signer had access to the invitation link. If you share links manually, this only shows what your own channel shows. | Default |
| **L2** | The signer also entered a one-time code sent to the invited email address, showing access to that mailbox. | Turn on "Require a code" for the party |

The SHA-256 hashes are an integrity record that detects later changes to a file. **This application doesn't apply certificate-based (PKI) digital signatures**, and neither a hash nor a signature image is one. Whether these signatures meet your legal requirements depends on your jurisdiction and use case; get legal advice for regulated documents.

## Architecture

```text
src/
  app/              Pages and API route handlers (thin: auth, parsing, responses)
  components/       Editor, signing room, PDF viewer, document screens
  db/schema.ts      Database schema
  lib/              Code shared by browser and server: coordinates, field rules
  server/
    services/       Business logic: documents, invitations, signing, finalize, worker
    pdf/            Drawing fields, the certificate, fonts
    storage/        Private object storage: Vercel Blob or local disk
    email/          Resend, log, or in-memory drivers
drizzle/            SQL migrations
tests/              unit, integration (real Postgres), e2e (Playwright)
```

### How parties are kept apart

- **Identity comes only from the token.** No signing endpoint accepts a party ID. `resolveToken` hashes the token from the URL, looks up the invitation, and derives the party and document from it.
- **Every submission is checked on the server.** If a request names any field the party doesn't own, the whole request is rejected with a 403, nothing is written, and the attempt is audited.
- **The database enforces it too.** A composite foreign key means a `field_values` row can only reference a field owned by that same party.
- **A signer's browser gets only what they may see:** their own fields, and other parties' *submitted* values. Other parties' drafts and email addresses are never sent.

### Concurrency

Signing transactions lock the document row with `SELECT ... FOR NO KEY UPDATE` and re-check everything under that lock: party status, whose turn it is, whether the link is still live. So:

- A double-submit gets exactly one success. The other request gets `409 already_signed`.
- When the last parties sign simultaneously, exactly one creates the finalization job, enforced by a unique constraint as well.
- A void or revocation that lands between a signer loading the page and submitting wins.

### Background work on Vercel

Finalization and email use database tables as a durable queue (`jobs` and `email_deliveries`), claimed with `FOR UPDATE SKIP LOCKED` and a lease:

1. The request that needs the work commits it to the queue, then responds.
2. `after()` runs the worker in the same function, so work normally starts immediately. The signing routes allow up to 300 seconds.
3. `/api/cron/worker` sweeps anything left behind by a crash, and expires overdue documents.

Failed jobs retry with backoff. After 5 attempts finalization stops, and the owner gets a Retry button. Finalization is idempotent: objects are named by content hash, and only one transaction can mark the document Completed. It also verifies the stored original against its recorded hash, and refuses to proceed on a mismatch.

### Invitation tokens and email

Tokens are 256 bits from a CSPRNG. The database holds their SHA-256 and an encrypted copy, never the token in the clear, which has these consequences:

- **The email queue never holds a token.** The worker mints the token immediately before sending.
- **Resending replaces the link.** The previous one stops working.
- **Signing links stay available to the document's owner** while they're live. Each token is stored as a SHA-256 hash for lookup, plus an AES-256-GCM copy keyed from `AUTH_SECRET`. Revoking or replacing a link deletes that copy, and copying a link is audited. Changing `AUTH_SECRET` makes stored copies unreadable, so the owner creates new links instead.
- **If the provider accepts a message but the worker crashes before recording it,** the retry sends a second email with a new link and the first link stops working. Duplicates are rare, and the newest link always works.

Logical sends are deduplicated by a unique idempotency key. One-time codes are emailed directly, so they're never written to the database in the clear.

### Security summary

| Concern | Approach |
|---|---|
| Document access | Every owner operation checks ownership. Another user's document gives the same 404 as a missing one. |
| PDF storage | Private objects only, served through routes that check the session or token. No storage URL reaches the browser. |
| Rate limiting | Postgres counters that hold across serverless instances: tokens, bad tokens, logins, signups, one-time codes, resends. |
| Uploads | PDFs are parsed before being accepted. Signature images are detected by content and re-encoded to PNG, dropping metadata. Attachments are allow-listed by content, always downloaded rather than displayed, and served with a sandbox CSP. |
| Validation | Zod on every input. Owners choose validation presets rather than writing regexes, which avoids ReDoS on signer input. |
| Audit trail | A database trigger rejects `UPDATE` and `DELETE`. Deleting a document is a soft delete that purges its files and keeps its history. |
| Signing pages | `no-referrer`, `no-store`, and `noindex`, because the URL contains the token. |

The client IP comes from `X-Forwarded-For`, which Vercel sets. If you self-host, run behind a proxy that overwrites this header, or IP rate limits and audit IPs can be spoofed.

### Fonts

Field values are drawn with embedded Noto Sans (Latin, Latin Extended, Cyrillic, Greek) and Noto Sans Thai. **Typed values in other scripts, such as Chinese, Japanese, Korean, or Arabic, print as `?` in the final PDF**; add a font to `FONT_FILES` in `src/server/pdf/fonts.ts` to support one. Right-to-left and other complex scripts also need shaping work. Signatures are images, so any script works for those.

## Deploying to Vercel

1. **Import the project** into Vercel. If this folder is inside a larger repository, set the Root Directory to it.
2. **Add Postgres** from the Vercel Marketplace (for example `vercel integration add neon`). Use the pooled URL as `DATABASE_URL`.
3. **Create a private Blob store** and connect it to the project: `vercel blob create-store esign --access private`. Make sure `BLOB_READ_WRITE_TOKEN` is set, since direct uploads of PDFs over 4 MB need it. Blob stores' access mode can't be changed later, so don't reuse a public store.
4. **Set up email** by verifying a domain with Resend, then setting `RESEND_API_KEY` and `EMAIL_FROM`.
5. **Set the remaining variables:** `AUTH_SECRET`, `CRON_SECRET`, and `APP_URL` (your production URL).
6. **Run migrations** against the production database from your machine, before the first deploy and whenever `drizzle/` changes:
   ```bash
   DATABASE_URL="<direct, non-pooled URL>" npm run db:migrate
   ```
7. **Deploy.**

### Cron frequency

`vercel.json` runs the sweep once a day, the only frequency allowed on the Hobby plan. Normal processing doesn't depend on it, because work starts through `after()`, but retries of failed emails and jobs wait for the next pass. On Pro, change the schedule to `* * * * *` so that retries happen promptly.

### Limits

- Vercel caps function request bodies at 4.5 MB. PDFs over 4 MB upload directly from the browser to Blob (up to 50 MB) and are validated afterwards.
- Attachments are limited to 4 MB, and signature images to 2 MB.
- Password-protected PDFs are rejected, because fields can't be drawn on them.

## Testing

Integration and end-to-end tests need a real Postgres, because they exercise row locks and constraints. They only touch the database in `TEST_DATABASE_URL`.

```bash
export TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/esign_test

npm run lint
npm run typecheck
npm test                 # unit and integration
npm run build
npx playwright install chromium
DATABASE_URL=$TEST_DATABASE_URL npm run db:migrate
npm run test:e2e         # runs against the production build
```

The end-to-end suite includes the critical flow. It uploads a two-page PDF through the UI, drags fields for two parties, signs through two separate links in separate browser contexts, attempts cross-party writes over HTTP, then reads the final PDF with PDF.js and checks each value and signature against where it was dropped.

## Known limitations

- Fields can't be edited or added to a document after sending; void and duplicate instead.
- There's no password reset flow yet, and new accounts' email addresses aren't verified.
- Signature images and values live in storage and the database unencrypted beyond what your providers supply at rest.
- The PDF's original form fields and annotations are preserved but not filled in.
