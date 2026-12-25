import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  auditEvents,
  documentParties,
  documents,
  emailDeliveries,
  fieldValues,
  jobs,
  signingInvitations,
} from "@/db/schema";
import { generateToken, hashToken } from "@/server/crypto";
import { memoryFailures, memoryMailbox } from "@/server/email";
import { AppError } from "@/server/errors";
import {
  addParty,
  createDocument,
  deleteDocument,
  duplicateDocument,
  getOwnedDocument,
  saveFields,
  updateDocumentSettings,
  updateParty,
} from "@/server/services/documents";
import {
  getInvitationLink,
  regenerateInvitation,
  resendInvitation,
  revokeInvitation,
  sendDocument,
} from "@/server/services/invitations";
import { recallDocument, voidDocument } from "@/server/services/lifecycle";
import {
  buildSignerView,
  declineSigning,
  recordOpen,
  requestOtp,
  resolveToken,
  saveDraft,
  storeAttachment,
  storeSignature,
  submitSigning,
  verifyOtp,
} from "@/server/services/signing";
import { processEmails, runWorker } from "@/server/services/worker";
import {
  contextFor,
  field,
  makePdf,
  makeSignaturePng,
  makeUser,
  META,
  sendScenario,
  signerRequest,
  tokenFrom,
} from "../helpers/factories";

async function expectAppError(promise: Promise<unknown>, code: string, status?: number) {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  expect(error, `expected ${code}`).toBeInstanceOf(AppError);
  expect(error.code).toBe(code);
  if (status) expect(error.status).toBe(status);
}

async function submit(token: string, values: Record<string, unknown>) {
  const { context, request } = await contextFor(token);
  return submitSigning(context, { values, consent: true }, request);
}

async function partyStatus(partyId: string) {
  const [row] = await getDb()
    .select({ status: documentParties.status })
    .from(documentParties)
    .where(eq(documentParties.id, partyId));
  return row.status;
}

async function documentStatus(documentId: string) {
  const [row] = await getDb()
    .select({ status: documents.status })
    .from(documents)
    .where(eq(documents.id, documentId));
  return row.status;
}

const fieldOf = (s: Awaited<ReturnType<typeof sendScenario>>, role: string) => {
  const party = s.parties.find((p) => p.role === role)!;
  return s.fields.find((f) => f.partyId === party.id)!;
};

beforeEach(async () => {
  memoryMailbox.length = 0;
  memoryFailures.remaining = 0;
  // Earlier tests leave notifications queued; each test should only see its own.
  await getDb()
    .update(emailDeliveries)
    .set({ status: "skipped" })
    .where(eq(emailDeliveries.status, "pending"));
});
afterAll(closeDb);

describe("unique invitation links", () => {
  it("gives each party a distinct token, and stores only its hash", async () => {
    const s = await sendScenario({ roles: ["A", "B", "C"] });
    const tokens = Object.values(s.links);
    expect(new Set(tokens).size).toBe(3);
    for (const token of tokens) expect(token).toMatch(/^[\w-]{43}$/);

    const rows = await getDb()
      .select()
      .from(signingInvitations)
      .where(eq(signingInvitations.documentId, s.documentId));
    expect(rows).toHaveLength(3);
    const dump = JSON.stringify(rows);
    for (const token of tokens) {
      expect(dump).not.toContain(token);
      expect(rows.map((r) => r.tokenHash)).toContain(hashToken(token));
    }
  });

  it("resolves each link to its own party and the same document", async () => {
    const s = await sendScenario({});
    const a = await contextFor(s.links.Employer);
    const b = await contextFor(s.links.Employee);
    expect(a.context.party.role).toBe("Employer");
    expect(b.context.party.role).toBe("Employee");
    expect(a.context.document.id).toBe(b.context.document.id);
  });

  it("rejects an unknown or malformed token", async () => {
    await expectAppError(resolveToken(generateToken(), signerRequest()), "invalid_link", 404);
    await expectAppError(resolveToken("short", signerRequest()), "invalid_link", 404);
  });

  it("rate limits repeated bad tokens from one address", async () => {
    const request = { meta: { ipAddress: `brute-${generateToken()}`, userAgent: null } };
    for (let i = 0; i < 20; i += 1) {
      await expectAppError(resolveToken(generateToken(), request), "invalid_link");
    }
    await expectAppError(resolveToken(generateToken(), request), "rate_limited", 429);
  });
});

describe("party-specific field permissions", () => {
  it("rejects a submission that touches another party's field, and writes nothing", async () => {
    const s = await sendScenario({});
    const mine = fieldOf(s, "Employer");
    const theirs = fieldOf(s, "Employee");
    await expectAppError(
      submit(s.links.Employer, { [mine.id]: "ok", [theirs.id]: "forged" }),
      "field_forbidden",
      403,
    );
    expect(await getDb().select().from(fieldValues).where(eq(fieldValues.fieldId, theirs.id))).toEqual([]);
    expect(await getDb().select().from(fieldValues).where(eq(fieldValues.fieldId, mine.id))).toEqual([]);
    expect(await partyStatus(mine.partyId)).not.toBe("signed");

    const denied = await getDb()
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.documentId, s.documentId), eq(auditEvents.eventType, "field_access_denied")),
      );
    expect(denied).toHaveLength(1);
  });

  it("rejects a draft that touches another party's field", async () => {
    const s = await sendScenario({});
    const { context, request } = await contextFor(s.links.Employee);
    await expectAppError(
      saveDraft(context, { [fieldOf(s, "Employer").id]: "forged" }, request),
      "field_forbidden",
      403,
    );
  });

  it("blocks uploads to another party's signature field", async () => {
    const s = await sendScenario({
      fieldsFor: (p) => [field(p.Employer, "signature"), field(p.Employee, "signature", { y: 0.5 })],
    });
    const { context, request } = await contextFor(s.links.Employee);
    await expectAppError(
      storeSignature(
        context,
        {
          fieldId: fieldOf(s, "Employer").id,
          method: "draw",
          bytes: await makeSignaturePng(),
        },
        request,
      ),
      "field_forbidden",
      403,
    );
  });

  it("won't accept a signature file uploaded by another party", async () => {
    const s = await sendScenario({
      fieldsFor: (p) => [field(p.Employer, "signature"), field(p.Employee, "signature", { y: 0.5 })],
    });
    const a = await contextFor(s.links.Employer);
    const stolen = await storeSignature(
      a.context,
      { fieldId: fieldOf(s, "Employer").id, method: "draw", bytes: await makeSignaturePng() },
      a.request,
    );
    await expectAppError(
      submit(s.links.Employee, { [fieldOf(s, "Employee").id]: stolen }),
      "invalid_fields",
      422,
    );
  });

  it("enforces ownership at the database level too", async () => {
    const s = await sendScenario({});
    await expect(
      getDb()
        .insert(fieldValues)
        .values({
          fieldId: fieldOf(s, "Employee").id,
          partyId: fieldOf(s, "Employer").partyId,
          value: "forged",
        }),
    ).rejects.toThrow();
  });

  it("ignores client values for read-only fields", async () => {
    const s = await sendScenario({
      roles: ["A"],
      fieldsFor: (p) => [
        field(p.A, "text", { configuration: { readOnly: true, defaultValue: "Fixed" } }),
      ],
    });
    await submit(s.links.A, { [s.fields[0].id]: "Tampered" });
    const [value] = await getDb()
      .select()
      .from(fieldValues)
      .where(eq(fieldValues.fieldId, s.fields[0].id));
    expect(value.value).toBe("Fixed");
  });

  it("shows a signer other parties' submitted values, but never their drafts or email", async () => {
    const s = await sendScenario({});
    const a = await contextFor(s.links.Employer);
    await saveDraft(a.context, { [fieldOf(s, "Employer").id]: "secret draft" }, a.request);

    const before = await buildSignerView((await contextFor(s.links.Employee)).context);
    expect(JSON.stringify(before)).not.toContain("secret draft");
    expect(before.completedFields).toEqual([]);
    expect(before.fields.map((f) => f.id)).toEqual([fieldOf(s, "Employee").id]);
    const employer = s.parties.find((p) => p.role === "Employer")!;
    expect(JSON.stringify(before)).not.toContain(employer.email!);

    await submit(s.links.Employer, { [fieldOf(s, "Employer").id]: "final answer" });
    const after = await buildSignerView((await contextFor(s.links.Employee)).context);
    expect(after.completedFields.map((f) => f.value)).toEqual(["final answer"]);
    expect(after.fields.map((f) => f.id)).toEqual([fieldOf(s, "Employee").id]);
  });
});

describe("parallel signing", () => {
  it("lets parties sign in any order and completes when all are done", async () => {
    const s = await sendScenario({ roles: ["A", "B", "C"] });
    expect((await submit(s.links.C, { [fieldOf(s, "C").id]: "c" })).documentComplete).toBe(false);
    expect(await documentStatus(s.documentId)).toBe("partially_signed");
    expect((await submit(s.links.A, { [fieldOf(s, "A").id]: "a" })).documentComplete).toBe(false);
    expect((await submit(s.links.B, { [fieldOf(s, "B").id]: "b" })).documentComplete).toBe(true);
    await runWorker();
    expect(await documentStatus(s.documentId)).toBe("completed");
  });

  it("doesn't wait for an optional party", async () => {
    const s = await sendScenario({
      roles: ["A", "Witness"],
      partyOverrides: { Witness: { required: false } },
    });
    expect((await submit(s.links.A, { [fieldOf(s, "A").id]: "a" })).documentComplete).toBe(true);
    await runWorker();
    expect(await documentStatus(s.documentId)).toBe("completed");
  });
});

describe("sequential signing", () => {
  it("blocks later parties until their turn, then unlocks them", async () => {
    const s = await sendScenario({ roles: ["First", "Second", "Third"], signingMode: "sequential" });

    const second = await contextFor(s.links.Second);
    expect(second.context.gate).toBe("waiting_turn");
    await expectAppError(submit(s.links.Second, { [fieldOf(s, "Second").id]: "x" }), "not_your_turn", 409);
    await expectAppError(
      saveDraft(second.context, { [fieldOf(s, "Second").id]: "x" }, second.request),
      "not_your_turn",
      409,
    );
    await expectAppError(submit(s.links.Third, { [fieldOf(s, "Third").id]: "x" }), "not_your_turn", 409);

    await submit(s.links.First, { [fieldOf(s, "First").id]: "1" });
    expect((await contextFor(s.links.Second)).context.gate).toBe("ready");
    expect((await contextFor(s.links.Third)).context.gate).toBe("waiting_turn");
    expect(await partyStatus(fieldOf(s, "Second").partyId)).toBe("invited");

    await submit(s.links.Second, { [fieldOf(s, "Second").id]: "2" });
    expect((await submit(s.links.Third, { [fieldOf(s, "Third").id]: "3" })).documentComplete).toBe(true);
  });

  it("emails an invitation only when a party's turn comes, with a working link", async () => {
    const owner = await makeUser();
    const doc = await createDocument({
      ownerId: owner.id,
      title: "Sequential email",
      fileName: "a.pdf",
      bytes: await makePdf(),
      meta: META,
    });
    const one = await addParty(owner.id, doc.id, { role: "One", name: "One", email: "one@example.com" }, META);
    const two = await addParty(owner.id, doc.id, { role: "Two", name: "Two", email: "two@example.com" }, META);
    const [f1, f2] = await saveFields(
      owner.id,
      doc.id,
      [field(one.id, "text"), field(two.id, "text", { y: 0.5 })],
      META,
    );
    await updateDocumentSettings(owner.id, doc.id, { signingMode: "sequential" }, META);
    await sendDocument(owner.id, doc.id, { mode: "email", message: "Please sign <b>soon</b>" }, META);
    await processEmails();

    expect(memoryMailbox.map((m) => m.to)).toEqual(["one@example.com"]);
    const firstEmail = memoryMailbox[0];
    expect(firstEmail.html).toContain("Please sign &lt;b&gt;soon&lt;/b&gt;");
    expect(firstEmail.html).not.toContain("<b>soon");
    const firstToken = tokenFrom(firstEmail.text.match(/https:\/\/sign\.test\/sign\/[\w-]+/)![0]);
    await submit(firstToken, { [f1.id]: "x" });

    memoryMailbox.length = 0;
    await processEmails();
    const toTwo = memoryMailbox.find((m) => m.to === "two@example.com")!;
    expect(toTwo).toBeDefined();
    const secondToken = tokenFrom(toTwo.text.match(/https:\/\/sign\.test\/sign\/[\w-]+/)![0]);
    expect((await contextFor(secondToken)).context.gate).toBe("ready");
    await submit(secondToken, { [f2.id]: "y" });
  });
});

describe("required field validation", () => {
  it("reports every invalid field and doesn't complete the party", async () => {
    const s = await sendScenario({
      roles: ["A"],
      fieldsFor: (p) => [
        field(p.A, "text", { label: "Needed" }),
        field(p.A, "email", { y: 0.3, label: "Mail" }),
        field(p.A, "text", { y: 0.5, required: false, label: "Optional" }),
      ],
    });
    const error = await submit(s.links.A, { [s.fields[1].id]: "nope" }).catch((e) => e);
    expect(error.code).toBe("invalid_fields");
    expect(Object.keys(error.details.fieldErrors).sort()).toEqual(
      [s.fields[0].id, s.fields[1].id].sort(),
    );
    expect(await partyStatus(s.parties[0].id)).not.toBe("signed");
  });

  it("requires explicit consent", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await expectAppError(
      submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: false }, request),
      "consent_required",
      422,
    );
    await expectAppError(
      submitSigning(context, { values: { [s.fields[0].id]: "x" } }, request),
      "consent_required",
      422,
    );
  });

  it("uses saved draft values at submission", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await saveDraft(context, { [s.fields[0].id]: "from draft" }, request);
    await submit(s.links.A, {});
    const [row] = await getDb().select().from(fieldValues).where(eq(fieldValues.fieldId, s.fields[0].id));
    expect(row.value).toBe("from draft");
    expect(row.submittedAt).not.toBeNull();
  });

  it("refuses drafts when the owner disabled them", async () => {
    const s = await sendScenario({ roles: ["A"], allowDrafts: false });
    const { context, request } = await contextFor(s.links.A);
    await expectAppError(saveDraft(context, { [s.fields[0].id]: "x" }, request), "drafts_disabled", 403);
  });
});

describe("invitation expiration and revocation", () => {
  it("rejects an expired link", async () => {
    const s = await sendScenario({});
    await getDb()
      .update(signingInvitations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(signingInvitations.documentId, s.documentId));
    await expectAppError(resolveToken(s.links.Employer, signerRequest()), "link_expired", 410);
  });

  it("lets the owner copy the same live link again, without storing it in the clear", async () => {
    const s = await sendScenario({});
    const party = s.parties[0];
    const { url } = await getInvitationLink(s.ownerId, s.documentId, party.id, META);
    expect(tokenFrom(url)).toBe(s.links.Employer);
    await expect(resolveToken(s.links.Employer, signerRequest())).resolves.toBeTruthy();

    const [row] = await getDb()
      .select()
      .from(signingInvitations)
      .where(eq(signingInvitations.partyId, party.id));
    expect(row.tokenEncrypted).toBeTruthy();
    expect(row.tokenEncrypted).not.toContain(s.links.Employer);

    const events = await getDb()
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.documentId, s.documentId), eq(auditEvents.eventType, "invitation_link_copied")),
      );
    expect(events).toHaveLength(1);
    expect(events[0].partyId).toBe(party.id);
  });

  it("doesn't let another user copy a link", async () => {
    const s = await sendScenario({});
    const stranger = await makeUser("Stranger");
    await expectAppError(getInvitationLink(stranger.id, s.documentId, s.parties[0].id, META), "not_found", 404);
  });

  it("copies the replacement after a new link, and nothing after a revoke", async () => {
    const s = await sendScenario({});
    const party = s.parties[0];
    const { url } = await regenerateInvitation(s.ownerId, s.documentId, party.id, META);
    expect((await getInvitationLink(s.ownerId, s.documentId, party.id, META)).url).toBe(url);

    await revokeInvitation(s.ownerId, s.documentId, party.id, META);
    await expectAppError(getInvitationLink(s.ownerId, s.documentId, party.id, META), "no_active_link", 409);
    const rows = await getDb()
      .select({ tokenEncrypted: signingInvitations.tokenEncrypted })
      .from(signingInvitations)
      .where(eq(signingInvitations.partyId, party.id));
    expect(rows.every((row) => row.tokenEncrypted === null)).toBe(true);
  });

  it("explains that a link from before encryption can't be copied", async () => {
    const s = await sendScenario({});
    const party = s.parties[0];
    await getDb()
      .update(signingInvitations)
      .set({ tokenEncrypted: null })
      .where(eq(signingInvitations.partyId, party.id));
    await expectAppError(getInvitationLink(s.ownerId, s.documentId, party.id, META), "link_unavailable", 409);
  });

  it("rejects a revoked link", async () => {
    const s = await sendScenario({});
    const party = s.parties[0];
    await revokeInvitation(s.ownerId, s.documentId, party.id, META);
    await expectAppError(resolveToken(s.links.Employer, signerRequest()), "link_revoked", 410);
    // The other party isn't affected.
    expect((await contextFor(s.links.Employee)).context.gate).toBe("ready");
  });

  it("regenerating kills the old link and returns a different working one", async () => {
    const s = await sendScenario({});
    const { url } = await regenerateInvitation(s.ownerId, s.documentId, s.parties[0].id, META);
    const fresh = tokenFrom(url);
    expect(fresh).not.toBe(s.links.Employer);
    await expectAppError(resolveToken(s.links.Employer, signerRequest()), "link_revoked", 410);
    expect((await contextFor(fresh)).context.party.id).toBe(s.parties[0].id);
  });

  it("rejects a link revoked between resolving and submitting", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await revokeInvitation(s.ownerId, s.documentId, s.parties[0].id, META);
    await expectAppError(
      submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: true }, request),
      "link_revoked",
      410,
    );
  });

  it("expires overdue documents", async () => {
    const s = await sendScenario({});
    await getDb()
      .update(documents)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(documents.id, s.documentId));
    await runWorker();
    expect(await documentStatus(s.documentId)).toBe("expired");
  });

  it("rejects links of a voided document", async () => {
    const s = await sendScenario({});
    await voidDocument(s.ownerId, s.documentId, "mistake", META);
    expect(await documentStatus(s.documentId)).toBe("voided");
    await expectAppError(resolveToken(s.links.Employer, signerRequest()), "link_revoked", 410);
  });
});

describe("editing a document out for signature", () => {
  const LINK = /https:\/\/sign\.test\/sign\/[\w-]+/;

  it("returns it to draft, discards signatures, and keeps the same links", async () => {
    const s = await sendScenario({});
    const employer = fieldOf(s, "Employer");
    await submit(s.links.Employer, { [employer.id]: "signed before the edit" });
    expect(await documentStatus(s.documentId)).toBe("partially_signed");

    await recallDocument(s.ownerId, s.documentId, META);
    expect(await documentStatus(s.documentId)).toBe("draft");
    for (const party of s.parties) expect(await partyStatus(party.id)).toBe("waiting");
    const values = await getDb().select().from(fieldValues).where(eq(fieldValues.fieldId, employer.id));
    expect(values).toHaveLength(0);

    // While it is a draft, the old links explain what is going on and allow nothing.
    const during = await contextFor(s.links.Employer);
    expect(during.context.gate).toBe("doc_editing");
    await expectAppError(
      submitSigning(during.context, { values: { [employer.id]: "x" }, consent: true }, during.request),
      "document_editing",
      409,
    );

    // Edit and send again: the same links now work, and everyone signs afresh.
    const fields = await saveFields(
      s.ownerId,
      s.documentId,
      s.parties.map((p) => field(p.id, "text", { label: `${p.role} revised` })),
      META,
    );
    const { links } = await sendDocument(s.ownerId, s.documentId, { mode: "links" }, META);
    for (const link of links) expect(tokenFrom(link.url)).toBe(s.links[link.role]);
    const revised = fields.find((f) => f.partyId === employer.partyId)!;
    expect((await contextFor(s.links.Employer)).context.gate).toBe("ready");
    await submit(s.links.Employer, { [revised.id]: "signed after the edit" });
    expect(await documentStatus(s.documentId)).toBe("partially_signed");
  });

  it("emails the same link again, saying the document was updated", async () => {
    const owner = await makeUser();
    const doc = await createDocument({ ownerId: owner.id, title: "Mail", fileName: "a.pdf", bytes: await makePdf(), meta: META });
    const party = await addParty(owner.id, doc.id, { role: "A", name: "Ann", email: "ann-recall@example.com" }, META);
    await saveFields(owner.id, doc.id, [field(party.id, "text")], META);
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    await processEmails();
    await recallDocument(owner.id, doc.id, META);
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    await processEmails();
    const sent = memoryMailbox.filter((m) => m.to === "ann-recall@example.com");
    expect(sent).toHaveLength(2);
    expect(sent[0].subject).toContain("invited you");
    expect(sent[1].subject).toContain("updated");
    expect(sent[1].text.match(LINK)![0]).toBe(sent[0].text.match(LINK)![0]);
    expect((await contextFor(tokenFrom(sent[1].text.match(LINK)![0]))).context.gate).toBe("ready");
  });

  it("drops invitations still queued from before the edit", async () => {
    const owner = await makeUser();
    const doc = await createDocument({ ownerId: owner.id, title: "Mail", fileName: "a.pdf", bytes: await makePdf(), meta: META });
    const party = await addParty(owner.id, doc.id, { role: "A", name: "Ann", email: "ann-queued@example.com" }, META);
    await saveFields(owner.id, doc.id, [field(party.id, "text")], META);
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    await recallDocument(owner.id, doc.id, META);
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    await processEmails();
    expect(memoryMailbox.filter((m) => m.to === "ann-queued@example.com")).toHaveLength(1);
  });

  it("revokes a party's link when their email is changed during the edit", async () => {
    const s = await sendScenario({});
    const employee = s.parties.find((p) => p.role === "Employee")!;
    await recallDocument(s.ownerId, s.documentId, META);
    await updateParty(s.ownerId, s.documentId, employee.id, { email: "someone-else@example.com" }, META);
    await expectAppError(resolveToken(s.links.Employee, signerRequest()), "link_revoked", 410);
    expect((await contextFor(s.links.Employer)).context.gate).toBe("doc_editing");

    const { links } = await sendDocument(s.ownerId, s.documentId, { mode: "links" }, META);
    const fresh = tokenFrom(links.find((l) => l.role === "Employee")!.url);
    expect(fresh).not.toBe(s.links.Employee);
    expect((await contextFor(fresh)).context.gate).toBe("ready");
  });

  it("refuses once everyone has signed, and for documents not out for signature", async () => {
    const s = await sendScenario({ roles: ["A"] });
    await submit(s.links.A, { [fieldOf(s, "A").id]: "x" });
    await expectAppError(recallDocument(s.ownerId, s.documentId, META), "document_finalizing", 409);

    const other = await sendScenario({});
    await voidDocument(other.ownerId, other.documentId, undefined, META);
    await expectAppError(recallDocument(other.ownerId, other.documentId, META), "document_not_active", 409);
  });

  it("is only available to the owner", async () => {
    const s = await sendScenario({});
    const stranger = await makeUser("Stranger");
    await expectAppError(recallDocument(stranger.id, s.documentId, META), "not_found", 404);
    expect(await documentStatus(s.documentId)).toBe("pending");
  });
});

describe("duplicate and concurrent submissions", () => {
  it("rejects a second submission and keeps the original values", async () => {
    const s = await sendScenario({});
    const f = fieldOf(s, "Employer");
    await submit(s.links.Employer, { [f.id]: "first" });
    await expectAppError(submit(s.links.Employer, { [f.id]: "second" }), "already_signed", 409);
    const [row] = await getDb().select().from(fieldValues).where(eq(fieldValues.fieldId, f.id));
    expect(row.value).toBe("first");
    const completed = await getDb()
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.documentId, s.documentId), eq(auditEvents.eventType, "party_completed")),
      );
    expect(completed).toHaveLength(1);
  });

  it("lets exactly one of several simultaneous submissions from one party win", async () => {
    const s = await sendScenario({ roles: ["A", "B"] });
    const f = fieldOf(s, "A");
    const contexts = await Promise.all([1, 2, 3, 4, 5].map(() => contextFor(s.links.A)));
    const results = await Promise.allSettled(
      contexts.map(({ context, request }, i) =>
        submitSigning(context, { values: { [f.id]: `v${i}` }, consent: true }, request),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason.code).toBe("already_signed");
    }
  });

  it("creates one finalization job when the last parties sign at the same moment", async () => {
    const s = await sendScenario({ roles: ["A", "B", "C", "D"] });
    const results = await Promise.all(
      ["A", "B", "C", "D"].map((role) => submit(s.links[role], { [fieldOf(s, role).id]: role })),
    );
    expect(results.filter((r) => r.documentComplete)).toHaveLength(1);
    const rows = await getDb().select().from(jobs).where(eq(jobs.documentId, s.documentId));
    expect(rows).toHaveLength(1);
    await Promise.all([runWorker(), runWorker(), runWorker()]);
    expect(await documentStatus(s.documentId)).toBe("completed");
    const finalized = await getDb()
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.documentId, s.documentId), eq(auditEvents.eventType, "document_finalized")),
      );
    expect(finalized).toHaveLength(1);
  });

  it("doesn't let a void and a final signature both succeed in the wrong order", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await voidDocument(s.ownerId, s.documentId, undefined, META);
    await expect(
      submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: true }, request),
    ).rejects.toBeInstanceOf(AppError);
    expect(await documentStatus(s.documentId)).toBe("voided");
  });
});

describe("decline", () => {
  it("marks the document declined and stops others signing", async () => {
    const s = await sendScenario({});
    const { context, request } = await contextFor(s.links.Employer);
    await declineSigning(context, { reason: "Wrong salary" }, request);
    expect(await documentStatus(s.documentId)).toBe("declined");
    await expectAppError(
      submit(s.links.Employee, { [fieldOf(s, "Employee").id]: "x" }),
      "document_declined",
      409,
    );
    await processEmails();
    const notice = memoryMailbox.find((m) => m.subject.includes("declined"));
    expect(notice?.text).toContain("Wrong salary");
  });
});

describe("owner authorization", () => {
  it("hides other users' documents behind 404 for every operation", async () => {
    const s = await sendScenario({});
    const intruder = await makeUser("Intruder");
    const id = s.documentId;
    const partyId = s.parties[0].id;
    await expectAppError(getOwnedDocument(getDb(), intruder.id, id), "not_found", 404);
    await expectAppError(updateDocumentSettings(intruder.id, id, { title: "x" }, META), "not_found", 404);
    await expectAppError(deleteDocument(intruder.id, id, META), "not_found", 404);
    await expectAppError(duplicateDocument(intruder.id, id, { meta: META }), "not_found", 404);
    await expectAppError(addParty(intruder.id, id, { role: "x" }, META), "not_found", 404);
    await expectAppError(saveFields(intruder.id, id, [], META), "not_found", 404);
    await expectAppError(sendDocument(intruder.id, id, {}, META), "not_found", 404);
    await expectAppError(voidDocument(intruder.id, id, undefined, META), "not_found", 404);
    await expectAppError(regenerateInvitation(intruder.id, id, partyId, META), "not_found", 404);
    await expectAppError(revokeInvitation(intruder.id, id, partyId, META), "not_found", 404);
    await expectAppError(resendInvitation(intruder.id, id, partyId), "not_found", 404);
  });

  it("won't assign a field to a party from another document", async () => {
    const owner = await makeUser();
    const docA = await createDocument({ ownerId: owner.id, title: "A", fileName: "a.pdf", bytes: await makePdf(), meta: META });
    const docB = await createDocument({ ownerId: owner.id, title: "B", fileName: "b.pdf", bytes: await makePdf(), meta: META });
    const partyB = await addParty(owner.id, docB.id, { role: "B" }, META);
    await expectAppError(saveFields(owner.id, docA.id, [field(partyB.id, "text")], META), "bad_request", 400);
  });

  it("won't place a field on a page that doesn't exist", async () => {
    const owner = await makeUser();
    const doc = await createDocument({ ownerId: owner.id, title: "A", fileName: "a.pdf", bytes: await makePdf(), meta: META });
    const party = await addParty(owner.id, doc.id, { role: "A" }, META);
    await expectAppError(
      saveFields(owner.id, doc.id, [field(party.id, "text", { pageNumber: 3 })], META),
      "bad_request",
      400,
    );
  });

  it("locks fields and parties once sent", async () => {
    const s = await sendScenario({});
    await expectAppError(saveFields(s.ownerId, s.documentId, [], META), "document_locked", 409);
    await expectAppError(addParty(s.ownerId, s.documentId, { role: "New" }, META), "document_locked", 409);
    await expectAppError(
      updateDocumentSettings(s.ownerId, s.documentId, { signingMode: "sequential" }, META),
      "document_locked",
      409,
    );
    await expectAppError(deleteDocument(s.ownerId, s.documentId, META), "document_active", 409);
    await expectAppError(sendDocument(s.ownerId, s.documentId, {}, META), "already_sent", 409);
  });
});

describe("sending", () => {
  it("refuses a party with no fields or no email", async () => {
    const owner = await makeUser();
    const doc = await createDocument({ ownerId: owner.id, title: "A", fileName: "a.pdf", bytes: await makePdf(), meta: META });
    await expectAppError(sendDocument(owner.id, doc.id, {}, META), "bad_request", 400);
    const party = await addParty(owner.id, doc.id, { role: "A", name: "Ann" }, META);
    await expectAppError(sendDocument(owner.id, doc.id, { mode: "links" }, META), "bad_request", 400);
    await saveFields(owner.id, doc.id, [field(party.id, "text")], META);
    await expectAppError(sendDocument(owner.id, doc.id, { mode: "email" }, META), "bad_request", 400);
    expect((await sendDocument(owner.id, doc.id, { mode: "links" }, META)).links).toHaveLength(1);
  });

  it("supports any number of parties", async () => {
    const roles = Array.from({ length: 12 }, (_, i) => `Party${i}`);
    const s = await sendScenario({ roles });
    expect(new Set(Object.values(s.links)).size).toBe(12);
    expect(new Set(s.parties.map((p) => p.color)).size).toBeGreaterThanOrEqual(10);
  });
});

describe("email delivery", () => {
  async function emailDoc() {
    const owner = await makeUser();
    const doc = await createDocument({ ownerId: owner.id, title: "Mail", fileName: "a.pdf", bytes: await makePdf(), meta: META });
    const party = await addParty(owner.id, doc.id, { role: "A", name: "Ann", email: "ann@example.com" }, META);
    await saveFields(owner.id, doc.id, [field(party.id, "text")], META);
    return { owner, doc, party };
  }

  it("sends once however many workers run, and stores no raw token", async () => {
    const { owner, doc } = await emailDoc();
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    await Promise.all([processEmails(), processEmails(), processEmails()]);
    await processEmails();
    const sent = memoryMailbox.filter((m) => m.to === "ann@example.com");
    expect(sent).toHaveLength(1);
    const token = tokenFrom(sent[0].text.match(/https:\/\/sign\.test\/sign\/[\w-]+/)![0]);
    const rows = await getDb().execute(sql`select row_to_json(e)::text as json from email_deliveries e where document_id = ${doc.id}`);
    expect(JSON.stringify(rows.rows)).not.toContain(token);
    expect((await contextFor(token)).context.document.id).toBe(doc.id);
  });

  it("retries after a provider failure, and only the delivered link works", async () => {
    const { owner, doc } = await emailDoc();
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    memoryFailures.remaining = 1;
    await processEmails();
    expect(memoryMailbox).toHaveLength(0);
    const [delivery] = await getDb().select().from(emailDeliveries).where(eq(emailDeliveries.documentId, doc.id));
    expect(delivery.status).toBe("pending");
    expect(delivery.lastError).toContain("Simulated");

    await getDb().update(emailDeliveries).set({ availableAt: new Date() }).where(eq(emailDeliveries.id, delivery.id));
    await processEmails();
    expect(memoryMailbox).toHaveLength(1);
    const token = tokenFrom(memoryMailbox[0].text.match(/https:\/\/sign\.test\/sign\/[\w-]+/)![0]);
    expect((await contextFor(token)).context.gate).toBe("ready");
  });

  it("resending replaces the link", async () => {
    const { owner, doc, party } = await emailDoc();
    await sendDocument(owner.id, doc.id, { mode: "email" }, META);
    await processEmails();
    const old = tokenFrom(memoryMailbox[0].text.match(/https:\/\/sign\.test\/sign\/[\w-]+/)![0]);
    await resendInvitation(owner.id, doc.id, party.id);
    await processEmails();
    expect(memoryMailbox).toHaveLength(2);
    const fresh = tokenFrom(memoryMailbox[1].text.match(/https:\/\/sign\.test\/sign\/[\w-]+/)![0]);
    expect(fresh).not.toBe(old);
    await expectAppError(resolveToken(old, signerRequest()), "link_revoked");
    expect((await contextFor(fresh)).context.gate).toBe("ready");
  });

  it("notifies the owner when a party completes", async () => {
    const s = await sendScenario({ roles: ["A", "B"] });
    await submit(s.links.A, { [fieldOf(s, "A").id]: "x" });
    await processEmails();
    expect(memoryMailbox.some((m) => m.subject.includes("signed"))).toBe(true);
  });
});

describe("email OTP verification", () => {
  const otpFromMail = () => memoryMailbox.at(-1)!.subject && memoryMailbox.at(-1)!.text.match(/\b\d{6}\b/)![0];

  it("gates access until the code is verified, then records the assurance level", async () => {
    const s = await sendScenario({
      roles: ["A"],
      partyOverrides: { A: { verification: "email_otp" } },
    });
    const { context, request } = await contextFor(s.links.A);
    expect(context.gate).toBe("otp_required");
    await expectAppError(submit(s.links.A, { [s.fields[0].id]: "x" }), "verification_required", 403);

    await requestOtp(context, request);
    const code = otpFromMail();
    await expectAppError(verifyOtp(context, code === "000000" ? "111111" : "000000", request), "bad_request");
    const { session } = await verifyOtp(context, code, request);

    const verifiedRequest = { ...signerRequest(), sessionFor: () => session };
    const verified = await resolveToken(s.links.A, verifiedRequest);
    expect(verified.gate).toBe("ready");
    await submitSigning(verified, { values: { [s.fields[0].id]: "x" }, consent: true }, verifiedRequest);
    await expectAppError(verifyOtp(context, code, request), "otp_expired");

    const events = await getDb()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.documentId, s.documentId), eq(auditEvents.eventType, "party_completed")));
    expect(events[0].metadata.assuranceLevel).toContain("L2");
  });

  it("locks a code after too many wrong guesses", async () => {
    const s = await sendScenario({
      roles: ["A"],
      partyOverrides: { A: { verification: "email_otp" } },
    });
    const { context, request } = await contextFor(s.links.A);
    await requestOtp(context, request);
    const code = otpFromMail();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) {
      await expectAppError(verifyOtp(context, wrong, request), "bad_request");
    }
    await expectAppError(verifyOtp(context, code, request), "otp_expired");
  });
});

describe("uploads", () => {
  it("rejects non-PDF and encrypted-looking uploads", async () => {
    const owner = await makeUser();
    const base = { ownerId: owner.id, title: "A", fileName: "a.pdf", meta: META };
    await expectAppError(
      createDocument({ ...base, bytes: new TextEncoder().encode("<html>hi</html>") }),
      "bad_request",
    );
    await expectAppError(createDocument({ ...base, bytes: new Uint8Array() }), "bad_request");
    await expectAppError(
      createDocument({ ...base, bytes: new TextEncoder().encode("%PDF-1.7 garbage") }),
      "bad_request",
    );
  });

  it("rejects a signature that isn't really an image", async () => {
    const s = await sendScenario({ roles: ["A"], fieldsFor: (p) => [field(p.A, "signature")] });
    const { context, request } = await contextFor(s.links.A);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await expectAppError(
      storeSignature(context, { fieldId: s.fields[0].id, method: "upload", bytes: svg }, request),
      "bad_request",
    );
  });

  it("rejects attachments by content, whatever the extension says", async () => {
    const s = await sendScenario({ roles: ["A"], fieldsFor: (p) => [field(p.A, "attachment")] });
    const { context, request } = await contextFor(s.links.A);
    await expectAppError(
      storeAttachment(
        context,
        { fieldId: s.fields[0].id, fileName: "invoice.pdf", bytes: new TextEncoder().encode("#!/bin/sh\nrm -rf /") },
        request,
      ),
      "bad_request",
    );
    const value = await storeAttachment(
      context,
      { fieldId: s.fields[0].id, fileName: "../../evil<script>.pdf", bytes: await makePdf() },
      request,
    );
    expect(value.fileName).not.toMatch(/[/<>]/);
  });
});

describe("audit trail", () => {
  it("records the lifecycle in order", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await recordOpen(context, request.meta);
    await recordOpen(context, request.meta);
    await submit(s.links.A, { [s.fields[0].id]: "x" });
    await runWorker();
    const events = await getDb()
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.documentId, s.documentId))
      .orderBy(auditEvents.sequence);
    const types = events.map((e) => e.eventType);
    expect(types.indexOf("document_created")).toBeLessThan(types.indexOf("pdf_uploaded"));
    expect(types.indexOf("consent_accepted")).toBeLessThan(types.indexOf("party_completed"));
    for (const expected of [
      "document_created",
      "pdf_uploaded",
      "party_added",
      "document_sent",
      "invitation_generated",
      "invitation_opened",
      "consent_accepted",
      "party_completed",
      "document_finalized",
    ]) {
      expect(types, expected).toContain(expected);
    }
    expect(types.filter((t) => t === "invitation_opened")).toHaveLength(1);
  });

  it("can't be changed or deleted, even with direct SQL", async () => {
    const s = await sendScenario({ roles: ["A"] });
    await expect(
      getDb().update(auditEvents).set({ eventType: "forged" }).where(eq(auditEvents.documentId, s.documentId)),
    ).rejects.toThrow();
    await expect(
      getDb().delete(auditEvents).where(eq(auditEvents.documentId, s.documentId)),
    ).rejects.toThrow();
  });
});

describe("default party", () => {
  it("starts an uploaded document with Party 1, ready to rename", async () => {
    const owner = await makeUser();
    const doc = await createDocument({
      ownerId: owner.id,
      title: "A",
      fileName: "a.pdf",
      bytes: await makePdf(),
      defaultParty: true,
      meta: META,
    });
    const parties = await getDb()
      .select()
      .from(documentParties)
      .where(eq(documentParties.documentId, doc.id));
    expect(parties).toHaveLength(1);
    expect(parties[0]).toMatchObject({ role: "Party 1", signingOrder: 1, required: true });

    const renamed = await updateParty(owner.id, doc.id, parties[0].id, { role: "Employer" }, META);
    expect(renamed.role).toBe("Employer");
    expect(renamed.color).toBe(parties[0].color);
  });

  it("numbers the next party after it, in signing order", async () => {
    const owner = await makeUser();
    const doc = await createDocument({
      ownerId: owner.id,
      title: "A",
      fileName: "a.pdf",
      bytes: await makePdf(),
      defaultParty: true,
      meta: META,
    });
    const next = await addParty(owner.id, doc.id, { role: "Party 2" }, META);
    expect(next.signingOrder).toBe(2);
  });

  it("adds no party unless asked", async () => {
    const owner = await makeUser();
    const doc = await createDocument({
      ownerId: owner.id,
      title: "A",
      fileName: "a.pdf",
      bytes: await makePdf(),
      meta: META,
    });
    const parties = await getDb()
      .select()
      .from(documentParties)
      .where(eq(documentParties.documentId, doc.id));
    expect(parties).toHaveLength(0);
  });
});

describe("templates and duplication", () => {
  it("creates an independent document from a template", async () => {
    const owner = await makeUser();
    const template = await createDocument({
      ownerId: owner.id,
      title: "NDA",
      fileName: "nda.pdf",
      bytes: await makePdf(),
      isTemplate: true,
      meta: META,
    });
    const role = await addParty(owner.id, template.id, { role: "Counterparty" }, META);
    await saveFields(owner.id, template.id, [field(role.id, "signature")], META);
    await expectAppError(sendDocument(owner.id, template.id, {}, META), "is_template", 409);

    const copy = await duplicateDocument(owner.id, template.id, { asTemplate: false, meta: META });
    expect(copy.isTemplate).toBe(false);
    expect(copy.title).toBe("NDA");
    expect(copy.sourceTemplateId).toBe(template.id);
    const { parties, fields } = await import("@/server/services/documents").then((m) =>
      m.getDocumentDetail(owner.id, copy.id),
    );
    expect(parties).toHaveLength(1);
    expect(parties[0].id).not.toBe(role.id);
    expect(fields[0].partyId).toBe(parties[0].id);

    // Deleting the copy keeps the PDF the template still needs.
    await deleteDocument(owner.id, copy.id, META);
    const detail = await import("@/server/services/documents").then((m) =>
      m.getDocumentDetail(owner.id, template.id),
    );
    const { readObject } = await import("@/server/storage");
    await expect(readObject(detail.document.originalFileKey)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("lets the owner restart a voided document as a new draft", async () => {
    const s = await sendScenario({ roles: ["A"] });
    await voidDocument(s.ownerId, s.documentId, undefined, META);
    const copy = await duplicateDocument(s.ownerId, s.documentId, { meta: META });
    expect(copy.status).toBe("draft");
  });
});
