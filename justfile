set positional-arguments

# 主持人的模型；辩手的模型和音色在 extensions/agora/speakers.ts
moderator_model := "openai-codex/gpt-6.3-astra"
# 语音：on 使用 Edge，qwen 使用本地 Qwen3-TTS，off 关闭语音
voice := "on"
# 主持人：留空等于 sorkin；studio 留空时由制片人选，填了就锁定
host := ""
cast := "trump,obama"
guest := "huang"
# 录制：on 导出文字稿和音频，off 不导出；留空按命令默认（course 录制，其他命令不录）
record := ""
personas := ""
models := ""
scenario := ""
judge := "off"
factcheck := "off"
max_cast := ""
level := "intermediate"
duration := "30"
style := "socratic"
background := ""
source := ""
plan_only := "off"
# studio 的轮数上限：留空不限，填 1–12
max_rounds := ""
export AGORA_HOST := host
export AGORA_CAST := cast
export AGORA_GUEST := guest
export AGORA_RECORD := record
export AGORA_PERSONAS := personas
export AGORA_MODELS := models
export AGORA_SCENARIO := scenario
export AGORA_JUDGE := judge
export AGORA_FACTCHECK := factcheck
export AGORA_MAX_CAST := max_cast
export AGORA_LEVEL := level
export AGORA_DURATION := duration
export AGORA_STYLE := style
export AGORA_BACKGROUND := background
export AGORA_SOURCE := source
export AGORA_PLAN_ONLY := plan_only
export AGORA_MAX_ROUNDS := max_rounds
export AGORA_VOICE := voice

# 列出所有命令
default:
    @just --list

# 列出 Agora 角色（含内置主持人 sorkin/dwarkesh/fridman/rogan、自定义 personas.json / AGORA_PERSONAS 与 AGORA_MODELS 覆盖）
speakers:
    @env -u AGORA_HOST -u AGORA_CAST -u AGORA_GUEST -u AGORA_FORMAT bun -e 'const { BUILTIN_HOSTS, BUILTIN_SPEAKERS, SPEAKERS } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); for (const [id,h] of Object.entries(BUILTIN_HOSTS)) { const tag = id === "sorkin" ? "[default host]" : "[host]"; console.log(id.padEnd(16), `${h.name} ${tag}`.padEnd(34), "{{ moderator_model }}"); } for (const [id,s] of Object.entries(SPEAKERS)) { const label = Object.hasOwn(BUILTIN_SPEAKERS, id) ? s.name : `${s.name} [custom]`; console.log(id.padEnd(16), label.padEnd(34), s.model); }'

# 开始 Agora 辩论：just cast=huang,amodei voice=qwen record=on debate "辩题" 1
debate topic="" rounds="3":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_JUDGE" in on|off) ;; *) echo "judge 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_FACTCHECK" in on|off) ;; *) echo "factcheck 请选择 on 或 off" >&2; exit 2 ;; esac
    extra_args=()
    host_append="$(AGORA_FORMAT=debate bun -e 'const { MODERATOR, buildHostAppendPrompt } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); const p = buildHostAppendPrompt(process.cwd(), MODERATOR); if (p) process.stdout.write(p);')"
    if [[ -n "$host_append" ]]; then
        extra_args=(--append-system-prompt "$host_append")
    fi
    topic="${1:-}"
    rounds="${2:-3}"
    if [[ -z "$topic" ]]; then
        read -r -p "辩题：" topic
        read -r -p "轮数 [$rounds]：" answer
        rounds="${answer:-$rounds}"
    fi
    AGORA_FORMAT=debate exec pi \
        --no-extensions --extension extensions/agora/index.ts \
        --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim \
        --model "{{ moderator_model }}" --thinking medium \
        --system-prompt prompts/moderator.md \
        ${extra_args[@]+"${extra_args[@]}"} \
        "/debate $rounds $topic"

# 开始 Agora 播客访谈：just guest=huang voice=qwen record=on podcast "主题" 6
podcast topic="" turns="6":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_JUDGE" in on|off) ;; *) echo "judge 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_FACTCHECK" in on|off) ;; *) echo "factcheck 请选择 on 或 off" >&2; exit 2 ;; esac
    extra_args=()
    host_append="$(AGORA_FORMAT=podcast bun -e 'const { MODERATOR, buildHostAppendPrompt } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); const p = buildHostAppendPrompt(process.cwd(), MODERATOR); if (p) process.stdout.write(p);')"
    if [[ -n "$host_append" ]]; then
        extra_args=(--append-system-prompt "$host_append")
    fi
    topic="${1:-}"
    turns="${2:-6}"
    if [[ -z "$topic" ]]; then
        read -r -p "主题：" topic
        read -r -p "问题数 [$turns]：" answer
        turns="${answer:-$turns}"
    fi
    AGORA_FORMAT=podcast exec pi \
        --no-extensions --extension extensions/agora/index.ts \
        --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim \
        --model "{{ moderator_model }}" --thinking medium \
        --system-prompt prompts/podcast-host.md \
        ${extra_args[@]+"${extra_args[@]}"} \
        "/podcast $turns $topic"

# 开始 Agora 董事会：just cast=huang,nadella,amodei boardroom "议题" 3
boardroom topic="" rounds="3":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_JUDGE" in on|off) ;; *) echo "judge 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_FACTCHECK" in on|off) ;; *) echo "factcheck 请选择 on 或 off" >&2; exit 2 ;; esac
    extra_args=()
    host_append="$(AGORA_FORMAT=boardroom bun -e 'const { MODERATOR, buildHostAppendPrompt } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); const p = buildHostAppendPrompt(process.cwd(), MODERATOR); if (p) process.stdout.write(p);')"
    if [[ -n "$host_append" ]]; then
        extra_args=(--append-system-prompt "$host_append")
    fi
    topic="${1:-}"
    rounds="${2:-3}"
    if [[ -z "$topic" ]]; then
        read -r -p "议题：" topic
        read -r -p "议程数 [$rounds]：" answer
        rounds="${answer:-$rounds}"
    fi
    AGORA_FORMAT=boardroom exec pi \
        --no-extensions --extension extensions/agora/index.ts \
        --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim \
        --model "{{ moderator_model }}" --thinking medium \
        --system-prompt prompts/boardroom-host.md \
        ${extra_args[@]+"${extra_args[@]}"} \
        "/boardroom $rounds $topic"

# 开始 Agora 创业路演（cast 第一位为创始人，其余为投资人）：just cast=huang,palihapitiya,gates pitch "创业项目" 2
pitch topic="" rounds="2":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_JUDGE" in on|off) ;; *) echo "judge 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_FACTCHECK" in on|off) ;; *) echo "factcheck 请选择 on 或 off" >&2; exit 2 ;; esac
    extra_args=()
    host_append="$(AGORA_FORMAT=pitch bun -e 'const { MODERATOR, buildHostAppendPrompt } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); const p = buildHostAppendPrompt(process.cwd(), MODERATOR); if (p) process.stdout.write(p);')"
    if [[ -n "$host_append" ]]; then
        extra_args=(--append-system-prompt "$host_append")
    fi
    topic="${1:-}"
    rounds="${2:-2}"
    if [[ -z "$topic" ]]; then
        read -r -p "路演项目：" topic
        read -r -p "问答轮数 [$rounds]：" answer
        rounds="${answer:-$rounds}"
    fi
    AGORA_FORMAT=pitch exec pi \
        --no-extensions --extension extensions/agora/index.ts \
        --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim \
        --model "{{ moderator_model }}" --thinking medium \
        --system-prompt prompts/pitch-host.md \
        ${extra_args[@]+"${extra_args[@]}"} \
        "/pitch $rounds $topic"

# 开始 Agora 渐进式学习播客：just guest=hassabis level=intermediate learn "Reinforcement learning from first principles"
learn topic="" turns="":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_JUDGE" in on|off) ;; *) echo "judge 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_FACTCHECK" in on|off) ;; *) echo "factcheck 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_LEVEL" in beginner|intermediate|advanced) ;; *) echo "level 请选择 beginner、intermediate 或 advanced" >&2; exit 2 ;; esac
    case "$AGORA_DURATION" in 10|30|60) ;; *) echo "duration 请选择 10、30 或 60" >&2; exit 2 ;; esac
    case "$AGORA_STYLE" in socratic|technical|storytelling) ;; *) echo "style 请选择 socratic、technical 或 storytelling" >&2; exit 2 ;; esac
    extra_args=()
    host_append="$(AGORA_FORMAT=learn bun -e 'const { MODERATOR, buildHostAppendPrompt } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); const p = buildHostAppendPrompt(process.cwd(), MODERATOR); if (p) process.stdout.write(p);')"
    if [[ -n "$host_append" ]]; then
        extra_args=(--append-system-prompt "$host_append")
    fi
    topic="${1:-}"
    turns="${2:-}"
    if [[ -z "$topic" ]]; then
        read -r -p "学习主题或资料路径/URL：" topic
        read -r -p "学习轮数 [按 duration=$AGORA_DURATION 自动]：" answer
        turns="${answer:-$turns}"
    fi
    if [[ -n "$turns" ]]; then
        cmd="/learn $turns $topic"
    else
        cmd="/learn $topic"
    fi
    AGORA_FORMAT=learn exec pi \
        --no-extensions --extension extensions/agora/index.ts \
        --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim \
        --model "{{ moderator_model }}" --thinking medium \
        --system-prompt prompts/learn-host.md \
        ${extra_args[@]+"${extra_args[@]}"} \
        "$cmd"

# 开始 Agora 圆桌沙龙：just personas=personas.example.json cast=feynman,hassabis,munger,huang voice=qwen record=on salon "主题" 3
salon topic="" rounds="3":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_JUDGE" in on|off) ;; *) echo "judge 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_FACTCHECK" in on|off) ;; *) echo "factcheck 请选择 on 或 off" >&2; exit 2 ;; esac
    extra_args=()
    host_append="$(AGORA_FORMAT=salon bun -e 'const { MODERATOR, buildHostAppendPrompt } = await import("./extensions/agora/speakers.ts").catch(e => { console.error(e.message); process.exit(2) }); const p = buildHostAppendPrompt(process.cwd(), MODERATOR); if (p) process.stdout.write(p);')"
    if [[ -n "$host_append" ]]; then
        extra_args=(--append-system-prompt "$host_append")
    fi
    topic="${1:-}"
    rounds="${2:-3}"
    if [[ -z "$topic" ]]; then
        read -r -p "圆桌主题：" topic
        read -r -p "轮数 [$rounds]：" answer
        rounds="${answer:-$rounds}"
    fi
    AGORA_FORMAT=salon exec pi \
        --no-extensions --extension extensions/agora/index.ts \
        --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim \
        --model "{{ moderator_model }}" --thinking medium \
        --system-prompt prompts/salon-host.md \
        ${extra_args[@]+"${extra_args[@]}"} \
        "/salon $rounds $topic"

# 生成 Agora 多集播客课程：just level=intermediate course "Transformer 架构与大语言模型" 6
course topic="" count="6":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_LEVEL" in beginner|intermediate|advanced) ;; *) echo "level 请选择 beginner、intermediate 或 advanced" >&2; exit 2 ;; esac
    case "$AGORA_DURATION" in 10|30|60) ;; *) echo "duration 请选择 10、30 或 60" >&2; exit 2 ;; esac
    case "$AGORA_STYLE" in socratic|technical|storytelling) ;; *) echo "style 请选择 socratic、technical 或 storytelling" >&2; exit 2 ;; esac
    case "$AGORA_PLAN_ONLY" in on|off) ;; *) echo "plan_only 请选择 on 或 off" >&2; exit 2 ;; esac
    topic="${1:-}"
    count="${2:-6}"
    if [[ -z "$topic" ]]; then
        read -r -p "课程主题：" topic
        read -r -p "课程集数 [$count]：" answer
        count="${answer:-$count}"
    fi
    AGORA_MODERATOR_MODEL="{{ moderator_model }}" exec bun scripts/run-course.ts "$topic" "$count"

# 仅规划 Agora 课程大纲（不立即生成剧集）：just course-plan "Transformer 架构与大语言模型" 6
course-plan topic="" count="6":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_LEVEL" in beginner|intermediate|advanced) ;; *) echo "level 请选择 beginner、intermediate 或 advanced" >&2; exit 2 ;; esac
    case "$AGORA_DURATION" in 10|30|60) ;; *) echo "duration 请选择 10、30 或 60" >&2; exit 2 ;; esac
    case "$AGORA_STYLE" in socratic|technical|storytelling) ;; *) echo "style 请选择 socratic、technical 或 storytelling" >&2; exit 2 ;; esac
    topic="${1:-}"
    count="${2:-6}"
    if [[ -z "$topic" ]]; then
        read -r -p "课程主题：" topic
        read -r -p "课程集数 [$count]：" answer
        count="${answer:-$count}"
    fi
    AGORA_PLAN_ONLY=on AGORA_MODERATOR_MODEL="{{ moderator_model }}" exec bun scripts/run-course.ts "$topic" "$count"

# 恢复未完成或失败的 Agora 课程：just course-resume courses/2026-...
course-resume dir:
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_RECORD" in ""|on|off) ;; *) echo "record 请选择 on 或 off" >&2; exit 2 ;; esac
    case "$AGORA_LEVEL" in beginner|intermediate|advanced) ;; *) echo "level 请选择 beginner、intermediate 或 advanced" >&2; exit 2 ;; esac
    case "$AGORA_DURATION" in 10|30|60) ;; *) echo "duration 请选择 10、30 或 60" >&2; exit 2 ;; esac
    case "$AGORA_STYLE" in socratic|technical|storytelling) ;; *) echo "style 请选择 socratic、technical 或 storytelling" >&2; exit 2 ;; esac
    AGORA_MODERATOR_MODEL="{{ moderator_model }}" exec bun scripts/run-course.ts --resume "$1"

# 启动 Agora Autonomous Studio：根据自然语言目标自动规划、研究、录制并产出交付物
studio goal="":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    case "$AGORA_PLAN_ONLY" in on|off) ;; *) echo "plan_only 请选择 on 或 off" >&2; exit 2 ;; esac
    goal="${1:-}"
    if [[ -z "$goal" ]]; then
        read -r -p "Studio 目标：" goal
    fi
    AGORA_MODERATOR_MODEL="{{ moderator_model }}" exec bun scripts/run-studio.ts "$goal"

# 执行已审阅的 Studio 方案（不重新规划）：just studio-run studio/2026-...-my-goal
studio-run dir:
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    AGORA_MODERATOR_MODEL="{{ moderator_model }}" exec bun scripts/run-studio.ts --run "$1"

# 仅规划 Agora Studio 方案（不立即录制）：just studio-plan "Decide whether to open-source our SDK"
studio-plan goal="":
    #!/usr/bin/env bash
    set -euo pipefail
    case "$AGORA_VOICE" in on|edge|qwen|off) ;; *) echo "voice 请选择 on、edge、qwen 或 off" >&2; exit 2 ;; esac
    goal="${1:-}"
    if [[ -z "$goal" ]]; then
        read -r -p "Studio 目标：" goal
    fi
    AGORA_PLAN_ONLY=on AGORA_MODERATOR_MODEL="{{ moderator_model }}" exec bun scripts/run-studio.ts "$goal"

# 准备 Qwen3-TTS 参考音频与逐字稿：just voice-prep path/to/clip.mp4 huang
voice-prep input slot:
    exec uv run --script scripts/voice-prep.py "$1" "$2"

# 运行测试
test:
    bun test
    uv run --script tests/test_qwen.py
    uv run --script tests/test_voice_prep.py

# ---- 互动课程（lessons/）。原模板里的 course 与 Agora 的 course 重名，这里改叫 lessons ----

# 启动互动课程（含 AI 助教）；加 --lecture [AG02] 让 AI 讲师开讲。如：just lessons --lecture AG01
[continue]
lessons *args:
    cd lessons && uv run --no-project python tools/course.py "$@"

# AI 讲师开讲（课程服务已在另一个终端运行时用），如：just lecture AG02 --from s3
[continue]
lecture lesson *args:
    cd lessons/lecturer && uv run lecturer.py run "$@"

# 预合成 AI 讲师音频；不写课号 = 全部。如：just lecture-audio AG02
lecture-audio *lessons:
    cd lessons/lecturer && uv run lecturer.py audio "$@"

# 讲稿自检（不用启动服务，不调用模型）；不写课号 = 全部。如：just lecture-check AG02 --readouts
lecture-check *args:
    cd lessons/lecturer && uv run lecturer.py check "$@"
