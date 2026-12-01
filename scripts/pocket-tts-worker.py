"""JARVIS voice worker: Pocket TTS with the user's cloned voice.

Started by the main process with two arguments:

    python pocket-tts-worker.py <config.yaml> <reference.wav>

It loads the model once, builds the voice state from the reference clip, and
then speaks JSON lines over stdin/stdout:

    in : {"id": 1, "text": "Good evening, sir."}
    out: {"id": 1, "ok": true, "audio": "<base64 wav>", "seconds": 3.2, "ms": 1200}

Keeping the model warm makes each reply take about a third of its duration on
a normal desktop CPU.
"""

from __future__ import annotations

import base64
import io
import json
import sys
import time

import numpy as np
import scipy.io.wavfile
from pocket_tts import TTSModel


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def main() -> int:
    if len(sys.argv) < 3:
        emit({"ready": False, "error": "usage: pocket-tts-worker.py <config> <reference.wav>"})
        return 2

    config, reference = sys.argv[1], sys.argv[2]
    try:
        model = TTSModel.load_model(config=config)
        if not model.has_voice_cloning:
            raise RuntimeError("the installed Pocket TTS weights cannot clone a voice")
        state = model.get_state_for_audio_prompt(reference)
    except Exception as err:  # surfaced to the main process log
        emit({"ready": False, "error": f"{type(err).__name__}: {err}"})
        return 1

    emit({"ready": True, "sampleRate": int(model.sample_rate)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if request.get("cmd") == "quit":
            break

        job = request.get("id")
        text = str(request.get("text", "")).strip()
        if not text:
            emit({"id": job, "ok": False, "error": "empty text"})
            continue

        started = time.time()
        try:
            audio = model.generate_audio(state, text)
            pcm = np.asarray(audio.numpy(), dtype=np.float32).reshape(-1)
            peak = float(np.abs(pcm).max()) if pcm.size else 0.0
            if peak > 0.98:
                pcm = pcm * (0.98 / peak)
            samples = np.clip(pcm, -1.0, 1.0)
            pcm16 = (samples * 32767.0).astype(np.int16)
            buffer = io.BytesIO()
            scipy.io.wavfile.write(buffer, int(model.sample_rate), pcm16)
            emit(
                {
                    "id": job,
                    "ok": True,
                    "audio": base64.b64encode(buffer.getvalue()).decode("ascii"),
                    "seconds": round(len(pcm16) / float(model.sample_rate), 3),
                    "ms": int((time.time() - started) * 1000),
                }
            )
        except Exception as err:
            emit({"id": job, "ok": False, "error": f"{type(err).__name__}: {err}"})

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
