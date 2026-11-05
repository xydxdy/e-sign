import { relations, sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { FieldConfig } from "@/lib/fields";

export const documentStatus = pgEnum("document_status", [
  "draft",
  "pending",
  "partially_signed",
  "completed",
  "declined",
  "expired",
  "voided",
]);
export const signingMode = pgEnum("signing_mode", ["parallel", "sequential"]);
export const deliveryMode = pgEnum("delivery_mode", ["email", "links"]);
export const partyStatus = pgEnum("party_status", [
  "waiting", // Not sent yet, or (sequential) waiting for an earlier party.
  "invited",
  "opened",
  "signed",
  "declined",
]);
export const verificationMethod = pgEnum("verification_method", ["none", "email_otp"]);
export const fieldType = pgEnum("field_type", [
  "signature",
  "initials",
  "text",
  "textarea",
  "checkbox",
  "radio",
  "select",
  "date",
  "name",
  "email",
  "number",
  "attachment",
  "stamp",
]);
export const fileKind = pgEnum("file_kind", ["signature", "initials", "attachment"]);
export const jobStatus = pgEnum("job_status", ["pending", "running", "done", "failed"]);
export const emailStatus = pgEnum("email_status", [
  "pending",
  "sending",
  "sent",
  "failed",
  "skipped",
]);

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A document or, when `isTemplate` is true, a reusable template. Templates share
 * the parties/fields tables so the same editor and validation apply to both.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    status: documentStatus("status").notNull().default("draft"),
    isTemplate: boolean("is_template").notNull().default(false),
    sourceTemplateId: uuid("source_template_id"),
    originalFileKey: text("original_file_key").notNull(),
    finalizedFileKey: text("finalized_file_key"),
    currentVersion: integer("current_version").notNull().default(1),
    signingMode: signingMode("signing_mode").notNull().default("parallel"),
    deliveryMode: deliveryMode("delivery_mode").notNull().default("email"),
    message: text("message"),
    allowDrafts: boolean("allow_drafts").notNull().default(true),
    signerCanDownload: boolean("signer_can_download").notNull().default(true),
    expiresAt: ts("expires_at"),
    sentAt: ts("sent_at"),
    completedAt: ts("completed_at"),
    voidedAt: ts("voided_at"),
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("documents_owner_idx").on(t.ownerId, t.isTemplate, t.createdAt),
    index("documents_active_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} in ('pending', 'partially_signed')`),
    foreignKey({
      columns: [t.sourceTemplateId],
      foreignColumns: [t.id],
      name: "documents_source_template_fk",
    }).onDelete("set null"),
  ],
);

export interface PageInfo {
  /** Crop box in PDF user space. */
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    fileKey: text("file_key").notNull(),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    pageCount: integer("page_count").notNull(),
    pages: jsonb("pages").$type<PageInfo[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("document_versions_doc_version_key").on(t.documentId, t.version),
    index("document_versions_file_key_idx").on(t.fileKey),
  ],
);

export const documentParties = pgTable(
  "document_parties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    name: text("name").notNull().default(""),
    email: text("email"),
    role: text("role").notNull(),
    color: text("color").notNull(),
    signingOrder: integer("signing_order").notNull(),
    required: boolean("required").notNull().default(true),
    verification: verificationMethod("verification").notNull().default("none"),
    status: partyStatus("status").notNull().default("waiting"),
    verifiedAt: ts("verified_at"),
    consentAt: ts("consent_at"),
    consentText: text("consent_text"),
    signedAt: ts("signed_at"),
    declinedAt: ts("declined_at"),
    declineReason: text("decline_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("document_parties_document_idx").on(t.documentId, t.signingOrder),
    // Target of the composite FK that pins a field to a party of the same document.
    unique("document_parties_id_document_key").on(t.id, t.documentId),
  ],
);

export const documentFields = pgTable(
  "document_fields",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id").notNull(),
    partyId: uuid("party_id").notNull(),
    pageNumber: integer("page_number").notNull(),
    fieldType: fieldType("field_type").notNull(),
    label: text("label").notNull().default(""),
    // Fractions (0..1) of the displayed page, origin top-left. See lib/coordinates.ts.
    x: doublePrecision("x").notNull(),
    y: doublePrecision("y").notNull(),
    width: doublePrecision("width").notNull(),
    height: doublePrecision("height").notNull(),
    required: boolean("required").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    configuration: jsonb("configuration").$type<FieldConfig>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.partyId, t.documentId],
      foreignColumns: [documentParties.id, documentParties.documentId],
      name: "document_fields_party_document_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.documentId],
      foreignColumns: [documents.id],
      name: "document_fields_document_fk",
    }).onDelete("cascade"),
    index("document_fields_document_idx").on(t.documentId, t.pageNumber),
    index("document_fields_party_idx").on(t.partyId),
    unique("document_fields_id_party_key").on(t.id, t.partyId),
    check(
      "document_fields_bounds",
      sql`${t.x} >= 0 and ${t.y} >= 0 and ${t.width} > 0 and ${t.height} > 0
          and ${t.x} + ${t.width} <= 1.000001 and ${t.y} + ${t.height} <= 1.000001`,
    ),
    check("document_fields_page_positive", sql`${t.pageNumber} >= 1`),
  ],
);

export const fieldValues = pgTable(
  "field_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fieldId: uuid("field_id").notNull(),
    partyId: uuid("party_id").notNull(),
    value: jsonb("value").$type<unknown>(),
    submittedAt: ts("submitted_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("field_values_field_key").on(t.fieldId),
    // A value can only ever belong to the party that owns the field.
    foreignKey({
      columns: [t.fieldId, t.partyId],
      foreignColumns: [documentFields.id, documentFields.partyId],
      name: "field_values_field_party_fk",
    }).onDelete("cascade"),
    index("field_values_party_idx").on(t.partyId),
  ],
);

export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    partyId: uuid("party_id")
      .notNull()
      .references(() => documentParties.id, { onDelete: "cascade" }),
    kind: fileKind("kind").notNull(),
    fileKey: text("file_key").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("files_party_idx").on(t.partyId), index("files_document_idx").on(t.documentId)],
);

export const signingInvitations = pgTable(
  "signing_invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    partyId: uuid("party_id")
      .notNull()
      .references(() => documentParties.id, { onDelete: "cascade" }),
    /** SHA-256 of the token, used to look a link up. */
    tokenHash: text("token_hash").notNull().unique(),
    /**
     * The token, encrypted so its owner can copy the link again. Cleared when the link is
     * revoked, and null for links created before this column existed.
     */
    tokenEncrypted: text("token_encrypted"),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    firstOpenedAt: ts("first_opened_at"),
    createdAt: createdAt(),
  },
  (t) => [
    // At most one live link per party: regenerating atomically replaces the old one.
    uniqueIndex("signing_invitations_one_active")
      .on(t.partyId)
      .where(sql`${t.revokedAt} is null`),
    index("signing_invitations_document_idx").on(t.documentId),
  ],
);

/** Created once a party passes OTP verification; identified by an HttpOnly cookie. */
export const signingSessions = pgTable(
  "signing_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    partyId: uuid("party_id")
      .notNull()
      .references(() => documentParties.id, { onDelete: "cascade" }),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => signingInvitations.id, { onDelete: "cascade" }),
    sessionHash: text("session_hash").notNull().unique(),
    expiresAt: ts("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("signing_sessions_party_idx").on(t.partyId)],
);

export const verificationCodes = pgTable(
  "verification_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    partyId: uuid("party_id")
      .notNull()
      .references(() => documentParties.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: ts("expires_at").notNull(),
    consumedAt: ts("consumed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("verification_codes_party_idx").on(t.partyId, t.createdAt)],
);

/** One row per applied signature or initials field, the evidentiary record. */
export const signatureRecords = pgTable(
  "signature_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    partyId: uuid("party_id")
      .notNull()
      .references(() => documentParties.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => documentFields.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    documentVersion: integer("document_version").notNull(),
    documentSha256: text("document_sha256").notNull(),
    assuranceLevel: text("assurance_level").notNull(),
    consentText: text("consent_text").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    signedAt: ts("signed_at").notNull(),
  },
  (t) => [unique("signature_records_field_key").on(t.fieldId)],
);

export const completionCertificates = pgTable("completion_certificates", {
  id: uuid("id").primaryKey().defaultRandom(),
  documentId: uuid("document_id")
    .notNull()
    .unique()
    .references(() => documents.id, { onDelete: "cascade" }),
  originalSha256: text("original_sha256").notNull(),
  signedContentSha256: text("signed_content_sha256").notNull(),
  finalSha256: text("final_sha256").notNull(),
  certificatePageCount: integer("certificate_page_count").notNull(),
  createdAt: createdAt(),
});

/** Append-only: a database trigger rejects UPDATE and DELETE (see migrations). */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Insertion order. Events in one transaction can otherwise share a timestamp. */
    sequence: bigserial("sequence", { mode: "number" }).notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "restrict" }),
    partyId: uuid("party_id"),
    actorUserId: uuid("actor_user_id"),
    eventType: text("event_type").notNull(),
    // clock_timestamp(): the actual moment, where now() would be the transaction's start.
    timestamp: timestamp("timestamp", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("audit_events_document_idx").on(t.documentId, t.sequence)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    status: jobStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: ts("available_at").notNull().defaultNow(),
    lockedUntil: ts("locked_until"),
    lastError: text("last_error"),
    completedAt: ts("completed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("jobs_type_document_key").on(t.type, t.documentId),
    index("jobs_claim_idx").on(t.status, t.availableAt),
  ],
);

/** Transactional outbox. Never stores raw invitation tokens: they are minted at send time. */
export const emailDeliveries = pgTable(
  "email_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    kind: text("kind").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    partyId: uuid("party_id").references(() => documentParties.id, { onDelete: "cascade" }),
    toEmail: text("to_email").notNull(),
    status: emailStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: ts("available_at").notNull().defaultNow(),
    lockedUntil: ts("locked_until"),
    providerId: text("provider_id"),
    lastError: text("last_error"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("email_deliveries_claim_idx").on(t.status, t.availableAt),
    index("email_deliveries_party_idx").on(t.partyId),
  ],
);

/** Fixed-window counters, kept in Postgres so limits hold across serverless instances. */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: ts("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limits_window_idx").on(t.windowStart),
  ],
);

export const documentsRelations = relations(documents, ({ one, many }) => ({
  owner: one(users, { fields: [documents.ownerId], references: [users.id] }),
  parties: many(documentParties),
  fields: many(documentFields),
  versions: many(documentVersions),
}));
export const documentPartiesRelations = relations(documentParties, ({ one }) => ({
  document: one(documents, {
    fields: [documentParties.documentId],
    references: [documents.id],
  }),
}));
export const documentFieldsRelations = relations(documentFields, ({ one }) => ({
  document: one(documents, {
    fields: [documentFields.documentId],
    references: [documents.id],
  }),
}));
export const documentVersionsRelations = relations(documentVersions, ({ one }) => ({
  document: one(documents, {
    fields: [documentVersions.documentId],
    references: [documents.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type Party = typeof documentParties.$inferSelect;
export type Field = typeof documentFields.$inferSelect;
export type FieldValue = typeof fieldValues.$inferSelect;
export type Invitation = typeof signingInvitations.$inferSelect;
export type DocumentStatus = (typeof documentStatus.enumValues)[number];
export type PartyStatus = (typeof partyStatus.enumValues)[number];
export type FieldType = (typeof fieldType.enumValues)[number];
