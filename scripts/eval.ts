// Measures the extraction against the ground truth (DT-09, RF-13 to RF-15, PRD §2.2).
// Sends the 30 documents, one at a time and in ground-truth order, to the WF-4 webhook (which runs the same
// WF-2 as the e-mail path), with the trip and the documents already seen, then scores every field.
//
// Usage:
//   npm run eval                                   run the 30 documents, save eval/results/<date>-<model>.json
//   npm run eval -- --ground-truth <file>          score against another ground truth (e.g. a modified copy)
//   npm run eval -- --out <file>                   save the results somewhere else
//   npm run eval -- --rescore <results.json>       score a saved run again, without calling the webhook
//                                                  (saves only with --out)
// Needs n8n running with WF-2 and WF-4 published, and EVAL_WEBHOOK_TOKEN in .env (or in the environment).
// Exit code: 0 PASS, 1 FAIL, 2 could not run.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
const FIELDS = ["date", "merchant", "category", "subtotal", "tax", "total", "payment_method", "document_number"] as const;
type Field = (typeof FIELDS)[number];
const AMOUNTS: readonly Field[] = ["subtotal", "tax", "total"];

// D-09: the model passes with >= 90% of fields correct and 0 silent errors.
const MIN_ACCURACY = 0.9;
const MAX_SILENT = 0;

// DT-04: US$ per 1M tokens (input / output), price table checked in 11/2026.
// Haiku 5.5: price for prompts up to 100K tokens (every document here is far below that).
const PRICES_CHECKED = "2026-11";
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

type Trip = { trip_code: string; start_date: string; end_date: string };
type GtDoc = {
  id: string;
  file: string;
  trip: string;
  fields: Record<Field, string | null>;
  expected: { route: "expense_report" | "review"; reasons: string[]; low_score_fields: string[] };
  hard_case: { kind: string } | null;
};
type GroundTruth = { trips: Trip[]; documents: GtDoc[] };
type Usage = { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
// What WF-2 returns through WF-4 (see the Input node of workflows/process-document.json).
type Wf2Result = {
  file_name: string | null;
  model: string;
  stop_reason: string | null;
  fields: Record<Field, unknown>;
  scores: Record<Field, number>;
  low_score_fields: string[];
  reasons: string[];
  threshold: number;
  status: "expense" | "review";
  usage?: Usage;
  duration_ms?: number;
  failed?: boolean;
  effort?: string | null; // added by WF-4: the CLAUDE_EFFORT n8n really uses
};
type DocRun = {
  id: string;
  file: string;
  trip: string;
  http_status: number | null;
  round_trip_ms: number | null;
  error: string | null;
  response: Wf2Result | null;
};

function fail(message: string): never {
  console.error(`eval: ${message}`);
  process.exit(2);
}

const { values: args } = parseArgs({
  options: {
    "ground-truth": { type: "string", default: "data/ground-truth.json" },
    out: { type: "string" },
    rescore: { type: "string" },
  },
});

const dotenv: Record<string, string | undefined> = existsSync(join(ROOT, ".env"))
  ? parseEnv(readFileSync(join(ROOT, ".env"), "utf8"))
  : {};
const env: Record<string, string | undefined> = { ...dotenv, ...process.env };
const gtPath = resolve(ROOT, args["ground-truth"]!);
const gtText = readFileSync(gtPath, "utf8");
const gt = JSON.parse(gtText) as GroundTruth;
const trips = new Map(gt.trips.map((t) => [t.trip_code, t]));

// ---------- normalization (DT-09: dates and amounts normalized; text without case or spacing differences)

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
function normalize(field: Field, v: unknown): string | null {
  if (isEmpty(v)) return null;
  if (AMOUNTS.includes(field)) {
    const n = Number(typeof v === "string" ? v.replace(/[$,\s]/g, "") : v);
    return Number.isFinite(n) ? n.toFixed(2) : `invalid:${String(v)}`;
  }
  if (field === "date") {
    const s = String(v).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : `invalid:${s}`;
  }
  return String(v).trim().toLowerCase().replace(/\s+/g, " ");
}

// ---------- run: one document at a time, through WF-4

async function runAll(): Promise<DocRun[]> {
  const token = env.EVAL_WEBHOOK_TOKEN?.trim();
  if (!token) fail("EVAL_WEBHOOK_TOKEN is empty (.env)");
  const url = env.EVAL_WEBHOOK_URL?.trim() || "http://127.0.0.1:5678/webhook/eval";
  const runs: DocRun[] = [];
  // Documents already recorded, as the sheet would have them: the fields read by the model (R-06).
  const seen: Record<string, unknown>[] = [];
  for (const [i, doc] of gt.documents.entries()) {
    const trip = trips.get(doc.trip);
    const bytes = readFileSync(join(ROOT, "data", "samples", doc.file));
    const type = doc.file.endsWith(".pdf") ? "application/pdf" : doc.file.endsWith(".png") ? "image/png" : "image/jpeg";
    const form = new FormData();
    form.append("data", new Blob([bytes], { type }), doc.file);
    form.append("trip", JSON.stringify(trip ? { code: trip.trip_code, start_date: trip.start_date, end_date: trip.end_date } : null));
    form.append("seen", JSON.stringify(seen));
    const run: DocRun = { id: doc.id, file: doc.file, trip: doc.trip, http_status: null, round_trip_ms: null, error: null, response: null };
    const started = performance.now();
    try {
      const res = await fetch(url, { method: "POST", headers: { "X-Eval-Token": token }, body: form, signal: AbortSignal.timeout(180_000) });
      run.round_trip_ms = Math.round(performance.now() - started);
      run.http_status = res.status;
      const text = await res.text();
      if (res.status === 401 || res.status === 403) fail(`webhook refused the token (HTTP ${res.status})`);
      if (res.status === 404) fail(`webhook not found (HTTP 404): is WF-4 published? ${url}`);
      if (!res.ok) run.error = `HTTP ${res.status}: ${text.slice(0, 300)}`;
      else run.response = JSON.parse(text) as Wf2Result;
    } catch (e) {
      run.round_trip_ms = Math.round(performance.now() - started);
      run.error = e instanceof Error ? e.message : String(e);
      if (i === 0 && run.http_status === null) fail(`no answer from ${url}: ${run.error}`);
    }
    if (run.response && !run.response.failed) {
      const f = run.response.fields;
      seen.push({ date: f.date, merchant: f.merchant, total: f.total, document_number: f.document_number });
    }
    const r = run.response;
    console.error(
      `${String(i + 1).padStart(2)}/${gt.documents.length} ${doc.id} ` +
        (r ? `${r.status}${r.failed ? " (failed)" : ""} ${run.round_trip_ms} ms` : `ERROR ${run.error}`),
    );
    runs.push(run);
  }
  return runs;
}

// ---------- score

const mostCommon = (xs: string[]) => {
  const count = new Map<string, number>();
  for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function score(runs: DocRun[], meta: { generatedAt: string; source: string }) {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const responses = runs.flatMap((r) => (r.response ? [r.response] : []));
  const model = mostCommon(responses.map((r) => r.model).filter(Boolean)) ?? env.CLAUDE_MODEL ?? "unknown";
  const thresholds = [...new Set(responses.map((r) => r.threshold).filter((t) => typeof t === "number"))];
  const threshold = thresholds[0] ?? Number(env.CONFIDENCE_THRESHOLD);
  const warnings: string[] = [];
  if (thresholds.length > 1) warnings.push(`more than one threshold in the answers: ${thresholds.join(", ")}`);
  const models = [...new Set(responses.map((r) => r.model).filter(Boolean))];
  // Model and effort as n8n used them: the shell environment overrides .env in docker compose.
  const efforts = [...new Set(responses.map((r) => r.effort).filter((e): e is string => Boolean(e)))];
  const effort = efforts[0] ?? null;
  if (efforts.length > 1) warnings.push(`more than one effort in the answers: ${efforts.join(", ")}`);
  if (dotenv.CLAUDE_MODEL && model !== dotenv.CLAUDE_MODEL) warnings.push(`n8n used ${model}, .env says ${dotenv.CLAUDE_MODEL}`);
  if (dotenv.CLAUDE_EFFORT && effort && effort !== dotenv.CLAUDE_EFFORT) warnings.push(`n8n used effort ${effort}, .env says ${dotenv.CLAUDE_EFFORT}`);
  if (models.length > 1) warnings.push(`more than one model answered: ${models.join(", ")}`);

  const wrongFields: Record<string, unknown>[] = [];
  const silentErrors: Record<string, unknown>[] = [];
  const routing: Record<string, unknown>[] = [];
  let correct = 0;
  for (const doc of gt.documents) {
    const run = byId.get(doc.id);
    const r = run?.response ?? null;
    for (const field of FIELDS) {
      const expected = normalize(field, doc.fields[field]);
      const got = r ? normalize(field, r.fields?.[field]) : null;
      if (r && expected === got) {
        correct++;
        continue;
      }
      const sc = r?.scores?.[field] ?? null;
      const row = {
        document: doc.id,
        field,
        expected: doc.fields[field],
        got: r ? (r.fields?.[field] ?? null) : null,
        score: sc,
        status: r ? r.status : "no answer",
        ...(r?.failed ? { failure: r.reasons?.[0] ?? null } : {}),
        ...(!r ? { failure: run?.error ?? "not run" } : {}),
      };
      wrongFields.push(row);
      // PRD §2.2: wrong field, score >= threshold, in a row that did not go to review.
      if (r && r.status !== "review" && typeof sc === "number" && sc >= threshold) silentErrors.push(row);
    }
    // Informational (CA-04, T3-02): did the document end up where the ground truth expects?
    if (r) {
      const route = r.status === "review" ? "review" : "expense_report";
      const missingReasons = doc.expected.reasons.filter((x) => !(r.reasons ?? []).includes(x));
      const missingLow = doc.expected.low_score_fields.filter((x) => !(r.low_score_fields ?? []).includes(x));
      if (route !== doc.expected.route || missingReasons.length || missingLow.length) {
        routing.push({
          document: doc.id,
          hard_case: doc.hard_case?.kind ?? null,
          expected_route: doc.expected.route,
          route,
          reasons: r.reasons ?? [],
          low_score_fields: r.low_score_fields ?? [],
          ...(missingReasons.length ? { missing_reasons: missingReasons } : {}),
          ...(missingLow.length ? { missing_low_score_fields: missingLow } : {}),
        });
      }
    }
  }

  const docs = gt.documents.length;
  const totalFields = docs * FIELDS.length;
  const noAnswer = gt.documents.filter((d) => !byId.get(d.id)?.response).map((d) => ({ document: d.id, error: byId.get(d.id)?.error ?? "not run" }));
  const toReview = responses.filter((r) => r.status === "review").length;
  const failed = responses.filter((r) => r.failed).length;

  // Cost: input and output tokens at the DT-04 price of the model that answered.
  let costTotal = 0;
  let costKnown = true;
  let cacheTokens = 0;
  for (const r of responses) {
    const u = r.usage ?? {};
    cacheTokens += (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    if (!u.input_tokens && !u.output_tokens) continue; // stopped before the API (corrupted file): no cost
    const price = PRICES[r.model];
    if (!price) {
      costKnown = false;
      continue;
    }
    costTotal += ((u.input_tokens ?? 0) * price.input + (u.output_tokens ?? 0) * price.output) / 1e6;
  }
  if (!costKnown) warnings.push(`no price in the DT-04 table for model(s): ${models.filter((m) => !PRICES[m]).join(", ")}`);
  if (cacheTokens) warnings.push(`${cacheTokens} cache tokens are not in the cost (DT-04 table has no cache price)`);
  const inputTokens = responses.reduce((a, r) => a + (r.usage?.input_tokens ?? 0), 0);
  const outputTokens = responses.reduce((a, r) => a + (r.usage?.output_tokens ?? 0), 0);

  const accuracy = correct / totalFields;
  const checks = {
    accuracy: accuracy >= MIN_ACCURACY,
    silent_errors: silentErrors.length <= MAX_SILENT,
    all_documents_answered: noAnswer.length === 0,
  };
  const verdict = Object.values(checks).every(Boolean) ? "PASS" : "FAIL";

  return {
    generated_at: meta.generatedAt,
    date: new Date(meta.generatedAt).toLocaleDateString("en-CA"), // YYYY-MM-DD, local time
    source: meta.source,
    model,
    effort,
    threshold,
    ground_truth: { file: relative(ROOT, gtPath), sha256: createHash("sha256").update(gtText).digest("hex") },
    criterion: { rule: "D-09", min_field_accuracy: MIN_ACCURACY, max_silent_errors: MAX_SILENT },
    verdict,
    checks,
    metrics: {
      documents: docs,
      fields_total: totalFields,
      fields_correct: correct,
      field_accuracy: accuracy,
      silent_errors: silentErrors.length,
      documents_to_review: toReview,
      review_rate: toReview / docs,
      documents_failed: failed,
      documents_without_answer: noAnswer.length,
      avg_round_trip_ms: mean(runs.flatMap((r) => (r.response && r.round_trip_ms !== null ? [r.round_trip_ms] : []))),
      avg_wf2_duration_ms: mean(responses.flatMap((r) => (typeof r.duration_ms === "number" ? [r.duration_ms] : []))),
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cost_total_usd: costKnown ? costTotal : null,
      avg_cost_per_document_usd: costKnown ? costTotal / docs : null,
      prices_usd_per_mtok: { checked: PRICES_CHECKED, ...PRICES[model] },
    },
    warnings,
    silent_errors: silentErrors,
    wrong_fields: wrongFields,
    without_answer: noAnswer,
    routing_mismatches: routing,
    documents: runs,
  };
}

// ---------- report

type Report = ReturnType<typeof score>;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const show = (v: unknown) => (v === null || v === undefined ? "∅" : JSON.stringify(v));

function print(rep: Report) {
  const m = rep.metrics;
  const out: string[] = [];
  out.push(`### Results: ${rep.model}${rep.effort ? `, effort ${rep.effort}` : ""}, threshold ${rep.threshold}, ${rep.date}`, "");
  out.push("| Metric | Result | Target |", "| --- | --- | --- |");
  out.push(`| Fields correct without correction | ${m.fields_correct}/${m.fields_total} (${pct(m.field_accuracy)}) | ≥ ${pct(MIN_ACCURACY)} |`);
  out.push(`| Silent errors | ${m.silent_errors} | ${MAX_SILENT} |`);
  out.push(`| Documents sent to review | ${m.documents_to_review}/${m.documents} (${pct(m.review_rate)}) | measured |`);
  out.push(`| Average time per document | ${m.avg_round_trip_ms === null ? "n/a" : `${(m.avg_round_trip_ms / 1000).toFixed(2)} s`} | measured |`);
  out.push(`| Average cost per document | ${m.avg_cost_per_document_usd === null ? "n/a" : `US$ ${m.avg_cost_per_document_usd.toFixed(5)}`} | measured |`);
  out.push("");
  out.push(`Cost from the API token usage (${m.input_tokens} input, ${m.output_tokens} output) at US$ ${m.prices_usd_per_mtok.input ?? "?"}/${m.prices_usd_per_mtok.output ?? "?"} per 1M tokens (price table of ${PRICES_CHECKED}). Time is the round trip of each document through the webhook.`);
  out.push("");
  out.push(`**${rep.verdict}** (D-09: ≥ ${pct(MIN_ACCURACY)} of fields correct and ${MAX_SILENT} silent errors${m.documents_without_answer ? `; ${m.documents_without_answer} documents without an answer` : ""})`);
  console.log(out.join("\n"));

  const list = (title: string, rows: Record<string, unknown>[]) => {
    console.log(`\n${title}: ${rows.length}`);
    for (const r of rows) {
      console.log(
        `- ${r.document} ${r.field}: expected ${show(r.expected)}, got ${show(r.got)}, score ${show(r.score)}, ${r.status}` +
          (r.failure ? ` (${r.failure})` : ""),
      );
    }
  };
  list("Silent errors", rep.silent_errors);
  list("Wrong fields", rep.wrong_fields);
  if (rep.without_answer.length) {
    console.log(`\nWithout an answer: ${rep.without_answer.length}`);
    for (const r of rep.without_answer) console.log(`- ${r.document}: ${r.error}`);
  }
  console.log(`\nRouting different from the ground truth (informational, not part of D-09): ${rep.routing_mismatches.length}`);
  for (const r of rep.routing_mismatches) {
    console.log(
      `- ${r.document}${r.hard_case ? ` [${r.hard_case}]` : ""}: expected ${r.expected_route}, got ${r.route}` +
        `; reasons ${show(r.reasons)}; low ${show(r.low_score_fields)}` +
        (r.missing_reasons ? `; missing reasons ${show(r.missing_reasons)}` : "") +
        (r.missing_low_score_fields ? `; missing low ${show(r.missing_low_score_fields)}` : ""),
    );
  }
  for (const w of rep.warnings) console.log(`\nWarning: ${w}`);
}

// ---------- main

let report: Report;
let outPath: string | null;
if (args.rescore) {
  const saved = JSON.parse(readFileSync(resolve(ROOT, args.rescore), "utf8")) as Report;
  report = score(saved.documents, { generatedAt: saved.generated_at, source: `rescore of ${basename(args.rescore)}` });
  outPath = args.out ? resolve(ROOT, args.out) : null;
} else {
  const generatedAt = new Date().toISOString();
  const runs = await runAll();
  report = score(runs, { generatedAt, source: "webhook" });
  outPath = resolve(ROOT, args.out ?? join("eval", "results", `${report.date}-${report.model}.json`));
}
print(report);
if (outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nSaved ${relative(ROOT, outPath)}`);
}
process.exit(report.verdict === "PASS" ? 0 : 1);
