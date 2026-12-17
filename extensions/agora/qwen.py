# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["mlx-audio==0.6.12", "soundfile", "mlx-whisper==0.4.3", "whisper-normalizer==1.0.1", "scipy"]
# ///
"""每行处理一次语音合成请求，按需加载并复用模型。"""
import json
import re
import subprocess
import sys
from contextlib import redirect_stdout
from difflib import SequenceMatcher
from functools import cache
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly
from whisper_normalizer.english import EnglishTextNormalizer

VOICES = Path(__file__).resolve().parents[2] / "voices"
RATE = 24000
normalize_text = EnglishTextNormalizer()
_EMBEDDING_CACHE: dict[tuple[str, int, int], np.ndarray] = {}


@cache
def model(kind):
    from mlx_audio.tts.utils import load_model

    return load_model(f"mlx-community/Qwen3-TTS-12Hz-1.7B-{kind}-4bit")


def chunks(text, limit=50):
    """尽量在句末分段，避免长发言整段重试。"""
    words = text.split()
    while words:
        end = min(limit, len(words))
        if end < len(words):
            for i in range(end, limit // 2, -1):
                if re.search(r'[.!?]["”]?$', words[i - 1]):
                    end = i
                    break
        yield " ".join(words[:end])
        words = words[end:]


def embedding(tts, audio):
    import mlx.core as mx

    features = np.asarray(tts.extract_speaker_embedding(mx.array(audio)[None, :])).flatten()
    return features / max(np.linalg.norm(features), 1e-8)


def transcribe(audio):
    import mlx_whisper

    return mlx_whisper.transcribe(
        resample_poly(audio, 2, 3), language="en", condition_on_previous_text=False,
        path_or_hf_repo="mlx-community/whisper-large-v3-turbo",
    )["text"]


def assess(audio, text, reference, tts):
    if len(audio) < RATE // 4 or not np.isfinite(audio).all():
        return None
    # 以 20 毫秒为单位检测静音、动态范围和削波。
    frames = audio[:len(audio) // 480 * 480].reshape(-1, 480)
    rms = np.sqrt(np.mean(frames ** 2, axis=1))
    floor, speech = np.percentile(rms, [5, 90])
    clipped = np.mean(np.abs(audio) >= 0.9999)
    if speech < 0.001 or clipped > 0.005:
        return None
    active = np.flatnonzero(rms > speech * 0.04)
    pause = np.diff(np.r_[-1, active, len(rms)]).max() * 0.02
    noise = floor / speech
    if pause > 2 or noise > 0.55:
        return None

    expected = normalize_text(text).split()
    heard = normalize_text(transcribe(audio)).split()
    match = SequenceMatcher(None, expected, heard, autojunk=False)
    missing = max(len(expected), len(heard)) - sum(block.size for block in match.get_matching_blocks())
    if not heard or missing > len(expected) * 0.15:
        return None
    similarity = float(reference @ embedding(tts, audio)) if reference is not None else 1.0
    if not np.isfinite(similarity) or similarity < 0.7:
        return None
    # 同样准确的候选中优先选择音色接近、底噪和削波较少的片段。
    return missing, float(noise + clipped * 100 + max(0, pause - 0.8) - similarity)


def select(generate, score):
    best = None
    for attempt in range(1, 4):
        audio = generate()
        rank = score(audio)
        if rank is not None and (best is None or rank < best[0]):
            best = rank, audio
        if attempt >= 2 and best and best[0][0] == 0:
            break
    if best is None:
        raise ValueError("三次合成都未通过语音质量检查")
    return best[1], attempt


def normalize(audio, output):
    """两遍测量和校正，目标 -20 LUFS，真峰值上限 -1.5 dBTP。"""
    args = ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-f", "f32le",
            "-ar", str(RATE), "-ac", "1", "-i", "-", "-af"]
    data = audio.astype("<f4").tobytes()
    target = "loudnorm=I=-20:TP=-1.5:LRA=11"
    result = subprocess.run(args + [target + ":print_format=json", "-f", "null", "-"],
                            input=data, capture_output=True, check=True)
    info = result.stderr.decode()
    stats = json.loads(info[info.rindex("{"):info.rindex("}") + 1])
    settings = ":".join(f"measured_{key}={stats['input_' + key.lower()]}" for key in ("I", "TP", "LRA", "thresh"))
    effect = f"{target}:{settings}:offset={stats['target_offset']}:linear=true"
    subprocess.run(args + [effect, "-ar", str(RATE), "-c:a", "pcm_s16le", "-y", str(output)],
                   input=data, check=True, capture_output=True)


def load_audio(wav: Path):
    import soundfile as sf

    samples, sr = sf.read(wav, dtype="float32", always_2d=True)
    return resample_poly(samples.mean(axis=1), RATE, sr)


def reference_embedding(tts, wav: Path):
    """按 (绝对路径, st_mtime_ns, st_size) 缓存每个 slot 的参考说话人 embedding。"""
    stat = wav.stat()
    key = (str(wav.resolve()), stat.st_mtime_ns, stat.st_size)
    cached = _EMBEDDING_CACHE.get(key)
    if cached is not None:
        return cached
    vec = embedding(tts, load_audio(wav))
    _EMBEDDING_CACHE[key] = vec
    return vec


def warmup(slots=None):
    """预加载所需模型，并为已有参考录音的 slot 预缓存 speaker embedding。"""
    slot_list = list(slots or [])
    if not slot_list:
        model("CustomVoice")
        return {"ok": True, "warmed": True}

    needs_custom = False
    tts_base = None
    for slot in slot_list:
        wav = VOICES / f"{slot}.wav"
        txt = VOICES / f"{slot}.txt"
        if wav.is_file() and txt.is_file():
            if tts_base is None:
                tts_base = model("Base")
            reference_embedding(tts_base, wav)
        else:
            needs_custom = True
    if needs_custom:
        model("CustomVoice")
    return {"ok": True, "warmed": True}


def synthesize(text, slot, voice, output):
    wav = VOICES / f"{slot}.wav"
    txt = VOICES / f"{slot}.txt"
    reference = None
    if wav.exists() or txt.exists():
        if not (wav.is_file() and txt.is_file()):
            raise ValueError(f"请同时提供 voices/{slot}.wav 和 voices/{slot}.txt")
        transcript = txt.read_text(encoding="utf-8").strip()
        if not transcript:
            raise ValueError(f"请填写 voices/{slot}.txt 的录音原文")
        tts = model("Base")
        reference = reference_embedding(tts, wav)
        options = dict(ref_audio=str(wav), ref_text=transcript)
    else:
        tts = model("CustomVoice")
        options = dict(voice=voice)

    selected, attempts = [], []
    for chunk in chunks(text):
        def generate():
            parts = tts.generate(text=chunk, lang_code="english",
                                 max_tokens=100 + 10 * len(chunk.split()), **options)
            arrays = [np.asarray(p.audio, dtype=np.float32).flatten() for p in parts]
            return np.concatenate(arrays) if arrays else np.empty(0)

        audio, count = select(generate, lambda take: assess(take, chunk, reference, tts))
        if selected:
            selected.append(np.zeros(RATE // 5, dtype=np.float32))
        selected.append(audio)
        attempts.append(count)
    if not selected:
        raise ValueError("请提供发言内容")
    normalize(np.concatenate(selected), output)
    return attempts


def handle_request(request):
    if request.get("warmup"):
        return warmup(request.get("slots"))
    attempts = synthesize(**request)
    return {"ok": True, "attempts": attempts}


if __name__ == "__main__":
    for line in sys.stdin:
        try:
            with redirect_stdout(sys.stderr):
                reply = handle_request(json.loads(line))
        except Exception as error:
            reply = {"error": str(error) or type(error).__name__}
        print(json.dumps(reply), flush=True)
