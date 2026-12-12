// Splits one recorded take of the whole narration into one WAV per scene, for `npm run video -- --audio-dir`.
// The speaker reads the scenes in order with a pause of ~3 s between them; the pauses are found with ffmpeg
// silencedetect, and each stretch of speech becomes <out-dir>/<scene id>.wav (48 kHz mono, a little margin kept).
//
// Usage: npm run video:split -- <take.wav> <out-dir> [--lang pt-BR] [--gap 1.8] [--noise -40]
//   --gap   shortest silence, in seconds, that separates two scenes (pauses inside a scene must be shorter)
//   --noise level, in dB, under which the room counts as silence (raise it, e.g. -35, in a noisy room)
// Fails, writing nothing, when the number of stretches found is not the number of scenes, and lists what it found.
// Exit code: 0 done, 1 failed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
// Stretches shorter than this are clicks or breaths (the key that starts or stops the recorder), not a scene.
const MIN_SPEECH = 0.4;
const MARGIN_BEFORE = 0.12;
const MARGIN_AFTER = 0.25;

function run(args: string[]): { out: string; err: string } {
  const r = spawnSync(args[0], args.slice(1), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${args[0]} failed:\n${(r.stderr || "").trim().split("\n").slice(-10).join("\n")}`);
  return { out: r.stdout, err: r.stderr };
}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { lang: { type: "string", default: "pt-BR" }, gap: { type: "string", default: "1.8" }, noise: { type: "string", default: "-40" } },
  });
  const [take, outDir] = positionals;
  if (!take || !outDir) throw new Error("usage: npm run video:split -- <take.wav> <out-dir> [--lang pt-BR] [--gap 1.8] [--noise -40]");
  if (!existsSync(take)) throw new Error(`missing ${take}`);
  const narration = JSON.parse(readFileSync(join(ROOT, "scripts", "video", `narration.${values.lang}.json`), "utf8")) as { scenes: { id: string }[] };
  const ids = narration.scenes.map((s) => s.id);

  const total = Number(run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", take]).out.trim());
  const log = run(["ffmpeg", "-hide_banner", "-nostats", "-i", take, "-af", `silencedetect=noise=${values.noise}dB:d=${values.gap}`, "-f", "null", "-"]).err;
  const silences: [number, number][] = [];
  let open: number | undefined;
  for (const line of log.split("\n")) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) open = Math.max(0, Number(s[1]));
    if (e && open !== undefined) silences.push([open, Number(e[1])]), (open = undefined);
  }
  if (open !== undefined) silences.push([open, total]);

  const speech: [number, number][] = [];
  let cursor = 0;
  for (const [s, e] of [...silences, [total, total] as [number, number]]) {
    if (s - cursor >= MIN_SPEECH) speech.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  const fmt = (x: number) => x.toFixed(2);
  console.log(`take: ${fmt(total)} s, ${silences.length} pauses of ${values.gap} s or more, ${speech.length} stretches of speech`);
  if (speech.length !== ids.length) {
    for (const [i, [a, b]] of speech.entries()) console.log(`  stretch ${i + 1}: ${fmt(a)}–${fmt(b)} s (${fmt(b - a)} s)`);
    throw new Error(
      `expected ${ids.length} scenes (${ids.join(", ")}), found ${speech.length}. ` +
        (speech.length > ids.length ? "A pause inside a scene was too long: try a larger --gap." : "Two scenes ran together: try a smaller --gap, or --noise -35 in a noisy room."),
    );
  }

  mkdirSync(outDir, { recursive: true });
  for (const [i, [a, b]] of speech.entries()) {
    const start = Math.max(0, a - MARGIN_BEFORE), end = Math.min(total, b + MARGIN_AFTER);
    const file = join(outDir, `${ids[i]}.wav`);
    run(["ffmpeg", "-v", "error", "-y", "-ss", fmt(start), "-to", fmt(end), "-i", take, "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", file]);
    const vol = run(["ffmpeg", "-hide_banner", "-nostats", "-i", file, "-af", "volumedetect", "-f", "null", "-"]).err;
    const peak = Number(vol.match(/max_volume: (-?[\d.]+) dB/)?.[1]);
    const warn = peak > -1 ? "  (peak near 0 dB: may be clipped, speak a little farther from the mic)" : peak < -30 ? "  (very quiet: speak closer to the mic)" : "";
    console.log(`  ${ids[i].padEnd(9)} ${fmt(end - start)} s  peak ${peak} dB${warn}`);
  }
  console.log(`wrote ${ids.length} files to ${resolve(outDir)}`);
}

try {
  main();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
