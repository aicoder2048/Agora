"""serve.py 读 DeepSeek key 的单元测试：.env 优先，其次借用 Pi 的 key，最后看环境变量。

运行（在课程目录下）：uv run --no-project python -m unittest discover -s tools -p "test_*.py"
"""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import serve


class FillDeepseekKeyTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        env = {k: v for k, v in os.environ.items() if k != "DEEPSEEK_API_KEY"}
        env["PI_CODING_AGENT_DIR"] = self.dir.name
        patcher = mock.patch.dict(os.environ, env, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def pi_key(self, key):
        Path(self.dir.name, "auth.json").write_text(json.dumps({"deepseek": {"type": "api_key", "key": key}}), encoding="utf-8")

    def test_uses_pi_key_when_env_file_has_none(self):
        self.pi_key("sk-from-pi")
        self.assertEqual(serve.fill_deepseek_key({})["DEEPSEEK_API_KEY"], "sk-from-pi")

    def test_env_file_key_wins(self):
        self.pi_key("sk-from-pi")
        self.assertEqual(serve.fill_deepseek_key({"DEEPSEEK_API_KEY": "sk-file"})["DEEPSEEK_API_KEY"], "sk-file")

    def test_pi_command_key(self):
        self.pi_key("!echo sk-from-cmd")
        self.assertEqual(serve.fill_deepseek_key({})["DEEPSEEK_API_KEY"], "sk-from-cmd")

    def test_nothing_configured_leaves_env_unchanged(self):
        self.assertEqual(serve.fill_deepseek_key({"DEEPSEEK_MODEL": "m"}), {"DEEPSEEK_MODEL": "m"})


if __name__ == "__main__":
    unittest.main()
