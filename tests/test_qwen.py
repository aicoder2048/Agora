# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["scipy", "whisper-normalizer==1.0.1"]
# ///
"""Run with uv run --script tests/test_qwen.py. No model downloads needed."""
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "extensions/debate"))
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


if __name__ == "__main__":
    unittest.main()
