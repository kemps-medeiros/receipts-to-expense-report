"""Narration for the demo video: one WAV per scene with Kokoro-82M (kokoro-onnx), local and offline.

Called by scripts/build-video.ts; it can also run alone:
    python -I scripts/video/tts.py <narration.json> <out-dir> <model.onnx> <voices.bin>

Reads the "voice", "lang", "speed" and scenes[].text of the narration file and writes <out-dir>/<scene id>.wav
(24 kHz mono). Prints one line per scene: "<id>\t<seconds>". No network: the model files are passed in.
"""

import json
import sys
from pathlib import Path

import soundfile as sf
from kokoro_onnx import Kokoro


def main() -> None:
    narration_path, out_dir, model_path, voices_path = sys.argv[1:5]
    narration = json.loads(Path(narration_path).read_text(encoding="utf-8"))
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    kokoro = Kokoro(model_path, voices_path)
    for scene in narration["scenes"]:
        audio, rate = kokoro.create(
            scene["text"],
            voice=narration["voice"],
            speed=narration.get("speed", 1.0),
            lang=narration["lang"],
        )
        sf.write(out / f"{scene['id']}.wav", audio, rate)
        print(f"{scene['id']}\t{len(audio) / rate:.2f}", flush=True)


if __name__ == "__main__":
    main()
