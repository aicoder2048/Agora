# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["mlx-whisper==0.4.3"]
# ///
"""准备 Qwen3-TTS 语音克隆所需的参考录音（24kHz 单声道 WAV）与文本逐字稿。"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

SAMPLE_RATE = 24000
WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo"
SILENCE_FILTER = (
    "silenceremove=start_periods=1:start_duration=0.1:start_threshold=-40dB,"
    "areverse,"
    "silenceremove=start_periods=1:start_duration=0.1:start_threshold=-40dB,"
    "areverse"
)


def build_ffmpeg_command(
    input_media: Path,
    output_wav: Path,
    trim_silence: bool = False,
) -> list[str]:
    """构建将输入音视频转换为 24kHz 单声道 pcm_s16le WAV 的 ffmpeg 命令。"""
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-i",
        str(input_media),
    ]
    if trim_silence:
        cmd.extend(["-af", SILENCE_FILTER])
    cmd.extend([
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-c:a",
        "pcm_s16le",
        "-y",
        str(output_wav),
    ])
    return cmd


def convert_media(
    input_media: Path,
    output_wav: Path,
    trim_silence: bool = False,
    runner=subprocess.run,
) -> list[str]:
    """调用 ffmpeg 转换音频并返回执行的命令参数。"""
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    cmd = build_ffmpeg_command(input_media, output_wav, trim_silence=trim_silence)
    runner(cmd, check=True, capture_output=True)
    return cmd


def transcribe_audio(wav_path: Path, model_repo: str = WHISPER_MODEL) -> str:
    """使用 mlx_whisper 转录参考录音为英文文本。"""
    import mlx_whisper

    result = mlx_whisper.transcribe(
        str(wav_path),
        language="en",
        condition_on_previous_text=False,
        path_or_hf_repo=model_repo,
    )
    return result["text"].strip()


def validate_slot(slot: str) -> str:
    cleaned = slot.strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned or cleaned in {".", ".."}:
        raise ValueError(f"无效的 slot 名称：{slot!r}")
    return cleaned


def prepare_voice(
    input_media: Path,
    slot: str,
    voices_dir: Path = Path("voices"),
    transcript: str | None = None,
    no_transcribe: bool = False,
    trim_silence: bool = False,
    convert_fn=convert_media,
    transcribe_fn=transcribe_audio,
) -> tuple[Path, Path | None]:
    """生成 voices/<slot>.wav，并根据参数生成 voices/<slot>.txt。"""
    slot = validate_slot(slot)
    if not input_media.is_file():
        raise FileNotFoundError(f"找不到输入媒体文件：{input_media}")

    voices_dir.mkdir(parents=True, exist_ok=True)
    output_wav = voices_dir / f"{slot}.wav"
    convert_fn(input_media, output_wav, trim_silence=trim_silence)

    output_txt: Path | None = None
    if transcript is not None:
        text = transcript.strip()
        output_txt = voices_dir / f"{slot}.txt"
        output_txt.write_text((text + "\n") if text else "", encoding="utf-8")
    elif not no_transcribe:
        text = transcribe_fn(output_wav).strip()
        output_txt = voices_dir / f"{slot}.txt"
        output_txt.write_text((text + "\n") if text else "", encoding="utf-8")

    return output_wav, output_txt


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="voice-prep.py",
        description="将任意音频/视频转换为 Qwen3-TTS 参考录音（24kHz 单声道 WAV）并生成逐字稿。",
    )
    parser.add_argument("input_media", type=Path, help="输入音频或视频文件路径")
    parser.add_argument("slot", help="目标角色 slot 名称（例如 moderator、trump、huang）")
    parser.add_argument(
        "--voices-dir",
        type=Path,
        default=Path("voices"),
        help="输出目录（默认：voices）",
    )
    parser.add_argument(
        "--transcript",
        default=None,
        help="直接指定录音原文并写入 <voices-dir>/<slot>.txt（跳过自动转录）",
    )
    parser.add_argument(
        "--no-transcribe",
        action="store_true",
        help="仅转换音频，不自动转录生成 .txt",
    )
    parser.add_argument(
        "--trim-silence",
        action="store_true",
        help="自动裁剪音频首尾静音",
    )
    return parser


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    return build_parser().parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    output_wav, output_txt = prepare_voice(
        input_media=args.input_media,
        slot=args.slot,
        voices_dir=args.voices_dir,
        transcript=args.transcript,
        no_transcribe=args.no_transcribe,
        trim_silence=args.trim_silence,
    )
    print(f"已生成参考音频：{output_wav}")
    if output_txt is not None:
        print(f"已生成逐字稿：{output_txt}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
