# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = []
# ///
"""Run with uv run --offline --script tests/test_voice_prep.py. No model downloads needed."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts/voice-prep.py"
SPEC = importlib.util.spec_from_file_location("voice_prep", SCRIPT_PATH)
assert SPEC is not None and SPEC.loader is not None
voice_prep = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(voice_prep)


class TestVoicePrep(unittest.TestCase):
    def test_parse_args_defaults_and_flags(self):
        args = voice_prep.parse_args(["sample.mp3", "moderator"])
        self.assertEqual(args.input_media, Path("sample.mp3"))
        self.assertEqual(args.slot, "moderator")
        self.assertEqual(args.voices_dir, Path("voices"))
        self.assertIsNone(args.transcript)
        self.assertFalse(args.no_transcribe)
        self.assertFalse(args.trim_silence)

        custom = voice_prep.parse_args([
            "clip.m4a",
            "huang",
            "--voices-dir",
            "/tmp/my-voices",
            "--transcript",
            "Hello world.",
            "--no-transcribe",
            "--trim-silence",
        ])
        self.assertEqual(custom.input_media, Path("clip.m4a"))
        self.assertEqual(custom.slot, "huang")
        self.assertEqual(custom.voices_dir, Path("/tmp/my-voices"))
        self.assertEqual(custom.transcript, "Hello world.")
        self.assertTrue(custom.no_transcribe)
        self.assertTrue(custom.trim_silence)

    def test_build_ffmpeg_command_without_and_with_trim(self):
        inp = Path("/tmp/in.mp4")
        out = Path("/tmp/voices/trump.wav")

        plain = voice_prep.build_ffmpeg_command(inp, out, trim_silence=False)
        self.assertEqual(plain[0], "ffmpeg")
        self.assertIn("-i", plain)
        self.assertIn(str(inp), plain)
        self.assertIn("-ac", plain)
        self.assertEqual(plain[plain.index("-ac") + 1], "1")
        self.assertEqual(plain[plain.index("-ar") + 1], "24000")
        self.assertEqual(plain[plain.index("-c:a") + 1], "pcm_s16le")
        self.assertEqual(plain[-1], str(out))
        self.assertNotIn("-af", plain)

        trimmed = voice_prep.build_ffmpeg_command(inp, out, trim_silence=True)
        self.assertIn("-af", trimmed)
        self.assertIn("silenceremove", trimmed[trimmed.index("-af") + 1])

    def test_convert_media_invokes_runner(self):
        with tempfile.TemporaryDirectory() as folder:
            inp = Path(folder) / "in.mp3"
            out = Path(folder) / "nested" / "moderator.wav"
            runner = MagicMock()

            cmd = voice_prep.convert_media(inp, out, trim_silence=True, runner=runner)
            self.assertTrue(out.parent.is_dir())
            runner.assert_called_once_with(cmd, check=True, capture_output=True)

    def test_prepare_voice_with_explicit_transcript(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            inp = root / "clip.mp3"
            inp.write_bytes(b"fake-audio")
            voices_dir = root / "voices"
            convert_fn = MagicMock()
            transcribe_fn = MagicMock()

            wav, txt = voice_prep.prepare_voice(
                input_media=inp,
                slot="moderator",
                voices_dir=voices_dir,
                transcript="  Good evening everyone.  ",
                trim_silence=True,
                convert_fn=convert_fn,
                transcribe_fn=transcribe_fn,
            )

            self.assertEqual(wav, voices_dir / "moderator.wav")
            self.assertEqual(txt, voices_dir / "moderator.txt")
            convert_fn.assert_called_once_with(inp, wav, trim_silence=True)
            transcribe_fn.assert_not_called()
            self.assertEqual(txt.read_text(encoding="utf-8"), "Good evening everyone.\n")

    def test_prepare_voice_auto_transcribe(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            inp = root / "clip.wav"
            inp.write_bytes(b"fake-audio")
            voices_dir = root / "voices"
            convert_fn = MagicMock()
            transcribe_fn = MagicMock(return_value="  Transcribed text. ")

            wav, txt = voice_prep.prepare_voice(
                input_media=inp,
                slot="obama",
                voices_dir=voices_dir,
                convert_fn=convert_fn,
                transcribe_fn=transcribe_fn,
            )

            self.assertEqual(wav, voices_dir / "obama.wav")
            self.assertEqual(txt, voices_dir / "obama.txt")
            transcribe_fn.assert_called_once_with(wav)
            self.assertEqual(txt.read_text(encoding="utf-8"), "Transcribed text.\n")

    def test_prepare_voice_no_transcribe(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            inp = root / "clip.wav"
            inp.write_bytes(b"fake-audio")
            voices_dir = root / "voices"
            convert_fn = MagicMock()
            transcribe_fn = MagicMock()

            wav, txt = voice_prep.prepare_voice(
                input_media=inp,
                slot="trump",
                voices_dir=voices_dir,
                no_transcribe=True,
                convert_fn=convert_fn,
                transcribe_fn=transcribe_fn,
            )

            self.assertEqual(wav, voices_dir / "trump.wav")
            self.assertIsNone(txt)
            self.assertFalse((voices_dir / "trump.txt").exists())
            transcribe_fn.assert_not_called()

    def test_prepare_voice_validation_errors(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with self.assertRaises(FileNotFoundError):
                voice_prep.prepare_voice(root / "missing.mp3", "moderator", voices_dir=root / "voices")
            inp = root / "clip.mp3"
            inp.write_bytes(b"fake")
            with self.assertRaises(ValueError):
                voice_prep.prepare_voice(inp, "../escape", voices_dir=root / "voices")


if __name__ == "__main__":
    unittest.main()
