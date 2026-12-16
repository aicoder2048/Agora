# Agora

默认由 Andrew Ross Sorkin（`host=sorkin`）主持多角色英语对话节目，内置 **4 位专职主持人**（`sorkin` Andrew Ross Sorkin、`dwarkesh` Dwarkesh Patel、`fridman` Lex Fridman、`rogan` Joe Rogan），并支持通过 `host=<id>` 切换为任意内置或自定义角色担任主持人；支持**辩论（debate）**、**一对一播客访谈（podcast）**、**董事会（boardroom）**、**创业路演（pitch）**、**渐进式学习播客（learn）**与**圆桌沙龙（salon）**六种格式，并内置**多集播客课程生成器（course / course-plan）**。你可以用任意语言给出主题，或直接传入本地文件、目录、PDF 与网页 URL 作为参考资料，自由组合内置或自定义角色，开启观众提问、实时事实核查、独立 AI 裁判、隐藏目标与动态危机剧本，并导出完整文字稿、学习笔记、测验题与 MP3 音频。所有角色和发言均为 AI 模拟。交互式使用指南与学习手册见 [playbook.html](playbook.html)。

在 Apple Silicon Mac 上，先配置 Pi 的模型访问权限，安装 just、Bun、FFmpeg 和 [uv](https://docs.astral.sh/uv/)。默认语音还需安装 `edge-tts`。交互模式用 macOS 自带的 `afplay` 播放。

## 快速开始与节目导出

```sh
cd ~/Python/Playground/Agora
just speakers
just cast=huang,rubio voice=qwen record=on debate "Should schools set aside one day a week for student projects?" 1
```

等最后一段语音播放完毕，界面会显示保存路径。每次录制都在 `episodes/` 下新建独立目录：

- `transcript.md` 按发言顺序记录开场、提问、回答和总结，并在启用对应功能时附上观众提问、事实核查报告、AI 裁判评判与参考资料索引。
- `study-notes.md` 与 `quiz.md`（学习模式下录制或运行 `/notes`、`/quiz` 时生成）分别提供核心要点、概念梳理、常见误区及带答案解析的测验题。
- `episode.mp3` 依次拼接已生成的语音。静音或缺少任一段音频时，只导出文字稿。
- `record` 默认为 `off`。录制选项仅控制 Agora 的节目导出，Pi 仍按自己的会话设置保存记录。

## 六种节目格式

### 1. 辩论（debate）

```sh
just debate "Does a four-day work week work?"
just cast=amodei,hassabis,pichai voice=qwen debate "Who should pay for AI research?" 2
just cast=trump,obama,huang,amodei,gates,rubio,vance max_cast=unlimited voice=off debate "AI 监管" 1
```

`cast` 使用逗号分隔的唯一 ID，默认是 `trump,obama`。默认最多 6 位辩手，可通过 `max_cast=8` 或 `max_cast=unlimited`（环境变量 `AGORA_MAX_CAST`）放宽人数上限。在同一场 Pi 会话中输入 `/debate [轮数] 新辩题` 可沿用原名单。默认 3 轮（1–10 轮），每轮每人发言一次，主持人轮换首位发言者。

### 2. 播客访谈（podcast）

```sh
just guest=huang voice=qwen record=on podcast "What happens when computing becomes cheap?" 6
just guest=amodei voice=off podcast "AI 安全与竞争"
```

`guest` 从 `just speakers` 名单中选择 1 位嘉宾，默认是 `huang`。在同一场 Pi 会话中输入 `/podcast [问题数] 主题` 可沿用原嘉宾，默认 6 个问题（1–20 问）。

### 3. 董事会（boardroom）

```sh
just cast=huang,nadella,amodei voice=off boardroom "Should we double next-gen compute capex?" 3
```

结构化议程讨论：首轮界定问题与目标、中间轮次权衡风险与取舍、末轮给出表决立场与执行条件。默认 3 项议程（1–10 项），会话内可用 `/boardroom [议程数] 议题` 重开。

### 4. 创业路演（pitch）

```sh
just cast=huang,palihapitiya,gates voice=off pitch "AI-native ERP for mid-market manufacturers" 2
```

`cast` 第一位为**创始人**，其余为**投资人**。流程固定为：创始人路演 → N 轮投资人问答与创始人回应（默认 2 轮，1–6 轮）→ 投资人最终投资/放弃表决。会话内可用 `/pitch [问答轮数] 创业项目` 重开。

### 5. 渐进式学习播客（learn）与资料研读

```sh
just guest=hassabis level=intermediate duration=30 style=socratic record=on learn "Reinforcement learning from first principles"
just guest=huang level=beginner background="frontend engineer" style=storytelling voice=off learn "GPU 架构与 CUDA 原理"
just guest=amodei source=README.md record=on voice=off learn "How Agora works" 4
# 直接传入 PDF、本地文件/目录或网页 URL（自动识别资料源并以资料标题作为主题）
just learn paper.pdf
just learn ./research-notes/
just learn "https://arxiv.org/abs/1706.03762"
```

主持人按照渐进式学习路线图（Intuition → Fundamentals → Mechanics → Deep Dive → Alternatives & Tradeoffs → Misconceptions → Application → Recap）引导受访专家循序渐进讲解，并在结束时总结 5 条核心要点：

- `level`（`AGORA_LEVEL`）：难度级别，可选 `beginner`、`intermediate`（默认）、`advanced`。
- `duration`（`AGORA_DURATION`）：目标时长（分钟），可选 `10`（4 轮）、`30`（默认，8 轮）、`60`（12 轮）；也可在命令末尾显式指定轮数（1–20 轮）。
- `style`（`AGORA_STYLE`）：讲解风格，可选 `socratic`（默认）、`technical`、`storytelling`。
- `background`（`AGORA_BACKGROUND`）：可选的听众背景说明，帮助专家调整类比和前置知识假设。
- `source`（`AGORA_SOURCE`）：NotebookLM 风格的资料源，支持单个或逗号分隔的本地文本/代码文件、目录、PDF（需 `pdftotext` 或 Python `pypdf`）及网页 URL；若未设置 `source` 而直接把文件路径/目录/URL 传给 `just learn` 或 `/learn`，会自动识别并加载，并在发言与笔记中以 `[S1]`、`[S2]` 引用来源。
- **学习笔记与测验**：开启 `record=on` 后，学习节目结束时会自动在同一期 `episodes/` 目录下生成 `study-notes.md` 与 `quiz.md`；会话中也可随时输入 `/notes` 或 `/quiz` 手动生成。

### 6. 圆桌沙龙（salon）

```sh
just personas=personas.example.json cast=feynman,hassabis,munger,huang voice=qwen record=on salon "How breakthroughs happen at the intersection of physics, biology, and AI" 3
just cast=hassabis,huang,gates voice=off salon "The future of scientific discovery with AI collaborators"
```

跨学科协作式多嘉宾对谈：2 位及以上思想者围绕共同主题展开思想共创，而非对抗辩论或强行表决。默认 3 轮（1–10 轮），按阶段推进（多元视角 → 思想碰撞 → 融会贯通），鼓励嘉宾彼此倾听、延展与串联不同学科洞见。会话内可用 `/salon [轮数] 主题` 重开。

### 多集播客课程生成器（course / course-plan）

```sh
# 仅规划课程大纲，审阅后再决定是否全集录制
just level=intermediate style=socratic course-plan "Transformer architecture and LLMs" 6
# 规划并依次生成连贯的多集学习播客（每集自动承接前序集数摘要，避免重复讲解）
just level=intermediate duration=30 record=on voice=off course "Modern Distributed Systems" 4
just guest=hassabis source=./papers/ record=on course "Reinforcement Learning Foundations" 5
```

- `just course-plan "主题" [集数]`（或 `just plan_only=on course ...`）：调用课程规划师生成 2–12 集（默认 6 集）的结构化大纲，保存到 `courses/<时间戳>-<slug>/syllabus.md` 与 `course.json`。
- `just course "主题" [集数]`：在规划大纲后，依次以 `learn` 模式生成第 01..N 集，自动注入前置集数连续性摘要（`AGORA_PRIOR_CONTEXT`），并在每集完成后更新 `syllabus.md` 中的文字稿、音频、学习笔记与测验题链接。支持 `level`、`duration`、`style`、`background`、`source`、`guest`（默认按每集 `suggestedGuest` 或 `huang` 选择）、`record` 与 `voice`。

## 切换主持人（Switchable Host）与自定义角色（Personas）

Agora 内置 **4 位专职主持人**（默认模型 `openai-codex/gpt-6.3-astra`，`--thinking medium`）：

- `sorkin`（默认）：**Andrew Ross Sorkin** — 锐利紧凑的财经/媒体访谈与辩论主持风格
- `dwarkesh`：**Dwarkesh Patel** — 深度研读、第一性原理追问与长篇学术/科技对谈风格
- `fridman`：**Lex Fridman** — 沉静哲思、长镜头工程与人文跨学科对话风格
- `rogan`：**Joe Rogan** — 轻松开放、直觉好奇的自由漫谈与追问风格

此外，也可通过 `host=<id>`（环境变量 `AGORA_HOST`）将任意内置或自定义角色切换为主持人（所选角色主持人不能同时出现在 `cast` 或 `guest` 中）：

```sh
just host=dwarkesh guest=hassabis level=intermediate duration=30 style=socratic learn "Reinforcement learning from first principles"
just personas=personas.example.json host=fridman cast=feynman,hassabis,munger,huang voice=off salon "How breakthroughs happen at the intersection of physics, biology, and AI" 3
just host=rogan guest=huang voice=off podcast "What happens when computing becomes cheap?" 6
just host=obama cast=huang,amodei voice=off debate "Should frontier AI models be open weights?" 2
just personas=personas.example.json host=feynman guest=huang learn "How GPUs and CUDA work from first principles"
```

在项目根目录放置 `personas.json`，或通过 `personas=<路径>`（环境变量 `AGORA_PERSONAS`）加载自定义角色配置（格式参见 [personas.example.json](personas.example.json)，内置 `feynman`、`buffett`、`munger`、`jobs` 四位示例角色）。支持数组、`{ "personas": [...] }` 或以 ID 为键的对象，可使用外部提示词文件（`prompt`）或内联提示词（`inlinePrompt: true` / `promptText`），也可覆盖内置角色的模型或音色。

```sh
just personas=personas.example.json speakers
just personas=personas.example.json cast=feynman,buffett voice=off debate "Is AI a bubble?" 2
just personas=personas.example.json guest=munger learn "Mental models for long-term decisions"
just personas=personas.example.json guest=jobs learn "Taste, craft, and product focus"
```

## 观众互动、实时事实核查与 AI 裁判

- **观众提问**：节目进行中在 Pi 内输入 `/ask <问题>` 或 `/ask @huang <问题>` 将问题加入队列，主持人会在下一轮自然引入并追问，导出时附在 `transcript.md`。
- **实时事实核查**：启动时设置 `factcheck=on`（`AGORA_FACTCHECK=on`），或在会话中输入 `/factcheck` 随时开关。每次发言后异步核查关键事实主张，发现存疑之处会提示主持人追问并写入文字稿附录。
- **独立 AI 裁判**：启动时设置 `judge=on`（`AGORA_JUDGE=on`）可在节目结束时自动评分并宣布胜出者；也可随时输入 `/judge` 手动触发评判，结果会写入 `transcript.md`。

```sh
just cast=huang,amodei judge=on factcheck=on record=on voice=off debate "Open weights vs closed frontier models" 2
```

## 隐藏目标与动态危机剧本（Scenarios）

通过 `scenario=<路径>`（`AGORA_SCENARIO`）加载 JSON 剧本文件（示例见 [scenarios/example-ai-crisis.json](scenarios/example-ai-crisis.json)），或在会话中使用 `/scenario <路径>` 载入、`/event <突发新闻标题>` 随时注入突发事件：

- `briefing` 为所有参与者共享的背景简报。
- `objectives` 为按角色 ID 隔离的**私密目标**，仅注入该角色自己的提示词，不会暴露给其他角色或导出到文字稿。
- `events` 按轮次自动触发突发事件，连同 `/event` 注入的实时消息一起推送给主持人与后续发言者。

```sh
just cast=huang,amodei,rubio scenario=scenarios/example-ai-crisis.json judge=on record=on voice=off debate "Emergency AI Chip Export Controls" 3
```

## 选择语音与授权录音

- `voice=on` 或 `voice=edge` 使用在线 Edge TTS 预置音色。发言文字会发送给 Edge。
- `voice=qwen` 用本地 Qwen3-TTS 生成英语语音。首次运行时，uv 准备 Python 环境，MLX 下载所需的 Qwen3-TTS 1.7B 量化模型和 Whisper large-v3-turbo。参考录音和逐字稿仅在本机使用。
- `voice=off` 关闭语音。会话中输入 `/voice` 可切换语音开关，关闭时会中止正在播放和等待合成的片段。

两种引擎都使用 FFmpeg 将响度调整到约 −20 LUFS，目标真峰值上限为 −1.5 dBTP。Qwen 每段最多 50 个单词，默认合成两次并经 Whisper 回听质检，三次均未达标时自动关闭语音并继续文字节目。

在 `voices/` 中放入同名的单人 WAV 和 UTF-8 逐字稿（如 `voices/huang.wav` 与 `voices/huang.txt`，主持人使用 `moderator`）。没有这两个文件时使用 Qwen 预置音色，只缺一个文件则报错。分享节目时请保留 AI 模拟声明。

## 测试

`just test` 运行 Bun 和 Python 测试，涵盖角色加载与人数校验、多格式状态机、观众队列、剧本与私密目标隔离、裁判与事实核查、音频排序、重试、响度及 MP3 导出。测试需要 FFmpeg，无需下载语音模型。
