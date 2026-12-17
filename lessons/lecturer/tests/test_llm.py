import json

import pytest

from llm import ConfigError, load_env, pick_rewriter, require_deepseek


def test_load_env_parses_and_strips_quotes(tmp_path):
    p = tmp_path / ".env"
    p.write_text('# 注释\nDEEPSEEK_API_KEY="sk-a"\nMOONSHOT_API_KEY=sk-b\n\nBAD LINE\n', encoding="utf-8")
    assert load_env(p) == {"DEEPSEEK_API_KEY": "sk-a", "MOONSHOT_API_KEY": "sk-b"}


def test_load_env_missing_file_is_empty(tmp_path):
    assert load_env(tmp_path / "nope") == {}


def test_kimi_preferred_when_key_present():
    r = pick_rewriter({"DEEPSEEK_API_KEY": "d", "MOONSHOT_API_KEY": "k"})
    assert r.name == "Kimi" and r.model == "k3.1-pro" and r.key == "k"


def test_deepseek_fallback_without_kimi():
    r = pick_rewriter({"DEEPSEEK_API_KEY": "d", "DEEPSEEK_MODEL": "deepseek-pro"})
    assert r.name == "DeepSeek" and r.model == "deepseek-pro"


def test_deepseek_key_is_required():
    with pytest.raises(ConfigError, match="DEEPSEEK_API_KEY"):
        require_deepseek({"MOONSHOT_API_KEY": "k"})


# ── 借用 Pi 里配好的 DeepSeek key（~/.pi/agent/auth.json 的 deepseek 项）──

from llm import fill_deepseek_key  # noqa: E402


def _pi_auth(tmp_path, monkeypatch, key):
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(tmp_path))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    (tmp_path / "auth.json").write_text(json.dumps({"deepseek": {"type": "api_key", "key": key}}), encoding="utf-8")


def test_fill_uses_pi_key_when_env_file_has_none(tmp_path, monkeypatch):
    _pi_auth(tmp_path, monkeypatch, "sk-from-pi")
    assert fill_deepseek_key({"DEEPSEEK_MODEL": "m"}) == {"DEEPSEEK_MODEL": "m", "DEEPSEEK_API_KEY": "sk-from-pi"}


def test_fill_keeps_env_file_key_first(tmp_path, monkeypatch):
    _pi_auth(tmp_path, monkeypatch, "sk-from-pi")
    assert fill_deepseek_key({"DEEPSEEK_API_KEY": "sk-file"})["DEEPSEEK_API_KEY"] == "sk-file"


def test_fill_resolves_pi_env_var_name_and_command(tmp_path, monkeypatch):
    _pi_auth(tmp_path, monkeypatch, "MY_DS_KEY")
    monkeypatch.setenv("MY_DS_KEY", "sk-from-var")
    assert fill_deepseek_key({})["DEEPSEEK_API_KEY"] == "sk-from-var"
    _pi_auth(tmp_path, monkeypatch, "!echo sk-from-cmd")
    assert fill_deepseek_key({})["DEEPSEEK_API_KEY"] == "sk-from-cmd"


def test_fill_falls_back_to_environment_then_gives_up(tmp_path, monkeypatch):
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(tmp_path))  # 没有 auth.json
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-from-shell")
    assert fill_deepseek_key({})["DEEPSEEK_API_KEY"] == "sk-from-shell"
    monkeypatch.delenv("DEEPSEEK_API_KEY")
    (tmp_path / "auth.json").write_text("not json", encoding="utf-8")
    assert fill_deepseek_key({}) == {}


def test_missing_key_message_mentions_pi():
    with pytest.raises(ConfigError, match="Pi"):
        require_deepseek({})
