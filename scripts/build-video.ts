// Edits the demo video and GIF from the raw recording (T6-05, DT-13): ffmpeg for the cuts, gifski for the GIF,
// Kokoro-82M (kokoro-onnx, local) for the narration.
//
//   scripts/video/scenes.json          the cuts, crops and highlights; the GIF scenes
//   scripts/video/narration.<lang>.json the caption and the spoken text of each scene
//
// Each scene lasts as long as its narration (padBefore + speech + padAfter): a longer source is sped up (and says so
// on screen), a shorter one holds its last frame. So changing the narration never needs new cuts.
//
// Usage:
//   npm run video                                   English: Kokoro voice -> assets/demo.mp4
//   npm run video -- --lang pt-BR                   another narration file, Kokoro voice -> assets/demo.pt-BR.mp4
//   npm run video -- --lang pt-BR --audio-dir <dir> recorded narration: <dir>/<scene id>.wav, no TTS
//   npm run video -- --gif                          only the GIF -> assets/demo.gif
// Options: --out <file>. Env: TTS_HOME (default ~/.local/share/receipts-demo-tts, holding .venv and models/ as set up
// in scripts/video/README.md), FONT (a bold TTF).
// Exit code: 0 done, 1 failed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
const VIDEO_DIR = join(ROOT, "scripts", "video");
const BUILD = join(ROOT, "build", "video");
const FONT = process.env.FONT ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const TTS_HOME = process.env.TTS_HOME ?? join(homedir(), ".local", "share", "receipts-demo-tts");
const HIGHLIGHT_COLOR = "0xE53935";
// A source sped up by at least this much shows a "N× speed" badge, so the video never hides compressed time.
const BADGE_FROM = 1.5;

type Box = [number, number, number, number];
type Note = { at: [number, number]; text: string };
type Scene = { id: string; src: [number, number]; crop: Box; highlight?: Box[]; notes?: Note[] };
type GifScene = { src: [number, number]; dur: number; crop: Box; caption: string; highlight?: Box[]; notes?: Note[] };
type Scenes = {
  source: string;
  size: [number, number];
  fps: number;
  padBefore: number;
  padAfter: number;
  scenes: Scene[];
  gif: { width: number; fps: number; scenes: GifScene[] };
};
type Narration = { lang: string; voice: string; speed?: number; scenes: { id: string; caption: string; text: string }[] };

function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    const err = (r.stderr || r.error?.message || "").trim().split("\n").slice(-15).join("\n");
    throw new Error(`${cmd} failed (exit ${r.status}):\n${err}`);
  }
  return r.stdout;
}

const ffmpeg = (args: string[]) => run("ffmpeg", ["-v", "error", "-y", ...args]);

function duration(file: string): number {
  return Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).trim());
}

// Text for drawtext goes through a file, so quotes, colons and % need no escaping.
function textFile(dir: string, name: string, text: string): string {
  const f = join(dir, `${name}.txt`);
  writeFileSync(f, text);
  return f;
}

// Filters shared by the video and the GIF: cut [a, b] of the source into `dur` seconds, crop, scale, highlight, caption.
function sceneFilter(o: {
  src: [number, number];
  dur: number;
  fps: number;
  crop: Box;
  outW: number;
  outH: number;
  highlight?: Box[];
  notes?: { at: [number, number]; file: string }[];
  captionFile: string;
  fontSize: number;
  badgeFile?: string;
}): string {
  const [cx, cy, cw, ch] = o.crop;
  const speed = Math.max(1, (o.src[1] - o.src[0]) / o.dur);
  const k = o.outW / cw;
  const f = [
    `setpts=(PTS-STARTPTS)/${speed.toFixed(4)}`,
    `fps=${o.fps}`,
    `tpad=stop_mode=clone:stop_duration=${o.dur.toFixed(3)}`,
    `trim=duration=${o.dur.toFixed(3)}`,
    "setpts=PTS-STARTPTS",
    `crop=${cw}:${ch}:${cx}:${cy}`,
    `scale=${o.outW}:${o.outH}:flags=lanczos`,
  ];
  for (const [hx, hy, hw, hh] of o.highlight ?? []) {
    const x = Math.round((hx - cx) * k), y = Math.round((hy - cy) * k);
    f.push(`drawbox=x=${x}:y=${y}:w=${Math.round(hw * k)}:h=${Math.round(hh * k)}:color=${HIGHLIGHT_COLOR}:t=${Math.max(3, Math.round(2 * k))}:enable='gte(t,0.4)'`);
  }
  for (const n of o.notes ?? []) {
    const s = Math.round(o.fontSize * 0.7), b = Math.round(s * 0.3);
    const x = Math.round((n.at[0] - cx) * k) + b, y = Math.round((n.at[1] - cy) * k) + b;
    f.push(`drawtext=fontfile=${FONT}:textfile=${n.file}:expansion=none:fontsize=${s}:fontcolor=white:box=1:boxcolor=${HIGHLIGHT_COLOR}:boxborderw=${b}:x=min(${x}\\,w-tw-${b}):y=${y}:enable='gte(t,0.4)'`);
  }
  const pad = Math.round(o.fontSize * 0.4);
  f.push(
    `drawtext=fontfile=${FONT}:textfile=${o.captionFile}:expansion=none:fontsize=${o.fontSize}:fontcolor=white:box=1:boxcolor=black@0.68:boxborderw=${pad}:x=(w-tw)/2:y=h-th-${Math.round(o.fontSize * 1.1)}`,
  );
  if (o.badgeFile && speed >= BADGE_FROM) {
    const s = Math.round(o.fontSize * 0.62);
    f.push(`drawtext=fontfile=${FONT}:textfile=${o.badgeFile}:expansion=none:fontsize=${s}:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=${Math.round(s * 0.4)}:x=w-tw-${s}:y=${s}`);
  }
  return f.join(",");
}

function narrationAudio(lang: string, narrationFile: string, scenes: Scene[], audioDir?: string): string {
  if (audioDir) return resolve(audioDir);
  const out = join(BUILD, lang, "tts");
  const python = join(TTS_HOME, ".venv", "bin", "python");
  const model = join(TTS_HOME, "models", "kokoro-v1.0.onnx");
  const voices = join(TTS_HOME, "models", "voices-v1.0.bin");
  for (const f of [python, model, voices]) if (!existsSync(f)) throw new Error(`missing ${f}: see scripts/video/README.md`);
  console.log(`narration: Kokoro (${lang})`);
  const lines = run(python, ["-I", join(VIDEO_DIR, "tts.py"), narrationFile, out, model, voices]);
  for (const l of lines.trim().split("\n")) console.log(`  ${l.replace("\t", ": ")} s`);
  if (scenes.some((s) => !existsSync(join(out, `${s.id}.wav`)))) throw new Error("TTS did not write every scene");
  return out;
}

function buildVideo(cfg: Scenes, lang: string, outFile: string, audioDir?: string): void {
  const narrationFile = join(VIDEO_DIR, `narration.${lang}.json`);
  const narration = JSON.parse(readFileSync(narrationFile, "utf8")) as Narration;
  const byId = new Map(narration.scenes.map((s) => [s.id, s]));
  const missing = cfg.scenes.filter((s) => !byId.has(s.id)).map((s) => s.id);
  if (missing.length) throw new Error(`${narrationFile} has no entry for: ${missing.join(", ")}`);

  const work = join(BUILD, lang);
  rmSync(join(work, "seg"), { recursive: true, force: true });
  mkdirSync(join(work, "seg"), { recursive: true });
  const audio = narrationAudio(lang, narrationFile, cfg.scenes, audioDir);
  const [W, H] = cfg.size;
  const vList: string[] = [];
  const aList: string[] = [];
  let total = 0;
  for (const [i, s] of cfg.scenes.entries()) {
    const wav = join(audio, `${s.id}.wav`);
    if (!existsSync(wav)) throw new Error(`missing narration audio ${wav}`);
    const speech = duration(wav);
    const dur = cfg.padBefore + speech + cfg.padAfter;
    const speed = Math.max(1, (s.src[1] - s.src[0]) / dur);
    const seg = join(work, "seg", `${String(i).padStart(2, "0")}-${s.id}`);
    const vf = sceneFilter({
      src: s.src, dur, fps: cfg.fps, crop: s.crop, outW: W, outH: H, highlight: s.highlight,
      notes: s.notes?.map((n, j) => ({ at: n.at, file: textFile(join(work, "seg"), `${s.id}.note${j}`, n.text) })),
      captionFile: textFile(join(work, "seg"), `${s.id}.caption`, byId.get(s.id)!.caption),
      fontSize: 36,
      badgeFile: textFile(join(work, "seg"), `${s.id}.badge`, `${speed.toFixed(1)}× speed`),
    });
    const src = s.src[1] - s.src[0];
    ffmpeg(["-ss", `${s.src[0]}`, "-t", `${src}`, "-i", join(ROOT, cfg.source), "-vf", vf, "-an",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p", `${seg}.mp4`]);
    ffmpeg(["-i", wav, "-af", `aresample=48000,aformat=channel_layouts=mono,adelay=${Math.round(cfg.padBefore * 1000)}:all=1,apad,atrim=duration=${dur.toFixed(3)}`,
      "-c:a", "pcm_s16le", `${seg}.wav`]);
    vList.push(`file '${seg}.mp4'`);
    aList.push(`file '${seg}.wav'`);
    console.log(`  ${s.id.padEnd(9)} ${dur.toFixed(2)} s  (speech ${speech.toFixed(2)} s, source ${src.toFixed(1)} s, ${speed >= BADGE_FROM ? `${speed.toFixed(1)}×` : speed > 1 ? `${speed.toFixed(2)}×` : "hold"})`);
    total += dur;
  }
  writeFileSync(join(work, "video.txt"), vList.join("\n") + "\n");
  writeFileSync(join(work, "audio.txt"), aList.join("\n") + "\n");
  const fadeOut = (total - 0.6).toFixed(2);
  mkdirSync(resolve(outFile, ".."), { recursive: true });
  ffmpeg(["-f", "concat", "-safe", "0", "-i", join(work, "video.txt"), "-f", "concat", "-safe", "0", "-i", join(work, "audio.txt"),
    "-vf", `fade=in:d=0.4,fade=out:st=${fadeOut}:d=0.6`,
    "-af", `loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,afade=out:st=${fadeOut}:d=0.6`,
    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k", "-ac", "1", "-movflags", "+faststart", outFile]);
  report(outFile);
}

function buildGif(cfg: Scenes, outFile: string): void {
  const g = cfg.gif;
  const work = join(BUILD, "gif");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, "frames"), { recursive: true });
  const parts: string[] = [];
  for (const [i, s] of g.scenes.entries()) {
    const [, , cw, ch] = s.crop;
    const outH = 2 * Math.round((g.width * ch) / cw / 2);
    const vf = sceneFilter({
      src: s.src, dur: s.dur, fps: g.fps, crop: s.crop, outW: g.width, outH, highlight: s.highlight,
      notes: s.notes?.map((n, j) => ({ at: n.at, file: textFile(work, `gif${i}.note${j}`, n.text) })),
      captionFile: textFile(work, `gif${i}.caption`, s.caption), fontSize: 26,
    });
    const part = join(work, `part${i}.mp4`);
    ffmpeg(["-ss", `${s.src[0]}`, "-t", `${s.src[1] - s.src[0]}`, "-i", join(ROOT, cfg.source), "-vf", vf, "-an",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-pix_fmt", "yuv444p", part]);
    parts.push(`file '${part}'`);
  }
  writeFileSync(join(work, "parts.txt"), parts.join("\n") + "\n");
  ffmpeg(["-f", "concat", "-safe", "0", "-i", join(work, "parts.txt"), "-vf", `fps=${g.fps}`, join(work, "frames", "f%04d.png")]);
  const frames = run("sh", ["-c", `ls ${join(work, "frames")}/f*.png`]).trim().split("\n");
  run("gifski", ["--fps", `${g.fps}`, "--width", `${g.width}`, "--quality", "80", "-o", outFile, ...frames]);
  console.log(`  ${frames.length} frames at ${g.fps} fps = ${(frames.length / g.fps).toFixed(1)} s`);
  report(outFile);
}

function report(file: string): void {
  const p = run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "compact=p=0", file]);
  console.log(`${file.replace(ROOT + "/", "")}: ${(statSync(file).size / 1024 / 1024).toFixed(2)} MB`);
  for (const l of p.trim().split("\n")) console.log(`  ${l}`);
}

function main(): void {
  const { values } = parseArgs({
    options: { lang: { type: "string", default: "en" }, "audio-dir": { type: "string" }, out: { type: "string" }, gif: { type: "boolean", default: false } },
  });
  const cfg = JSON.parse(readFileSync(join(VIDEO_DIR, "scenes.json"), "utf8")) as Scenes;
  if (!existsSync(join(ROOT, cfg.source))) throw new Error(`missing raw recording ${cfg.source}`);
  if (values.gif) return buildGif(cfg, resolve(values.out ?? join(ROOT, "assets", "demo.gif")));
  const lang = values.lang!;
  const out = values.out ?? join(ROOT, "assets", lang === "en" ? "demo.mp4" : `demo.${lang}.mp4`);
  buildVideo(cfg, lang, resolve(out), values["audio-dir"]);
}

try {
  main();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
