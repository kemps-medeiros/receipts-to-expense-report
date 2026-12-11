// One-time n8n setup for the demo (DT-10): run after `docker compose up -d`.
//   1. creates the 4 credentials with fixed IDs (Claude API, eval webhook token, Gmail, Google Sheets),
//      from .env, through a temporary file inside the container that is deleted in the same command;
//   2. imports the 4 workflows from workflows/*.json and publishes them (the WF-2 only runs as a published
//      sub-workflow; the WF-1 and WF-3 schedules and the WF-4 webhook only run when published);
//   3. prints the links to connect the two Google credentials in the n8n UI ("Sign in with Google").
//
// Usage: npm run setup
// Safe to run again: the Claude and webhook credentials are rewritten from .env; the Google credentials are
// only created when missing, so a sign-in already done is kept. The workflows are re-imported and re-published.
// Exit code: 0 done, 1 could not finish.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
const N8N_URL = "http://localhost:5678";
// Temporary files live only inside the container, under this prefix, and are checked for at the end.
const TMP_PREFIX = "/tmp/rter-setup.";
// The n8n server already holds the task-broker port 5679; CLI commands next to it need another one.
const CLI_ENV = ["-e", "N8N_RUNNERS_BROKER_PORT=5690"];

type Env = Record<string, string | undefined>;
type Credential = {
  id: string;
  name: string;
  type: string;
  data: (env: Env) => Record<string, string>;
  // Kept when it already exists: a Google credential holds the sign-in, which the import would erase.
  keepExisting: boolean;
};

// The IDs and names are the ones the nodes in workflows/*.json point to (DT-02).
const CREDENTIALS: Credential[] = [
  {
    id: "claudeApiDemo001",
    name: "Claude API (demo)",
    type: "httpHeaderAuth",
    data: (env) => ({ name: "x-api-key", value: env.ANTHROPIC_API_KEY! }),
    keepExisting: false,
  },
  {
    id: "evalWebhookToken1",
    name: "Eval webhook token",
    type: "httpHeaderAuth",
    data: (env) => ({ name: "X-Eval-Token", value: env.EVAL_WEBHOOK_TOKEN! }),
    keepExisting: false,
  },
  {
    id: "GlJBNnVUyBBWrkHa",
    name: "Gmail (demo)",
    type: "gmailOAuth2",
    data: (env) => ({ clientId: env.GOOGLE_OAUTH_CLIENT_ID!, clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET! }),
    keepExisting: true,
  },
  {
    id: "8eVXNx6ay7h5pcpn",
    name: "Google Sheets (demo)",
    type: "googleSheetsOAuth2Api",
    data: (env) => ({ clientId: env.GOOGLE_OAUTH_CLIENT_ID!, clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET! }),
    keepExisting: true,
  },
];

// Published in this order: the sub-workflow before the workflows that call it.
const WORKFLOWS = [
  { file: "process-document.json", id: "processDocument1" },
  { file: "eval-webhook.json", id: "evalWebhook0001" },
  { file: "review-approval.json", id: "reviewApproval01" },
  { file: "intake-gmail.json", id: "intakeGmail00001" },
];

const REQUIRED = [
  "ANTHROPIC_API_KEY",
  "EVAL_WEBHOOK_TOKEN",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_SHEET_ID",
];
// Read by the workflows through $env: the container must have the values that are in .env now.
const CONTAINER_ENV = ["GOOGLE_SHEET_ID", "CLAUDE_MODEL", "CLAUDE_EFFORT", "CONFIDENCE_THRESHOLD"];

function fail(message: string): never {
  console.error(`setup: ${message}`);
  process.exit(1);
}

function compose(args: string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("docker", ["compose", ...args], { cwd: ROOT, input, encoding: "utf8" });
  if (r.error) fail(`could not run docker compose: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Runs a shell script inside the n8n container, with `input` on its stdin.
function inN8n(script: string, input?: string) {
  return compose(["exec", "-T", ...CLI_ENV, "n8n", "sh", "-c", script], input);
}

// Writes stdin to a temporary file "$f" only the container user can read, runs `command` (which refers to
// "$f"), deletes the file on exit (success or not). Secrets never touch the host disk.
function withTempFile(command: string, input: string, what: string): string {
  const script =
    `set -e; umask 077; d=$(mktemp -d ${TMP_PREFIX}XXXXXX); trap 'rm -rf "$d"' EXIT; ` +
    `f="$d/in.json"; cat > "$f"; ${command}`;
  const r = inN8n(script, input);
  // The output of a failed import may echo the file; print only the last lines, which hold the error.
  if (r.status !== 0) fail(`${what} failed:\n${lastLines(r.stderr || r.stdout)}`);
  return r.stdout;
}

function lastLines(text: string, n = 5): string {
  return text.trim().split("\n").slice(-n).join("\n");
}

async function waitForN8n(): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${N8N_URL}/healthz/readiness`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  fail(`n8n did not answer at ${N8N_URL} within 2 minutes. Check: docker compose logs n8n`);
}

// IDs of the credentials already stored. The export is encrypted; only the IDs leave the container.
function existingCredentialIds(): Set<string> {
  const out = withTempFile(
    `rm -f "$f"; n8n export:credentials --all --output="$f" >/dev/null 2>&1 || true; ` +
      `if [ -s "$f" ]; then node -e 'console.log(JSON.stringify(require(process.argv[1]).map(c => c.id)))' "$f"; fi`,
    "",
    "listing the credentials",
  );
  const json = out.trim().split("\n").pop();
  return new Set(json ? (JSON.parse(json) as string[]) : []);
}

// ---------------------------------------------------------------------------------------------------------

const envPath = join(ROOT, ".env");
if (!existsSync(envPath)) fail("no .env. Run: cp .env.example .env, fill it in, then docker compose up -d");
const env: Env = parseEnv(readFileSync(envPath, "utf8"));
const missing = REQUIRED.filter((k) => !env[k]?.trim());
if (missing.length) fail(`fill in .env: ${missing.join(", ")}`);

const running = compose(["ps", "--status", "running", "--services"]);
if (running.status !== 0 || !running.stdout.split("\n").includes("n8n"))
  fail("n8n is not running. Run: docker compose up -d");

console.log("Waiting for n8n...");
await waitForN8n();

const stale = CONTAINER_ENV.filter((k) => {
  if (!env[k]?.trim()) return false;
  const r = compose(["exec", "-T", "n8n", "printenv", k]);
  return r.stdout.trim() !== env[k]!.trim();
});
if (stale.length)
  fail(
    `n8n runs with values different from .env for ${stale.join(", ")}: it was started before .env changed, ` +
      `or the shell exports these variables (they win over .env in docker compose). ` +
      `Unset them in the shell if so, then run: docker compose up -d`,
  );

console.log("\nCredentials");
const existing = existingCredentialIds();
for (const c of CREDENTIALS) {
  if (c.keepExisting && existing.has(c.id)) {
    console.log(`  ${c.name}: already there, kept (keeps the Google sign-in)`);
    continue;
  }
  const body = JSON.stringify([{ id: c.id, name: c.name, type: c.type, data: c.data(env) }]);
  withTempFile('n8n import:credentials --input="$f"', body, `importing the credential ${c.name}`);
  console.log(`  ${c.name}: ${existing.has(c.id) ? "updated from .env" : "created"} (${c.id})`);
}

console.log("\nWorkflows");
for (const w of WORKFLOWS) {
  const text = readFileSync(join(ROOT, "workflows", w.file), "utf8");
  const wf = JSON.parse(text) as { id: string; name: string };
  if (wf.id !== w.id) fail(`workflows/${w.file} has id ${wf.id}, expected ${w.id}`);
  withTempFile('n8n import:workflow --input="$f"', text, `importing workflows/${w.file}`);
  const pub = inN8n(`n8n publish:workflow --id=${w.id}`);
  if (pub.status !== 0) fail(`publishing ${wf.name} failed:\n${lastLines(pub.stderr || pub.stdout)}`);
  console.log(`  ${wf.name}: imported and published (${w.id})`);
}

const left = inN8n(`ls -d ${TMP_PREFIX}* 2>/dev/null || true`).stdout.trim();
if (left) fail(`temporary files left in the container: ${left}`);
console.log("\nTemporary files: none left in the container");

const google = CREDENTIALS.filter((c) => c.keepExisting);
console.log(`
Next, in the browser:
  1. Open ${N8N_URL} (first visit: create the local owner account).
  2. Connect the two Google credentials with "Sign in with Google", using the demo Gmail account:
${google.map((c) => `       ${c.name}: ${N8N_URL}/home/credentials/${c.id}`).join("\n")}
Until both are connected, WF-1 intake-gmail and WF-3 review-approval fail on every run (once a minute).
The workflows need no change: they already point to these credentials.`);
