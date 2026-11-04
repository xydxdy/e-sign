import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { Pool } from "pg";

const PHONE = { width: 390, height: 844 };

test("a signer on a phone-sized screen can complete the flow", async ({ browser, page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const email = `${randomUUID()}@example.com`;
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `e2e-${randomUUID()}` });
  await page.goto("/login");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Full name").fill("Mobile Owner");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL("**/dashboard");

  const created = await page.request.post("/api/documents", {
    multipart: {
      title: "Phone test",
      file: { name: "phone.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) },
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const party = await page.request.post(`/api/documents/${id}/parties`, {
    data: { role: "Signer", name: "Mina Mobile", email: "mina@example.com", verification: "none" },
  });
  const partyId = (await party.json()).party.id;
  const base = { partyId, pageNumber: 1, required: true, configuration: {} };
  const saved = await page.request.put(`/api/documents/${id}/fields`, {
    data: {
      fields: [
        { ...base, fieldType: "name", label: "Name", x: 0.1, y: 0.1, width: 0.5, height: 0.04 },
        { ...base, fieldType: "signature", label: "Signature", x: 0.1, y: 0.3, width: 0.5, height: 0.1 },
      ],
    },
  });
  expect(saved.status()).toBe(200);
  const send = await page.request.post(`/api/documents/${id}/send`, { data: { mode: "links" } });
  const { links } = await send.json();

  const phone = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const signer = await phone.newPage();
  await signer.goto(links[0].url);
  await expect(signer.getByTestId("progress-text")).toHaveText("1 of 2 required");

  // No sideways page scroll, and the page fits the screen.
  const overflow = await signer.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const pageBox = (await signer.locator('[data-page-number="1"]').boundingBox())!;
  expect(pageBox.width).toBeLessThanOrEqual(PHONE.width);
  await signer.screenshot({ path: "test-results/screens/08-mobile.png" });

  await signer.getByRole("button", { name: "Add Signature" }).tap();
  await signer.getByRole("tab", { name: "Type" }).tap();
  await signer.getByRole("button", { name: "Apply" }).tap();
  await expect(signer.getByTestId("progress-text")).toHaveText("2 of 2 required");
  await signer.getByRole("button", { name: "Finish signing" }).tap();
  await signer.getByRole("checkbox", { name: /I agree to sign this document electronically/ }).tap();
  await signer.getByRole("button", { name: "Sign document" }).tap();
  await expect(signer.getByRole("heading", { name: "This document is complete" })).toBeVisible({ timeout: 30_000 });
  await phone.close();
});

test("sequential order and email verification hold over HTTP", async ({ page, browser, request }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `e2e-${randomUUID()}` });
  await page.goto("/login");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Full name").fill("Seq Owner");
  await page.getByLabel("Email").fill(`${randomUUID()}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL("**/dashboard");
  const created = await page.request.post("/api/documents", {
    multipart: {
      title: "Sequential",
      file: { name: "s.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) },
    },
  });
  const { id } = await created.json();
  await page.request.patch(`/api/documents/${id}`, { data: { signingMode: "sequential" } });
  const first = (await (await page.request.post(`/api/documents/${id}/parties`, {
    data: { role: "First", name: "Fay First" },
  })).json()).party;
  const second = (await (await page.request.post(`/api/documents/${id}/parties`, {
    data: { role: "Second", name: "Sam Second", email: "sam@example.com", verification: "email_otp" },
  })).json()).party;
  const shared = { pageNumber: 1, required: true, configuration: {}, fieldType: "text", width: 0.4, height: 0.04, x: 0.1 };
  const { fields } = await (await page.request.put(`/api/documents/${id}/fields`, {
    data: {
      fields: [
        { ...shared, partyId: first.id, label: "One", y: 0.1 },
        { ...shared, partyId: second.id, label: "Two", y: 0.2 },
      ],
    },
  })).json();
  const { links } = await (await page.request.post(`/api/documents/${id}/send`, { data: { mode: "links" } })).json();
  const [firstUrl, secondUrl] = links.map((l: { url: string }) => l.url.replace("/sign/", "/api/sign/"));

  // Before verification: no document, no access.
  expect((await request.get(`${secondUrl}/file`)).status()).toBe(403);
  const early = await request.post(`${secondUrl}/submit`, {
    data: { values: { [fields[1].id]: "x" }, consent: true },
  });
  expect(early.status()).toBe(403);
  expect((await early.json()).error.code).toBe("verification_required");

  const context = await browser.newContext();
  const secondSigner = await context.newPage();
  await secondSigner.goto(links[1].url);
  await expect(secondSigner.getByRole("heading", { name: "Verify your email" })).toBeVisible();
  await expect(secondSigner.getByText("sa•@example.com")).toBeVisible();
  await secondSigner.getByRole("button", { name: "Email me a code" }).click();
  await expect(secondSigner.getByLabel("6-digit code")).toBeVisible();

  // The real code only goes to the (logged) email, and only its hash is in the database.
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { rows } = await pool.query("select code_hash from verification_codes where party_id = $1", [second.id]);
  expect(rows).toHaveLength(1);
  expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
  await pool.end();

  await secondSigner.getByLabel("6-digit code").fill("000000");
  await secondSigner.getByRole("button", { name: "Continue" }).click();
  await expect(secondSigner.getByRole("alert")).toBeVisible();
  await context.close();

  // The first party signs without needing verification.
  const done = await request.post(`${firstUrl}/submit`, {
    data: { values: { [fields[0].id]: "signed" }, consent: true },
  });
  expect(done.status()).toBe(200);
  expect((await done.json()).documentComplete).toBe(false);
});
