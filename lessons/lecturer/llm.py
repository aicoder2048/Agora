"""换个讲法：让 LLM 把当前一步换个角度重讲。Kimi 优先，没有 Kimi key 时用 DeepSeek。

key 从 lessons/.env 读（与 AI 助教共用）；.env 里没有 DeepSeek key 时借用 Pi 里配好的。DeepSeek key 是必需的：助教和兜底都靠它。
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import urllib.request
from dataclasses import dataclass
from pathlib import Path

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
KIMI_URL = "https://api.kimi.com/coding/v1/chat/completions"  # Kimi Code 包月 key 用这个地址
DEEPSEEK_URL = "https://api.deepseek.com/chat/completions"

PROMPT = """你是这门课的讲师，正在用语音给学生讲《{title}》。学生说刚才这一步没听懂。

刚才讲的是：
{said}

页面上对应的内容：
{context}

请换一个角度重新讲一遍：用一个生活中的比方或具体场景，先给结论。
要求：口语化的中文短句，150 字以内，不要 Markdown、括号注释或表情符号，不要说"好的"之类的开场白。"""


class ConfigError(RuntimeError):
    """缺少必需的配置。"""


@dataclass(frozen=True)
class Rewriter:
    name: str
    url: str
    key: str
    model: str
    extra: dict


def load_env(path: Path = ENV_PATH) -> dict[str, str]:
    if not path.exists():
        return {}
    env = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip("'\"")
    return env


def pi_deepseek_key() -> str:
    """借用 Pi 里配好的 DeepSeek key：~/.pi/agent/auth.json 的 "deepseek" 项（目录可用 PI_CODING_AGENT_DIR 改）。

    和 Pi 的规则一致：值以 ! 开头就执行这条命令、取它的输出；是某个环境变量的名字就取那个变量；
    否则值本身就是 key。取不到就返回空字符串。
    """
    home = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi" / "agent")
    try:
        entry = json.loads((home / "auth.json").read_text(encoding="utf-8")).get("deepseek") or {}
    except (OSError, ValueError, AttributeError):
        return ""
    value = str(entry.get("key", "")).strip() if entry.get("type") == "api_key" else ""
    if value.startswith("!"):
        try:
            out = subprocess.run(value[1:], shell=True, capture_output=True, text=True, timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            return ""
        return out.stdout.strip() if out.returncode == 0 else ""
    return os.environ.get(value, value) if value else ""


def fill_deepseek_key(env: dict[str, str]) -> dict[str, str]:
    """.env 里没有 DEEPSEEK_API_KEY 时依次借用：Pi 里配好的 key → 环境变量 DEEPSEEK_API_KEY。不改动传入的 dict。"""
    if env.get("DEEPSEEK_API_KEY"):
        return env
    key = pi_deepseek_key() or os.environ.get("DEEPSEEK_API_KEY", "").strip()
    return {**env, "DEEPSEEK_API_KEY": key} if key else env


def require_deepseek(env: dict[str, str]) -> None:
    if not env.get("DEEPSEEK_API_KEY"):
        raise ConfigError(f"缺少 DEEPSEEK_API_KEY：AI 讲师需要它（助教答疑、换个讲法兜底）。请在 {ENV_PATH} 里配置，或在 Pi 里 /login 配好 DeepSeek。")


def pick_rewriter(env: dict[str, str]) -> Rewriter:
    if env.get("MOONSHOT_API_KEY"):
        return Rewriter("Kimi", KIMI_URL, env["MOONSHOT_API_KEY"], env.get("KIMI_MODEL", "k3.1-pro"),
                        {"reasoning_effort": "low", "max_tokens": 4000})
    require_deepseek(env)
    return Rewriter("DeepSeek", DEEPSEEK_URL, env["DEEPSEEK_API_KEY"],
                    env.get("DEEPSEEK_MODEL", "deepseek-flash"), {"max_tokens": 4000})


def _post(r: Rewriter, prompt: str) -> str:
    body = {"model": r.model, "messages": [{"role": "user", "content": prompt}], **r.extra}
    req = urllib.request.Request(r.url, data=json.dumps(body).encode(), method="POST", headers={
        "Authorization": f"Bearer {r.key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = json.load(resp)
    text = (data["choices"][0]["message"].get("content") or "").strip()
    if not text:
        raise RuntimeError(f"{r.name} 返回了空内容")
    return text


async def rewrite(r: Rewriter, title: str, said: str, context: str) -> str:
    prompt = PROMPT.format(title=title, said=said, context=context[:3000])
    return await asyncio.to_thread(_post, r, prompt)
