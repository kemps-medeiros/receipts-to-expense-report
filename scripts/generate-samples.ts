// Renders the 30 ground-truth documents to data/samples/ with Playwright (Chromium):
// receipts become PNG (narrow point-of-sale layout), invoices become Letter PDF.
// Deterministic: the HTML comes from a fixed seed (scripts/lib/templates.ts) and the
// PDF timestamps are pinned, so two runs give byte-identical files (DT-08).
//   npm run generate:samples
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { renderHtml, type GroundTruth } from "./lib/templates.ts";

const gt = JSON.parse(readFileSync(new URL("../data/ground-truth.json", import.meta.url), "utf8")) as GroundTruth;
const outDir = new URL("../data/samples/", import.meta.url);

// Chromium stamps /CreationDate and /ModDate with the current time. Replace the
// digits in place (same byte length, so the xref offsets stay valid).
const PINNED = "20270101000000";
function pinPdfDates(pdf: Buffer): Buffer {
  const text = pdf.toString("latin1").replace(/\/(CreationDate|ModDate) \(D:(\d{14})/g, (_, key: string) => `/${key} (D:${PINNED}`);
  return Buffer.from(text, "latin1");
}

const MAGIC = { png: Buffer.from([0x89, 0x50, 0x4e, 0x47]), pdf: Buffer.from("%PDF") };

mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (/\.(png|pdf)$/.test(f)) rmSync(new URL(f, outDir));

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 348, height: 800 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  for (const doc of gt.documents) {
    const ext = doc.file.split(".").pop();
    if (ext !== doc.format) throw new Error(`${doc.id}: file ${doc.file} does not match format ${doc.format}`);
    await page.setContent(renderHtml(doc, gt), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);

    const bytes =
      doc.format === "png"
        ? await page.locator(".receipt").screenshot({ animations: "disabled", caret: "hide" })
        : pinPdfDates(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
    if (!bytes.subarray(0, 4).equals(MAGIC[doc.format])) throw new Error(`${doc.id}: output is not a ${doc.format}`);
    writeFileSync(new URL(doc.file, outDir), bytes);
    console.log(`${doc.id}  ${doc.format}  ${doc.template.padEnd(20)} ${String(bytes.length).padStart(7)} B`);
  }
} finally {
  await browser.close();
}
console.log(`${gt.documents.length} files in ${outDir.pathname}`);
