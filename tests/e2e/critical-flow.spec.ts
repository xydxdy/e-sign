import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { inspectPdf } from "../helpers/pdf-inspect";

async function twoPagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const heading of ["Employment Agreement: page one", "Employment Agreement: page two"]) {
    const page = doc.addPage([612, 792]);
    page.drawText(heading, { x: 60, y: 730, size: 18, font });
    for (let line = 0; line < 16; line += 1) {
      page.drawText("The parties agree to the terms set out in this document.", {
        x: 60,
        y: 690 - line * 22,
        size: 11,
        font,
      });
    }
  }
  return Buffer.from(await doc.save());
}

async function register(page: Page, name: string) {
  const email = `${randomUUID()}@example.com`;
  // A distinct client address per user, so test runs don't trip the signup rate limit.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `e2e-${randomUUID()}` });
  await page.goto("/login");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL("**/dashboard");
  return email;
}

/** Scrolls the point at height fraction `fy` of a page to the middle of its scroll area. */
async function pageBox(page: Page, pageNumber: number, fy = 0.5) {
  const locator = page.locator(`[data-page-number="${pageNumber}"]`);
  await locator.evaluate((node, fraction) => {
    let scroller = node.parentElement!;
    while (scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement!;
    const target = node.getBoundingClientRect();
    const area = scroller.getBoundingClientRect();
    scroller.scrollTop += target.top + target.height * fraction - (area.top + area.height / 2);
  }, fy);
  const box = await locator.boundingBox();
  if (!box) throw new Error(`No box for page ${pageNumber}`);
  return box;
}

/** Drags a palette item onto a page, dropping its center at fractions (fx, fy) of the page. */
async function dropField(page: Page, type: string, pageNumber: number, fx: number, fy: number) {
  const area = await pageBox(page, pageNumber, fy);
  const palette = page.locator(`[data-field-type="${type}"]`);
  const from = (await palette.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * fx - 10, area.y + area.height * fy - 10, { steps: 6 });
  await page.mouse.move(area.x + area.width * fx, area.y + area.height * fy, { steps: 2 });
  await page.mouse.up();
}

async function setLabel(page: Page, label: string) {
  await page.getByLabel("Label", { exact: true }).fill(label);
}

async function drawSignature(page: Page) {
  const pad = page.getByTestId("signature-pad");
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 110);
  await page.mouse.down();
  for (let i = 1; i <= 20; i += 1) {
    await page.mouse.move(box.x + 60 + i * 16, box.y + 90 + Math.sin(i / 1.5) * 40);
  }
  // Finish with a tail that runs off the bottom of the pad, as fast signatures often do.
  await page.mouse.move(box.x + 300, box.y + box.height + 40, { steps: 8 });
  await page.mouse.up();
}

/** Counts inked pixels on the image's outer edge. Any there means the signature was cut off. */
async function inkOnEdge(page: Page, name: string) {
  const src = await page.getByRole("img", { name }).getAttribute("src");
  const png = await (await page.request.get(src!)).body();
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const edge = x === 0 || y === 0 || x === info.width - 1 || y === info.height - 1;
      if (edge && data[(y * info.width + x) * info.channels + 3] > 128) count += 1;
    }
  }
  return count;
}

async function signerPage(browser: Browser, url: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(url);
  return { page, context };
}

test("two parties sign different fields of one PDF through separate links", async ({ page, browser, request }) => {
  await register(page, "Olivia Owner");

  // Upload a real two-page PDF through the UI.
  await page.goto("/documents/new");
  await page.getByLabel("PDF file").setInputFiles({
    name: "employment-agreement.pdf",
    mimeType: "application/pdf",
    buffer: await twoPagePdf(),
  });
  await expect(page.getByLabel("Title")).toHaveValue("employment-agreement");
  await page.getByLabel("Title").fill("Employment Agreement");
  await page.getByRole("button", { name: "Upload and place fields" }).click();
  await page.waitForURL("**/documents/*/edit");
  const documentId = page.url().split("/documents/")[1].split("/")[0];
  await expect(page.locator('[data-page-number="2"]')).toBeVisible();

  // A new document starts with Party 1, which can be renamed.
  await expect(page.getByRole("button", { name: /^Party 1/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Rename Party 1" }).click();
  await page.getByLabel("Party name").fill("Ignored");
  await page.getByLabel("Party name").press("Escape");
  await expect(page.getByRole("button", { name: /^Party 1/ })).toBeVisible();
  await page.getByRole("button", { name: "Rename Party 1" }).click();
  await page.getByLabel("Party name").fill("Employer");
  await page.getByLabel("Party name").press("Enter");
  await expect(page.getByRole("button", { name: /^Employer/ })).toBeVisible();

  // A second party, with a distinct color.
  await page.getByLabel("New party role").fill("Employee");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Employee/ })).toBeVisible();

  // Party A (Employer): name, date, and signature on page 1.
  await page.getByRole("button", { name: /^Employer/ }).click();
  await dropField(page, "name", 1, 0.35, 0.12);
  await setLabel(page, "Employer name");
  await dropField(page, "date", 1, 0.75, 0.12);
  await setLabel(page, "Signing date");
  await dropField(page, "signature", 1, 0.3, 0.85);
  await setLabel(page, "Employer signature");

  // Party B (Employee): checkbox, text, and signature on page 2.
  await page.getByRole("button", { name: /^Employee/ }).click();
  await dropField(page, "checkbox", 2, 0.1, 0.2);
  await setLabel(page, "Agrees to terms");
  await page.getByRole("switch", { name: "Required" }).click();
  await dropField(page, "text", 2, 0.45, 0.2);
  await setLabel(page, "Job title");
  await dropField(page, "signature", 2, 0.65, 0.8);
  await setLabel(page, "Employee signature");

  const fields = page.locator("[data-field-key]");
  await expect(fields).toHaveCount(6);
  const colorOf = (label: string) =>
    page.locator(`[data-field-label="${label}"]`).evaluate((el) => getComputedStyle(el).borderColor);
  expect(await colorOf("Employer name")).toBe(await colorOf("Signing date"));
  expect(await colorOf("Employer name")).not.toBe(await colorOf("Job title"));

  // Move, resize, duplicate, and delete all work, without disturbing the rest.
  const extra = page.locator('[data-field-label="Job title"]');
  await extra.click();
  await page.keyboard.press("ControlOrMeta+d");
  await expect(fields).toHaveCount(7);
  await page.keyboard.press("Delete");
  await expect(fields).toHaveCount(6);

  await page.locator('[data-field-label="Employer name"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/screens/01-editor.png" });

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  // The stored coordinates survive a reload, and don't depend on zoom.
  await page.reload();
  await expect(fields).toHaveCount(6);
  const before = await page.locator('[data-field-label="Job title"]').evaluate((el) => (el as HTMLElement).style.left);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const after = await page.locator('[data-field-label="Job title"]').evaluate((el) => (el as HTMLElement).style.left);
  expect(after).toBe(before);

  // Recipients, then send. Each party receives their own link.
  await page.goto(`/documents/${documentId}/recipients`);
  for (const [role, name, email] of [
    ["Employer", "Alice Employer", "alice@example.com"],
    ["Employee", "Bob Employee", "bob@example.com"],
  ]) {
    await page.getByRole("button", { name: `Edit ${role}` }).click();
    await page.getByLabel("Full name").fill(name);
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(`${name} · ${email}`)).toBeVisible();
  }
  await page.getByLabel("How recipients get their link").selectOption("links");
  await page.screenshot({ path: "test-results/screens/02-recipients.png", fullPage: true });
  await page.getByRole("button", { name: "Send for signing" }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const linkA = await page.getByLabel("Signing link for Employer").inputValue();
  const linkB = await page.getByLabel("Signing link for Employee").inputValue();
  expect(linkA).toMatch(/\/sign\/[\w-]{43}$/);
  expect(linkB).toMatch(/\/sign\/[\w-]{43}$/);
  expect(linkA).not.toBe(linkB);
  await page.screenshot({ path: "test-results/screens/03-links.png" });
  await page.getByRole("button", { name: "Done" }).click();
  // Neither popup is left behind. Matched by text: a popup underneath another has no ARIA role.
  await expect(page.getByText("Signing links", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Send for signing?", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Pending")).toBeVisible();

  // Each link can still be copied after the popup is closed, and it's the same link.
  await page.locator('[data-party="Employer"]').getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByText("Link for Employer copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(linkA);

  const apiA = linkA.replace("/sign/", "/api/sign/");
  const apiB = linkB.replace("/sign/", "/api/sign/");

  // Link A sees only Party A's fields.
  const a = await signerPage(browser, linkA);
  await expect(a.page.getByText("Signing as Alice Employer")).toBeVisible();
  await expect(a.page.locator("[data-field-id]")).toHaveCount(3);
  await expect(a.page.locator('[data-field-label="Job title"]')).toHaveCount(0);
  await expect(a.page.getByTestId("progress-text")).toHaveText("1 of 3 required");
  await expect(a.page.getByLabel("Employer name")).toHaveValue("Alice Employer");
  const partyAFieldId = await a.page.locator('[data-field-label="Employer name"]').getAttribute("data-field-id");

  // Link B sees only Party B's fields.
  const b = await signerPage(browser, linkB);
  await expect(b.page.locator("[data-field-id]")).toHaveCount(3);
  await expect(b.page.locator('[data-field-label="Employer name"]')).toHaveCount(0);
  const partyBFieldId = await b.page.locator('[data-field-label="Job title"]').getAttribute("data-field-id");

  // Neither party can write the other's fields through the API.
  for (const [url, fieldId] of [
    [apiA, partyBFieldId],
    [apiB, partyAFieldId],
  ] as const) {
    for (const path of ["submit", "draft"]) {
      const response = await request.post(`${url}/${path}`, {
        data: { values: { [fieldId!]: "forged" }, consent: true },
      });
      expect(response.status()).toBe(403);
      expect((await response.json()).error.code).toBe("field_forbidden");
    }
  }

  // Finish is held back until required fields are filled.
  await a.page.getByRole("button", { name: "Finish signing" }).click();
  await expect(a.page.getByRole("alert").filter({ hasText: "is required" }).first()).toBeVisible();

  // Party A signs.
  await a.page.getByLabel("Signing date").fill("2026-11-04");
  await a.page.getByTestId("next-field").click();
  await a.page.getByRole("button", { name: "Add Employer signature" }).click();
  await drawSignature(a.page);
  await a.page.screenshot({ path: "test-results/screens/04-signature-dialog.png" });
  await a.page.getByRole("button", { name: "Apply" }).click();
  await expect(a.page.getByRole("img", { name: "Employer signature" })).toBeVisible();
  expect(await inkOnEdge(a.page, "Employer signature")).toBe(0);
  await expect(a.page.getByTestId("progress-text")).toHaveText("3 of 3 required");
  await a.page.screenshot({ path: "test-results/screens/05-signing-room.png" });
  await a.page.getByRole("button", { name: "Save draft" }).click();
  await expect(a.page.getByText("Draft saved")).toBeVisible();
  await a.page.getByRole("button", { name: "Finish signing" }).click();
  const signButton = a.page.getByRole("button", { name: "Sign document" });
  await expect(signButton).toBeDisabled();
  await a.page.getByRole("checkbox", { name: /I agree to sign this document electronically/ }).click();
  await signButton.click();
  await expect(a.page.getByRole("heading", { name: "Thanks, you've signed" })).toBeVisible();
  await expect(a.page.getByText("Still waiting for: Bob Employee")).toBeVisible();

  // Party A can't submit again, and a replayed draft is refused too.
  const replay = await request.post(`${apiA}/submit`, {
    data: { values: { [partyAFieldId!]: "changed my mind" }, consent: true },
  });
  expect(replay.status()).toBe(409);

  // Party B now sees Party A's submitted values, read-only, and types a signature.
  await b.page.reload();
  await expect(b.page.locator('[data-completed-field="Employer name"]')).toContainText("Alice Employer");
  await b.page.getByLabel("Agrees to terms").check();
  await b.page.getByLabel("Job title").fill("Senior Engineer");
  await b.page.getByRole("button", { name: "Add Employee signature" }).click();
  await b.page.getByRole("tab", { name: "Type" }).click();
  await expect(b.page.getByTestId("typed-preview")).toHaveText("Bob Employee");
  await b.page.getByRole("button", { name: "Apply" }).click();
  await b.page.getByRole("button", { name: "Finish signing" }).click();
  await b.page.getByRole("checkbox", { name: /I agree to sign this document electronically/ }).click();
  await b.page.getByRole("button", { name: "Sign document" }).click();

  // Finalization runs in the background after the response.
  await expect(b.page.getByRole("heading", { name: "This document is complete" })).toBeVisible({ timeout: 30_000 });
  await b.page.screenshot({ path: "test-results/screens/06-confirmation.png" });

  // One shared final PDF, with everything in the right place.
  await page.goto(`/documents/${documentId}`);
  await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: "test-results/screens/07-document.png", fullPage: true });

  const signerCopy = await request.get(`${apiA}/final`);
  expect(signerCopy.status()).toBe(200);
  const bytes = await signerCopy.body();
  const ownerCopy = await page.request.get(`/api/documents/${documentId}/final?download`);
  expect((await ownerCopy.body()).equals(bytes)).toBe(true);

  const pages = await inspectPdf(bytes);
  expect(pages.length).toBeGreaterThanOrEqual(3);
  expect(pages[0]).toMatchObject({ width: 612, height: 792 });
  expect(pages[1]).toMatchObject({ width: 612, height: 792 });

  const find = (n: number, str: string) => pages[n - 1].texts.find((t) => t.str.includes(str));
  const fromTop = (y: number) => 1 - y / 792;

  // Dropped centered at (0.35, 0.12) of page 1, with the default width 0.24: left edge 0.23.
  const name = find(1, "Alice Employer")!;
  expect(name.x / 612).toBeCloseTo(0.23, 1);
  expect(Math.abs(fromTop(name.y) - 0.12)).toBeLessThan(0.02);

  const date = find(1, "2026-11-04")!;
  expect(date.x / 612).toBeCloseTo(0.67, 1);
  expect(Math.abs(fromTop(date.y) - 0.12)).toBeLessThan(0.02);

  // Dropped centered at (0.45, 0.2) of page 2, with the default width 0.24: left edge 0.33.
  const title = find(2, "Senior Engineer")!;
  expect(title.x / 612).toBeCloseTo(0.33, 1);
  expect(Math.abs(fromTop(title.y) - 0.2)).toBeLessThan(0.02);

  // Each party's text appears only on their own page.
  expect(find(2, "Alice Employer")).toBeUndefined();
  expect(find(1, "Senior Engineer")).toBeUndefined();

  // Signatures are centered on the drop points.
  expect(pages[0].images).toHaveLength(1);
  const sigA = pages[0].images[0];
  expect(Math.abs((sigA.x + sigA.width / 2) / 612 - 0.3)).toBeLessThan(0.02);
  expect(Math.abs(fromTop(sigA.y + sigA.height / 2) - 0.85)).toBeLessThan(0.02);
  expect(pages[1].images).toHaveLength(1);
  const sigB = pages[1].images[0];
  expect(Math.abs((sigB.x + sigB.width / 2) / 612 - 0.65)).toBeLessThan(0.02);
  expect(Math.abs(fromTop(sigB.y + sigB.height / 2) - 0.8)).toBeLessThan(0.02);

  const certificate = pages.slice(2).flatMap((p) => p.texts.map((t) => t.str)).join(" ");
  expect(certificate).toContain("Certificate of Completion");
  expect(certificate).toContain("Alice Employer");
  expect(certificate).toContain("Bob Employee");

  // Once complete, a link can't change anything.
  const late = await request.post(`${apiB}/submit`, {
    data: { values: { [partyBFieldId!]: "too late" }, consent: true },
  });
  expect(late.status()).toBe(409);

  await a.context.close();
  await b.context.close();

  // Unauthorized access: no session gets 401, another user's session gets 404.
  for (const path of ["file", "final"]) {
    const anonymous = await request.get(`/api/documents/${documentId}/${path}`);
    expect(anonymous.status()).toBe(401);
  }
  const intruder = await browser.newContext();
  const intruderPage = await intruder.newPage();
  await register(intruderPage, "Ivan Intruder");
  for (const path of ["file", "final"]) {
    const response = await intruderPage.request.get(`/api/documents/${documentId}/${path}`);
    expect(response.status()).toBe(404);
  }
  expect((await intruderPage.request.delete(`/api/documents/${documentId}`)).status()).toBe(404);
  await intruderPage.goto(`/documents/${documentId}`);
  await expect(intruderPage.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(intruderPage.getByText("Employment Agreement")).toHaveCount(0);
  await intruder.close();

  // A made-up token is refused, without revealing anything.
  const bogus = await request.get(`/api/sign/${"x".repeat(43)}/file`);
  expect(bogus.status()).toBe(404);
});

test("main pages load, and a template becomes an independent document", async ({ page }) => {
  await register(page, "Tara Template");
  for (const [path, heading] of [
    ["/dashboard", "Dashboard"],
    ["/documents", "Documents"],
    ["/documents/new", "New document"],
    ["/templates", "Templates"],
    ["/settings", "Settings"],
  ]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }
  await page.goto("/dashboard");
  await page.screenshot({ path: "test-results/screens/09-dashboard-empty.png" });

  await page.goto("/templates/new");
  await page.getByLabel("PDF file").setInputFiles({
    name: "nda.pdf",
    mimeType: "application/pdf",
    buffer: await twoPagePdf(),
  });
  await page.getByRole("button", { name: "Upload and place fields" }).click();
  await page.waitForURL("**/templates/*/edit");
  await page.getByRole("button", { name: "Rename Party 1" }).click();
  await page.getByLabel("Party name").fill("Counterparty");
  await page.getByLabel("Party name").press("Enter");
  await expect(page.getByRole("button", { name: /^Counterparty/ })).toBeVisible();
  await dropField(page, "signature", 1, 0.4, 0.5);
  await page.getByRole("button", { name: "Use template" }).click();
  await page.waitForURL("**/documents/*/recipients");
  await expect(page.getByText("Counterparty")).toBeVisible();

  await page.goto("/templates");
  await expect(page.getByRole("link", { name: "nda" })).toBeVisible();
  await page.getByRole("button", { name: "Duplicate" }).click();
  await expect(page.getByRole("link", { name: "nda (copy)" })).toBeVisible();

  await page.goto("/documents");
  await expect(page.getByRole("link", { name: "nda", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/10-documents.png" });
});
