// Validates data/ground-truth.json and prints a summary.
// Usage: npm run check:ground-truth   (exit code 1 on any problem)
import { readFileSync } from "node:fs";

type Fields = {
  date: string;
  merchant: string;
  category: string;
  subtotal: string;
  tax: string | null;
  total: string;
  payment_method: string | null;
  document_number: string;
};
type HardCase = { kind: string; behavior: string; note?: string; duplicate_of?: string };
type Doc = {
  id: string;
  file: string;
  trip: string;
  type: "receipt" | "invoice";
  format: "png" | "pdf";
  template: string;
  fields: Fields;
  expected: { route: "expense_report" | "review"; reasons: string[]; low_score_fields: string[] };
  hard_case: HardCase | null;
  render?: { faded_total?: boolean; legal_name?: string; show_tax_line?: boolean };
};
type Trip = { trip_code: string; destination: string; start_date: string; end_date: string };
type GroundTruth = { categories: string[]; trips: Trip[]; documents: Doc[] };

const FIELD_NAMES = ["date", "merchant", "category", "subtotal", "tax", "total", "payment_method", "document_number"];
// PRD §8: the 6 hard cases and their expected behavior.
const HARD_CASES: Record<string, string> = {
  sum_mismatch: 'Goes to review, reason "subtotal + tax ≠ total"',
  tax_missing: "Field tax empty with low score; goes to review",
  date_outside_trip: 'Date read correctly, but goes to review, reason "date outside trip"',
  faded_total: "Low score on total; goes to review",
  ambiguous_merchant: "Low score on merchant; goes to review",
  duplicate: 'The second one goes to review, reason "possible duplicate"',
};

const path = new URL("../data/ground-truth.json", import.meta.url);
const gt = JSON.parse(readFileSync(path, "utf8")) as GroundTruth;
const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);

const MONEY = /^\d+\.\d{2}$/;
const cents = (v: string | null) => (v === null ? 0 : Math.round(Number(v) * 100));
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const trips = new Map(gt.trips.map((t) => [t.trip_code, t]));
const byId = new Map(gt.documents.map((d) => [d.id, d]));

if (gt.documents.length !== 30) fail(`expected 30 documents, found ${gt.documents.length}`);
if (byId.size !== gt.documents.length) fail("duplicate document ids");
if (new Set(gt.documents.map((d) => d.file)).size !== gt.documents.length) fail("duplicate file names");

const rows: string[][] = [];
for (const [i, d] of gt.documents.entries()) {
  const f = d.fields;
  const trip = trips.get(d.trip);
  const kind = d.hard_case?.kind;
  if (!trip) fail(`${d.id}: unknown trip ${d.trip}`);

  // 8 fields, no more, no less
  const keys = Object.keys(f);
  if (keys.length !== 8 || !FIELD_NAMES.every((k) => keys.includes(k))) fail(`${d.id}: fields are ${keys.join(",")}`);

  // type/format/file coherence
  const fmt = d.type === "receipt" ? "png" : "pdf";
  if (d.format !== fmt || d.file !== `${d.id}.${fmt}` || !d.template.startsWith(d.type)) fail(`${d.id}: type/format/file/template mismatch`);

  // formats
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) fail(`${d.id}: date not ISO`);
  if (!gt.categories.includes(f.category)) fail(`${d.id}: unknown category ${f.category}`);
  for (const k of ["subtotal", "total"] as const) if (!MONEY.test(f[k])) fail(`${d.id}: ${k} not a 2-decimal amount`);
  if (f.tax !== null && !MONEY.test(f.tax)) fail(`${d.id}: tax not a 2-decimal amount`);
  if (!f.merchant || !f.document_number) fail(`${d.id}: merchant or document_number empty`);
  if (f.payment_method !== null && /\d{5,}/.test(f.payment_method.replace(/\*/g, ""))) fail(`${d.id}: card number not masked`);

  // sum: closes everywhere except sum_mismatch, which must not close
  const closes = cents(f.subtotal) + cents(f.tax) === cents(f.total);
  if (kind === "sum_mismatch" ? closes : !closes) fail(`${d.id}: sum ${closes ? "closes" : "does not close"}`);

  // date inside the trip, except date_outside_trip (end + 2 days)
  if (trip) {
    const inside = f.date >= trip.start_date && f.date <= trip.end_date;
    if (kind === "date_outside_trip" ? f.date !== addDays(trip.end_date, 2) : !inside) fail(`${d.id}: date ${f.date} vs trip ${trip.start_date}..${trip.end_date}`);
  }

  // tax is null only in tax_missing
  if ((kind === "tax_missing") !== (f.tax === null)) fail(`${d.id}: tax null only in tax_missing`);

  // expected behavior
  const e = d.expected;
  if (!kind && (e.route !== "expense_report" || e.reasons.length || e.low_score_fields.length)) fail(`${d.id}: regular doc must go straight to expense_report`);
  if (kind) {
    if (e.route !== "review") fail(`${d.id}: hard case must go to review`);
    if (d.hard_case?.behavior !== HARD_CASES[kind]) fail(`${d.id}: behavior differs from PRD §8 for ${kind}`);
  }
  if (kind === "sum_mismatch" && e.reasons.join() !== "subtotal + tax ≠ total") fail(`${d.id}: reason`);
  if (kind === "date_outside_trip" && e.reasons.join() !== "date outside trip") fail(`${d.id}: reason`);
  if (kind === "duplicate" && e.reasons.join() !== "possible duplicate") fail(`${d.id}: reason`);
  if (kind === "tax_missing" && (e.low_score_fields.join() !== "tax" || d.render?.show_tax_line !== false)) fail(`${d.id}: tax_missing setup`);
  if (kind === "faded_total" && (e.low_score_fields.join() !== "total" || d.render?.faded_total !== true)) fail(`${d.id}: faded_total setup`);
  if (kind === "ambiguous_merchant" && (e.low_score_fields.join() !== "merchant" || !d.render?.legal_name || d.render.legal_name === f.merchant)) fail(`${d.id}: ambiguous_merchant setup`);
  if (kind === "duplicate") {
    const orig = byId.get(d.hard_case?.duplicate_of ?? "");
    const origIdx = orig ? gt.documents.indexOf(orig) : -1;
    if (!orig || origIdx >= i || orig.trip !== d.trip || orig.template !== d.template || JSON.stringify(orig.fields) !== JSON.stringify(f) || orig.hard_case)
      fail(`${d.id}: duplicate must repeat an earlier regular document of the same trip`);
  }

  rows.push([d.id, d.trip, d.format, d.template, f.date, f.merchant, f.category, f.subtotal, f.tax ?? "—", f.total, f.payment_method ?? "—", f.document_number, closes ? "yes" : "NO", kind ?? ""]);
}

// each hard case exactly once
const kinds = gt.documents.flatMap((d) => (d.hard_case ? [d.hard_case.kind] : []));
for (const k of Object.keys(HARD_CASES)) if (kinds.filter((x) => x === k).length !== 1) fail(`hard case ${k} must appear exactly once`);
if (kinds.length !== 6) fail(`expected 6 hard cases, found ${kinds.length}`);

// print
const header = ["id", "trip", "fmt", "template", "date", "merchant", "category", "subtotal", "tax", "total", "payment", "doc #", "sum ok", "hard case"];
const widths = header.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c].length)));
const line = (r: string[]) => r.map((v, c) => v.padEnd(widths[c])).join("  ");
console.log(line(header));
for (const r of rows) console.log(line(r));

const count = (fmt: string) => gt.documents.filter((d) => d.format === fmt).length;
console.log(`\nDocuments: ${gt.documents.length} · PNG (receipts): ${count("png")} · PDF (invoices): ${count("pdf")} · trips: ${gt.trips.map((t) => `${t.trip_code} ${t.destination} ${t.start_date}..${t.end_date}`).join(" | ")}`);
console.log(`Fields per document: ${[...new Set(gt.documents.map((d) => Object.keys(d.fields).length))].join(",")} · sum closes: ${rows.filter((r) => r[12] === "yes").length}/30`);
console.log("\nHard cases (PRD §8):");
for (const d of gt.documents.filter((x) => x.hard_case)) {
  const h = d.hard_case!;
  console.log(`  ${d.id}  ${h.kind.padEnd(18)}  ${h.behavior}${h.duplicate_of ? ` (of ${h.duplicate_of})` : ""}`);
}

if (errors.length) {
  console.error(`\nFAIL: ${errors.length} problem(s)`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log("\nOK: ground truth is consistent.");
