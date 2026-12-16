# Agora

默认由 Andrew Ross Sorkin（`host=sorkin`）主持多角色对话节目，内置 4 位专职主持人（`sorkin`、`dwarkesh`、`fridman`、`rogan`），并支持通过 `host=<id>`（`AGORA_HOST`）切换为任意内置或自定义角色担任主持人；支持六种格式：**辩论（debate）**、**一对一播客访谈（podcast）**、**董事会（boardroom）**、**创业路演（pitch）**、**渐进式学习播客（learn）**与**圆桌沙龙（salon）**，以及**多集播客课程生成器（course / course-plan）**。支持内置及自定义角色（`personas.json` / `AGORA_PERSONAS`）、任意参与者数量（`AGORA_MAX_CAST`）、资料研读与引用（`AGORA_SOURCE` / 自动识别本地文件、目录、PDF 与 URL）、学习笔记与测验导出（`study-notes.md` / `quiz.md` / `/notes` / `/quiz`）、观众互动（`/ask`）、实时事实核查（`AGORA_FACTCHECK` / `/factcheck`）、独立 AI 裁判（`AGORA_JUDGE` / `/judge`）、私密目标与动态剧本（`AGORA_SCENARIO` / `/scenario` / `/event`）以及 MP3 + 文字稿导出。所有角色均由 AI 模拟。交互式指南见 `playbook.html`。

## 语言与流程

- 辩题、议题、路演项目或访谈主题可以使用任何语言。开场、提问、回答和总结都用英语，中文用于界面与提示。主持人在开场时说明所有发言均为 AI 模拟。
- 辩论模式（`/debate [轮数] 辩题`）：用 `cast` 选人，默认 `trump,obama`、3 轮（默认最多 6 人，可通过 `AGORA_MAX_CAST` 调整）。每轮每位辩手各发言一次。
- 播客模式（`/podcast [问题数] 主题`）：用 `guest` 选 1 位嘉宾，默认 `huang`、6 个问题。主持人一对一追问。
- 董事会模式（`/boardroom [议程数] 议题`）：用 `cast` 选出至少 2 位高管，默认 3 项议程（界定问题 → 权衡取舍 → 最终表决）。
- 创业路演模式（`/pitch [问答轮数] 创业项目`）：`cast[0]` 为创始人，其余为投资人，固定经过路演 → N 轮问答（默认 2 轮）→ 投资人最终表决。
- 渐进式学习模式（`/learn [轮数] 主题或资料路径/URL`）：用 `guest` 选 1 位专家，配合 `AGORA_LEVEL`（`beginner|intermediate|advanced`）、`AGORA_DURATION`（`10|30|60`，对应默认 4/8/12 轮）、`AGORA_STYLE`（`socratic|technical|storytelling`）、`AGORA_BACKGROUND` 与 `AGORA_SOURCE`（或直接将 PDF/文件/目录/URL 作为参数自动识别）按阶段推进讲解，结束时总结 5 条要点，并在录制模式下自动生成 `study-notes.md` 与 `quiz.md`。
- 圆桌沙龙模式（`/salon [轮数] 主题`）：用 `cast` 选出至少 2 位嘉宾，默认 3 轮（1–10 轮），按阶段（多元视角 → 思想碰撞 → 融会贯通）开展跨学科协作式对谈与思想共创。
- 多集课程生成（`just course` / `just course-plan`）：由 `scripts/run-course.ts` 规划 2–12 集大纲保存到 `courses/<时间戳>-<slug>/`，可选 `AGORA_PLAN_ONLY=on` 仅审阅大纲，否则依次以 RPC 运行 `learn` 模式并注入 `AGORA_PRIOR_CONTEXT` 保持跨集连贯。
- 主持人内置 4 位专职角色：`sorkin`（Andrew Ross Sorkin，默认）、`dwarkesh`（Dwarkesh Patel）、`fridman`（Lex Fridman）与 `rogan`（Joe Rogan），默认模型 `openai-codex/gpt-6.3-astra`、`--thinking medium`；也可通过 `host=<id>`（`AGORA_HOST`）指定任意内置或自定义角色主持（角色主持人不可与 `cast`/`guest` 重复，如 `just host=dwarkesh guest=hassabis learn "..."`、`just host=fridman cast=feynman,hassabis,munger,huang salon "..."`、`just host=rogan guest=huang podcast "..."` 或 `just host=obama cast=huang,amodei debate "..."`）。主持人用 `speak` 工具请角色逐一发言。角色只回答当前问题。全部轮次或环节结束后，主持人总结并结束节目；若开启 `AGORA_JUDGE=on` 则自动触发 AI 裁判。
- 会话内命令：`/voice`（开关语音）、`/ask [@speaker] <问题>`（观众提问）、`/factcheck`（开关事实核查）、`/judge`（立即评判）、`/scenario <路径>`（加载剧本）、`/event <突发事件>`（注入突发新闻）、`/notes` 与 `/quiz`（学习模式下生成学习笔记与测验题）。

## 项目结构

- `prompts/` 存放各角色及格式的系统提示词，包括 `moderator.md`、`podcast-host.md`、`podcast-guest.md`、`boardroom-host.md`、`pitch-host.md`、`pitch-guest.md`、`learn-host.md`、`learn-guest.md`、`salon-host.md`、`salon-guest.md`、`study-notes.md`、`course-planner.md`、`judge.md`、`factchecker.md`。主持人模型及 CLI 变量在 `justfile` 中配置。
- `personas.example.json` 提供自定义角色示例（含 `feynman`、`buffett`、`munger`、`jobs`）；`scenarios/example-ai-crisis.json` 提供带私密目标与分轮突发事件的剧本示例；`playbook.html` 提供交互式使用与学习手册。
- `scripts/run-course.ts` 驱动多集播客课程规划与顺序录制。
- `extensions/debate/` 由 Pi 显式加载：
  - `speakers.ts` 管理内置与自定义角色加载、校验、`AGORA_MAX_CAST` 与格式解析（含 `learn` 与 `salon`）。
  - `debate.ts`、`podcast.ts`、`formats.ts`、`learn.ts` 分别实现辩论、播客、董事会/路演/圆桌沙龙与渐进式学习状态机及格式元数据。
  - `sources.ts` 实现本地文件、目录、PDF 与 URL 资料摄取及 `[S1]..[Sn]` 引用分块；`study.ts` 实现 `study-notes.md` 与 `quiz.md` 生成；`course.ts` 实现课程大纲规划、Markdown 课程手册与跨集连续性上下文。
  - `audience.ts` 管理观众提问队列；`scenario.ts` 管理剧本、角色隔离的私密目标与突发事件。
  - `judge.ts` 与 `factcheck.ts` 分别实现独立 AI 裁判与实时事实核查。
  - `run.ts` 启动角色子进程（支持文件提示词与内联 `promptText`）；`index.ts` 与 `render.ts` 实现命令、工具与 TUI。
  - `voice.ts` 管理播放队列，`qwen.ts` 与本地 `qwen.py` 通信，`episode.ts` 导出文字稿（含附录与附加文件）与 MP3。
- `voices/` 存放本地参考录音和逐字稿，`episodes/` 存放单期导出文件，`courses/` 存放多集课程大纲与进度。均不纳入版本控制。
- 用 `just test` 运行测试。启动示例见 README.md。
