// Writes the filled HTML of sample documents to data/preview/ (git-ignored) to check
// the templates by eye. Default: the first document of each template plus every
// document with a "render" flag. Pass ids to choose: npm run preview:templates doc-06
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderHtml, type Doc, type GroundTruth } from "./lib/templates.ts";

const gt = JSON.parse(readFileSync(new URL("../data/ground-truth.json", import.meta.url), "utf8")) as GroundTruth;
const outDir = new URL("../data/preview/", import.meta.url);
mkdirSync(outDir, { recursive: true });

const ids = process.argv.slice(2);
let docs: Doc[];
if (ids.length) {
  docs = ids.map((id) => gt.documents.find((d) => d.id === id) ?? (() => { throw new Error(`unknown document ${id}`); })());
} else {
  const seen = new Set<string>();
  docs = gt.documents.filter((d) => (seen.has(d.template) ? false : seen.add(d.template)) || d.render);
}

for (const d of docs) {
  const file = new URL(`${d.id}.html`, outDir);
  writeFileSync(file, renderHtml(d, gt));
  console.log(`${d.id}  ${d.template.padEnd(20)} ${file.pathname}`);
}
