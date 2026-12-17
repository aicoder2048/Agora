# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["scipy", "whisper-normalizer==1.0.1"]
# ///
"""Run with uv run --script tests/test_qwen.py. No model downloads needed."""
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "extensions/agora"))
import qwen


def tone(seconds=5):
    t = np.arange(seconds * qwen.RATE) / qwen.RATE
    return (0.05 * np.sin(t * 440 * 2 * np.pi) * (np.sin(t * 17) + 1)).astype("float32")


class TestQuality(unittest.TestCase):
    def test_select_accurate_take_then_closest_voice(self):
        self.assertEqual(qwen.select(iter([(1, -1), (0, 0)]).__next__, lambda x: x), ((0, 0), 2))
        with patch.object(qwen, "transcribe", return_value="Testing."), patch.object(
            qwen, "embedding", side_effect=[np.array([0.8]), np.array([0.95])]
        ):
            a, b = tone(), tone()
            take, count = qwen.select(iter([a, b]).__next__, lambda x: qwen.assess(x, "testing", np.ones(1), None))
            self.assertIs(take, b)
            self.assertEqual(count, 2)

    def test_retry_repeated_and_missing_words(self):
        text = "The library stays open on weekends"
        with patch.object(qwen, "transcribe", side_effect=[text + " " + text, "The library", text]):
            _, count = qwen.select(tone, lambda x: qwen.assess(x, text, None, None))
            self.assertEqual(count, 3)

    def test_no_playable_candidate(self):
        bad = [np.zeros(qwen.RATE), np.ones(qwen.RATE), np.r_[tone(), np.zeros(3 * qwen.RATE)]]
        with self.assertRaisesRegex(ValueError, "质量"):
            qwen.select(iter(bad).__next__, lambda x: qwen.assess(x, "Testing", None, None))

    def test_chunks(self):
        text = "A short sentence. " * 40
        groups = list(qwen.chunks(text))
        self.assertEqual(" ".join(groups), text.strip())
        self.assertTrue(all(len(group.split()) <= 50 and group.endswith(".") for group in groups))

    def test_loudness(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "test.wav"
            for gain in [0.1, 5]:
                qwen.normalize(tone() * gain, output)
                result = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(output),
                                         "-af", "ebur128=peak=true", "-f", "null", "-"],
                                        capture_output=True, text=True, check=True)
                loudness = re.findall(r"I:\s*(-?[\d.]+) LUFS", result.stderr)[-1]
                self.assertAlmostEqual(float(loudness), -20, delta=0.3)
                peak = re.findall(r"Peak:\s*(-?[\d.]+) dBFS", result.stderr)[-1]
                self.assertLessEqual(float(peak), -1.4)


class TestEmbeddingCacheAndWarmup(unittest.TestCase):
    def setUp(self):
        qwen._EMBEDDING_CACHE.clear()

    def tearDown(self):
        qwen._EMBEDDING_CACHE.clear()

    def test_reference_embedding_cache_hit_and_invalidation(self):
        with tempfile.TemporaryDirectory() as folder:
            wav = Path(folder) / "moderator.wav"
            wav.write_bytes(b"v1-audio")
            vecs = [np.array([1.0, 0.0]), np.array([0.0, 1.0]), np.array([0.6, 0.8])]
            fake_tts = object()

            with patch.object(qwen, "load_audio", return_value=tone(1)) as mock_load, patch.object(
                qwen, "embedding", side_effect=vecs
            ) as mock_emb:
                first = qwen.reference_embedding(fake_tts, wav)
                second = qwen.reference_embedding(fake_tts, wav)
                self.assertIs(first, second)
                self.assertEqual(mock_load.call_count, 1)
                self.assertEqual(mock_emb.call_count, 1)

                # mtime_ns 变化触发失效重算
                stat = wav.stat()
                os.utime(wav, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
                third = qwen.reference_embedding(fake_tts, wav)
                self.assertTrue(np.allclose(third, vecs[1]))
                self.assertEqual(mock_emb.call_count, 2)

                # st_size 变化触发失效重算
                wav.write_bytes(b"v2-longer-audio-bytes")
                fourth = qwen.reference_embedding(fake_tts, wav)
                self.assertTrue(np.allclose(fourth, vecs[2]))
                self.assertEqual(mock_emb.call_count, 3)

    def test_warmup_preloads_models_and_caches_slot_embeddings(self):
        with tempfile.TemporaryDirectory() as folder:
            voices = Path(folder)
            (voices / "moderator.wav").write_bytes(b"ref-wav")
            (voices / "moderator.txt").write_text("Hello there.", encoding="utf-8")

            base_tts = MagicMock()
            custom_tts = MagicMock()

            def fake_model(kind):
                return base_tts if kind == "Base" else custom_tts

            with patch.object(qwen, "VOICES", voices), patch.object(
                qwen, "model", side_effect=fake_model
            ) as mock_model, patch.object(
                qwen, "load_audio", return_value=tone(1)
            ), patch.object(
                qwen, "embedding", return_value=np.array([1.0, 0.0])
            ) as mock_emb:
                reply = qwen.handle_request({"warmup": True, "slots": ["moderator", "trump"]})
                self.assertEqual(reply, {"ok": True, "warmed": True})
                mock_model.assert_any_call("Base")
                mock_model.assert_any_call("CustomVoice")
                self.assertEqual(mock_emb.call_count, 1)

                # 再次 warmup 同一 slot 不应重复计算 embedding
                reply2 = qwen.handle_request({"warmup": True, "slots": ["moderator"]})
                self.assertEqual(reply2, {"ok": True, "warmed": True})
                self.assertEqual(mock_emb.call_count, 1)

    def test_warmup_without_slots_loads_custom_voice(self):
        with patch.object(qwen, "model", return_value=MagicMock()) as mock_model:
            reply = qwen.handle_request({"warmup": True})
            self.assertEqual(reply, {"ok": True, "warmed": True})
            mock_model.assert_called_once_with("CustomVoice")

    def test_handle_request_backward_compatible_with_synthesize(self):
        with patch.object(qwen, "synthesize", return_value=[1, 2]) as mock_synth:
            req = {"text": "Hello", "slot": "moderator", "voice": "ryan", "output": "/tmp/out.wav"}
            reply = qwen.handle_request(req)
            self.assertEqual(reply, {"ok": True, "attempts": [1, 2]})
            mock_synth.assert_called_once_with(**req)


if __name__ == "__main__":
    unittest.main()
