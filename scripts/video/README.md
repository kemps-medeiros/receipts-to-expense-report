# Demo video and GIF

`npm run video` edits `assets/demo.mp4` and `npm run video -- --gif` edits `assets/demo.gif` from the raw screen
recording, with ffmpeg and [gifski](https://gif.ski). The narration is a local, offline AI voice:
[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0) through
[kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) (MIT).

| File | What it holds |
| --- | --- |
| `scenes.json` | the cuts of the recording, the crop and highlights of each scene, and the GIF scenes |
| `narration.en.json` | per scene: the short caption burned into the video and the text the voice says |
| `narration.pt-BR.json` | the same in Brazilian Portuguese |
| `tts.py` | writes one WAV per scene with Kokoro |
| `requirements.in`, `requirements.txt` | the voice's Python packages, pinned with hashes |

Each scene lasts as long as its narration. A longer source is sped up and shows an "N× speed" badge; a shorter one
holds its last frame. So another narration never needs new cuts:

```bash
npm run video                                        # English, Kokoro voice   -> assets/demo.mp4
npm run video -- --lang pt-BR                        # pt-BR, Kokoro voice     -> assets/demo.pt-BR.mp4
npm run video -- --lang pt-BR --audio-dir <folder>   # recorded narration: <folder>/<scene id>.wav, no TTS
npm run video -- --gif                               # the GIF                 -> assets/demo.gif
```

The raw recording is not in this repository; `scenes.json` names its path.

## Recorded narration (optional)

To narrate with a human voice instead of Kokoro, nothing in the cuts changes:

1. Read the `text` of each scene in `narration.<lang>.json` (edit it first if you want other words; the `caption` is
   what shows on screen) and save one file per scene, named after its `id`: `problem.wav`, `forward.wav`,
   `extract.wav`, `review.wav`, `approve.wav`, `moved.wav`, `metrics.wav`, `workflow.wav`. Any sample rate, mono or
   stereo; the build converts to 48 kHz mono and normalizes loudness to −16 LUFS. On Linux with PipeWire:
   `pw-record --channels 1 problem.wav`, Ctrl+C to stop. From another format: `ffmpeg -i problem.m4a problem.wav`.
   Or read every scene in one take, in order, with ~3 s of silence before, between and after them, and let
   `npm run video:split -- take.wav <folder> --lang pt-BR` cut it into the scene files (it fails, writing nothing,
   when the pauses it finds don't match the number of scenes; `--gap` and `--noise` tune it).
2. Trim long silence at both ends (the build adds 0.35 s before and 0.6 s after each line):
   ```bash
   mkdir -p trimmed; for f in *.wav; do ffmpeg -i "$f" -af "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse" "trimmed/$f"; done
   ```
3. Build to a scratch file first, watch it, then build over the published one:
   ```bash
   npm run video -- --lang pt-BR --audio-dir <folder>/trimmed --out build/video/check.mp4
   npm run video -- --lang pt-BR --audio-dir <folder>/trimmed          # -> assets/demo.pt-BR.mp4
   ```
   The build prints each scene's length; keep the total within 60–90 s. A scene whose speech is longer than its
   footage holds the last frame; a shorter one speeds the footage up and shows the badge.

## One-time voice setup

Outside the repository, in `~/.local/share/receipts-demo-tts` (or set `TTS_HOME`). kokoro-onnx needs Python 3.10–3.13;
[uv](https://docs.astral.sh/uv/) brings one.

```bash
T=~/.local/share/receipts-demo-tts; mkdir -p $T/models && cd $T
uv venv --python 3.13 .venv
uv pip install --python .venv/bin/python --require-hashes --no-deps -r <repo>/scripts/video/requirements.txt
B=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
curl -L -o models/kokoro-v1.0.onnx $B/kokoro-v1.0.onnx
curl -L -o models/voices-v1.0.bin $B/voices-v1.0.bin
sha256sum models/*
# 7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5  models/kokoro-v1.0.onnx
# bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  models/voices-v1.0.bin
```

`requirements.txt` was resolved with `--exclude-newer` a week back, and each version was checked against
[OSV](https://osv.dev) with no known vulnerability at the time. The model file is byte-identical to the upstream
export it comes from (`taylorchu/kokoro-onnx` v0.2.0). The voices file is a NumPy archive read without pickle.
