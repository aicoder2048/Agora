# Agora：多智能体 Pi 演播室架构与工程白皮书

**文档版本：** 2.0  
**日期：** 2026 年 12 月 17 日  
**代码仓库：** `Agora`（`extensions/agora/`、`prompts/`、`scripts/`、`tests/`）  
**输出格式：** Markdown（`agora-technical-paper.zh.md`）、HTML（`agora-technical-paper.zh.html`）、PDF（`agora-technical-paper.zh.pdf`）；英文版见 `agora-technical-paper.{md,html,pdf}`

---

## 摘要

Agora 是一个基于 Pi 编程智能体运行时（`pi`）、Bun、TypeScript 以及本地 Apple Silicon MLX 语音合成构建的本地优先（local-first）多智能体对话、推演与自主研究演播室。与把所有角色塞进单一共享内存对话循环的常见方案不同，Agora 在操作系统进程边界上实施严格隔离与分级最小权限治理：全局仅有一个长生命周期的**主持人 Pi Agent（Host Pi Agent）**在交互终端或无头 RPC 会话中运行，持有 **5 个专用编排与核查工具**（`speak`、`search_source`、`stage_control`、`whiteboard`、`verify_claim`）；每一次嘉宾发言都会按需派生一个无状态子智能体 Pi 进程，仅开放 **2 个严格只读工具**（`calc` 与 `lookup_source`，经 `extensions/agora/speaker-tools.ts` 注入）；而全部 8 类评估、规划、研究与出版子智能体（裁判、事实核查、学习包、课程规划、自主制片人、收敛评估器、赛前研究员与赛后出版人）则始终运行在完全零工具（`--no-tools`）无状态沙箱中。

相较于 v1.0，v2.0 完整引入了三大核心能力体系：（1）**工程基座与语音体验**——Qwen3-TTS 声纹嵌入缓存（`_EMBEDDING_CACHE`）与 `session_start` 自动预热、一键语音素材准备脚本 `voice-prep.py`、TUI 实时遥测条（`SessionTelemetrySummary`）、`meta.json` 运行清单以及可断点续跑的多集课程（`just course-resume`）；（2）**Agentic 工具带**——主持人 5 工具编排体系（BM25 资料检索、舞台控场、共享白板 `W1..Wn`、盘中主动核查）与发言人 2 只读工具（零 `eval` 计算器与按需资料检索）；（3）**目标驱动的自主演播室**——通过 `just studio "<goal>"` 串联自主制片人、赛前研究员、收敛评估器与赛后出版人，从自然语言目标端到端产出决策备忘录、尽调问答、闪卡或综述简报。

本文系统阐述 Agora v2.0 的端到端执行工作流、三类 Pi Agent 与四大基石（模型、提示词工程、上下文工程与工具治理）、目标驱动自主演播室架构、数据与语音工程、终端用户界面（TUI）以及文档与 245 项自动化测试验证体系。

---

## 1. 端到端执行工作流

Agora 将“节目编排”“角色生成”与“自主制片/研究/出版”解耦为四个执行层级：**CLI 启动层（`justfile`）**、**主持人 Pi 会话与扩展层（`extensions/agora/index.ts`）**、**手动斜杠命令与 Agentic 工具调用循环**，以及**即时子智能体派生层（`run.ts`、辅助评估进程、可续跑课程 RPC 与自主演播室流水线）**。

```text
用户命令行（`just cast=huang,amodei voice=qwen debate "Topic" 3` / `just studio "<goal>"`）
   │
   ▼
[第 1 层：justfile 启动器与外围脚本]
   • 校验并导出环境变量：AGORA_HOST、AGORA_CAST、AGORA_GUEST、AGORA_FORMAT、
     AGORA_MODELS、AGORA_PERSONAS、AGORA_SCENARIO、AGORA_RECORD、AGORA_CONVERGENCE 等
   • 当 host != sorkin 时，通过 `bun -e` 预计算可选的 --append-system-prompt
   • 执行 `exec pi --no-extensions --extension extensions/agora/index.ts
       --tools speak,search_source,stage_control,whiteboard,verify_claim`
     并将初始斜杠命令（如 `/debate 3 Topic`）作为首条输入传入
   │
   ▼
[第 2 层：主持人 Pi Agent + Agora 扩展（extensions/agora/index.ts）]
   • 加载 `speakers.ts`（校验内置/自定义角色、名单人数、主持人冲突及模型覆盖）
   • `session_start` 钩子提前调用 `VoicePlayer.prewarm(slots)` 向 qwen.py 发送 `warmup` 预热声纹
   • 注册当前格式启动命令（/debate、/podcast、/boardroom、/pitch、/learn、/salon）
     及会话内实时控制命令（/voice、/ask、/scenario、/event、/factcheck、/judge、/notes、/quiz）
   • 注册 5 个主持工具：speak（串行）、search_source、stage_control、whiteboard、verify_claim
   │
   ▼
[第 3 层：回合循环（手动斜杠命令 → Agentic 5 工具编排 + 收敛评估）]
   • 斜杠命令初始化格式状态机，并发送带 `{ triggerTurn: true }` 的自定义启动消息
   • 主持人 LLM 发表开场白（经 `message_end` 钩子送入 VoicePlayer 朗读）
   • 主持人自主调用 `speak` 推进发言，并按需调用 `search_source`、`stage_control`、
     `whiteboard`（记录 W1..Wn）与 `verify_claim`（盘中核查）
   • 轮次边界且 `AGORA_CONVERGENCE=on`：派生 `critic.ts` 评估退出条件；
     达标（confidence >= 0.7）或达 maxRounds 时自动 `stageController.conclude()`，否则注入 `formatCriticHint()`
   │
   ▼
[第 4 层：即时子智能体派生（run.ts 与 8 类零工具辅助子进程）]
   • 发言人派生 `pi -p --mode json --no-session --no-extensions
       --extension extensions/agora/speaker-tools.ts --tools calc[,lookup_source]`
   • 通过 `proc.stdin.end(speakerMessage)` 写入动态用户提示词，必要时透传 `AGORA_SOURCE_INDEX`
   • 实时消费 JSON `text_delta` 事件流，经 `onUpdate` 刷新 TUI 卡片与实时遥测条
   • 将文本送入语音队列（VoicePlayer → Edge TTS 或本地带声纹缓存的 `qwen.py`）
   • 向主持人返回 `[角色名] <发言原文>\n\n[流程提示] <下一步指引 + 核查/收敛/事件/观众提示>`
   │
   ▼
[结束与导出（agent_settled 钩子 & 演播室出版人）]
   • `learn` 模式且 `record=on`：派生 `study.ts` 生成 `study-notes.md` 与 `quiz.md`
   • 开启 `AGORA_JUDGE=on`：派生 `judge.ts` 输出评分表与胜出裁决
   • 等待音频队列播放完毕，导出 `episodes/YYYY-MM-DD_HH-MM_<format>_<slug>/{transcript.md, meta.json, episode.mp3}`
     （`transcript.md` 附带白板 W1..Wn 摘要）
   • `just studio` 模式：派生 `research-publish.ts` 出版人生成目标交付物并写入 studio/ 与 episodes/
```

### 1.1 从 `just` 到 `pi`

每次交互式运行都始于 `justfile`。六个节目格式入口（`debate`、`podcast`、`boardroom`、`pitch`、`learn`、`salon`）与工具命令（`voice-prep`、`course`、`course-plan`、`course-resume`、`studio`、`studio-plan`）在启动 `pi` 之前完成四项确定性准备：

1. **环境变量校验：** 校验 `AGORA_VOICE`、`AGORA_RECORD`、`AGORA_JUDGE`、`AGORA_FACTCHECK`，以及学习/课程模式下的 `AGORA_LEVEL`、`AGORA_DURATION`、`AGORA_STYLE`。
2. **主持人身份解析：** 运行单行 Bun 脚本导入 `extensions/agora/speakers.ts` 中的 `MODERATOR` 与 `buildHostAppendPrompt`。当 `host=sorkin`（默认）时 `host_append` 为空；当选择 `dwarkesh`、`fridman`、`rogan` 或任意嘉宾角色兼任主持人时，`buildHostAppendPrompt` 生成身份覆盖指令并通过 `--append-system-prompt` 附加到基础主持提示词之后。
3. **交互式补全：** 若命令行未提供主题、目标或轮数，Bash 脚本在终端提示用户输入。
4. **进程替换（`exec pi`）：** 以 `--no-extensions --extension extensions/agora/index.ts` 启动 `pi`，关闭默认 skills、MCP 与 prompt templates，将工具白名单精确锁定为 `--tools speak,search_source,stage_control,whiteboard,verify_claim`，绑定格式主持系统提示词（`--system-prompt prompts/<format>-host.md`），并直接传入初始斜杠命令（如 `"/debate 3 Topic"`）。

### 1.2 手动斜杠命令与 Agentic 主持工具带

在运行中的 Pi 会话内，控制权在**人工斜杠命令**与**主持人 5 工具 Agentic 循环**之间交替：

- **格式启动命令（每个进程仅注册当前激活格式的命令）：** `/debate [轮数] <辩题>`、`/podcast [问题数] <主题>`、`/boardroom [议程数] <议题>`、`/pitch [问答轮数] <项目>`、`/learn [轮数] <主题或路径/URL>`、`/salon [轮数] <主题>`。触发后重置运行状态、初始化纯函数状态机与共享白板/控场器、按需创建 `Episode` 录制器、渲染开场横幅，并发送带 `{ triggerTurn: true }` 的自定义消息唤醒主持人 Agent。
- **会话内实时控制命令（始终可用）：** `/voice`（开关语音并中止当前队列）、`/ask [@speaker] <问题>`（入队观众提问）、`/scenario <路径>`（加载场景 JSON）、`/event <标题>`（盘中注入突发新闻）、`/factcheck`（开关每轮事实核查）、`/judge`、`/notes` 与 `/quiz`（手动触发裁判或学习包）。
- **主持人 5 工具带（`--tools speak,search_source,stage_control,whiteboard,verify_claim`）：**
  1. **`speak`（串行模式 `executionMode: "sequential"`）：** 校验发言次序、组装动态用户提示词并派生发言人子智能体；末尾附带 `[流程提示]` 汇总下一步指引、核查警告、收敛评估器提示、突发新闻与 `/ask` 观众提问。
  2. **`search_source`（`extensions/agora/source-index.ts`）：** 基于 BM25 算法并融合英文词干与中文双字（bigram）分词，对已摄取的 `[S1]..[Sn]` 资料分块执行低延迟关键词检索，供主持人精准引用原始依据。
  3. **`stage_control`（`extensions/agora/stage-control.ts`）：** 赋予主持人结构化控场动作——`grant_rebuttal`（授予即兴反驳机会，默认每场上限 2 次以防跑题）、`call_straw_poll`（发起即时意向表决）、`inject_pivot`（引导讨论转向新切入点）以及 `conclude`（提前或达标收尾，锁定后续发言并进入总结）。
  4. **`whiteboard`（`extensions/agora/whiteboard.ts`）：** 维护全场共享的结构化黑板条目 `W1..Wn`，支持记录核心主张（claim）、权衡取舍（tradeoff）、表决立场（vote）与待解问题（open question）；节目结束时自动以 Markdown 附录写入 `transcript.md`，并作为上下文提供给收敛评估器与赛后出版人。
  5. **`verify_claim`（`extensions/agora/factcheck.ts`）：** 允许主持人在任意时刻针对具体陈述发起盘中主动核查，底层通过 `currentSessionRound` 统一适配全部 6 种节目格式的轮次语义，而不必等待轮末自动核查。

### 1.3 即时子智能体派生、可续跑课程 RPC 与自主演播室

Agora v2.0 采用三类子智能体与无头编排模式：

1. **一次性无状态 JSON 子进程（`pi -p --mode json --no-session`）：**
   - `extensions/agora/run.ts`（`runDebater`）为每次发言派生独立 `pi` 进程，经 `--no-extensions --extension extensions/agora/speaker-tools.ts --tools calc[,lookup_source]` 仅注入 2 个只读工具（`calc` 与按需开启的 `lookup_source`），监听 stdout 的 `message_update` / `text_delta` 事件实时推流到 TUI，设置 5 分钟超时（`TIMEOUT_MS = 5 * 60_000`），最终返回 `{ text, usage }` 供遥测聚合。
   - `judge.ts`、`factcheck.ts`、`study.ts`、`course.ts`、`producer.ts`、`critic.ts`、`research-publish.ts`（研究员与出版人）共 8 类辅助子智能体统一经 `extensions/agora/utility-runner.ts`（`runUtilityPrompt`）派生，全部运行在完全零工具（`--no-tools --no-extensions --no-session`）沙箱内，配合严格 JSON Schema 系统提示词输出结构化结果。
2. **可断点续跑的多集课程 RPC（`scripts/run-course.ts`）：**
   - 运行 `just course` 或 `just course-plan` 时，`planCourse`（`course.ts`）规划 2–12 集课程大纲并写入 `courses/<时间戳>-<slug>/{course.json, syllabus.md}`。
   - v2.0 在 `course.ts` 中引入持久化进度 Schema，记录每集完成状态与导出路径；若中途因网络、配额或人工中断，运行 `just course-resume <dir>`（即 `bun scripts/run-course.ts --resume <dir>`）即可跳过已完成集数、从断点恢复，继续以无头 `pi --mode rpc`（开放全部 5 个主持工具）与 `AGORA_PRIOR_CONTEXT` 完成剩余集数并回填 `syllabus.md`。
3. **目标驱动的自主演播室（`scripts/run-studio.ts`）：**
   - 详见第 3 节。通过 `just studio "<goal>"` 与 `just studio-plan "<goal>"` 将一段自然语言目标自动转化为可审阅的 `StudioPlan`、赛前研究简报 `ResearchDossier`、收敛评估驱动的 RPC 演播录制与赛后目标交付物。

---

## 2. Pi Agent 的三类角色与四大基石

Agora 中的全部智能体按生命周期与权限边界划分为**三类 Pi Agent**，每一类都由四个显式契约精确界定：**模型（Model）**、**提示词工程（Prompt）**、**上下文工程（Context）**与**工具治理（Tools）**：

| Pi Agent 类别 | 生命周期与会话态 | 工具权限 | 核心职责与统一入口 |
| :--- | :--- | :--- | :--- |
| **1. 主 Agent / 主持人（Host）** | 长生命周期（交互式有状态，支持 `/tree` 分支恢复；课程/演播室为无头 `--mode rpc --no-session`） | **5 个编排与核查工具** | 主持开场、轮次控场、资料检索、共享白板与盘中核查（`justfile`、`extensions/agora/index.ts`） |
| **2. 子 Agent / 发言人（Speaker）** | 单次发言即生即灭（`-p --mode json --no-session`） | **2 个严格只读工具**（`calc`、`lookup_source`） | 以指定人设回应当前问题，零状态污染、不可递归派生（`extensions/agora/run.ts`） |
| **3. 子 Agent / 8 类后台评估与规划智能体** | 单次任务即生即灭（`-p --mode json --no-session`） | **0 工具（`--no-tools`）** | 裁判、事实核查、学习包、课程规划、自主制片、收敛评估、赛前研究与赛后出版；统一收口于 `extensions/agora/utility-runner.ts` |

### 2.1 模型配置（Model）

模型解析遵循按角色划分的确定性优先级链，允许在同一场节目中混用不同模型家族以减少观点趋同：

| Agent 角色 | 默认模型 | 默认思考深度 | 配置来源与覆盖优先级 |
| :--- | :--- | :--- | :--- |
| **主持人 / Moderator**（4 位内置主持人及角色客串主持人） | `openai-codex/gpt-6.3-astra` | `medium` | `justfile` 中的 `moderator_model` 变量（CLI 覆盖：`just moderator_model=<model> ...`）；多集课程与自主演播室通过 `AGORA_MODERATOR_MODEL` 透传。禁止通过 `AGORA_MODELS` 覆盖。 |
| **内置发言人**（13 位角色） | `BUILTIN_SPEAKERS` 中交替配置：`deepseek/deepseek-flash`（6 位）与 `openai-codex/gpt-6.3-astra`（7 位） | `medium` | 1）`speakers.ts` 中 `BUILTIN_SPEAKERS` 默认值 → 2）`personas.json` / `AGORA_PERSONAS` 中的 `model`/`thinking` → 3）环境变量 `AGORA_MODELS`（`id=model,id2=model2`，CLI `models=...`）。 |
| **自定义 / 演播室内联角色**（`personas.json` / `AGORA_PERSONAS`） | 未指定时默认 `deepseek/deepseek-flash`（`DEFAULT_MODEL`） | `medium`（`DEFAULT_THINKING`） | JSON 中的 `model` 与 `thinking` 字段（含 `StudioPlan.inlinePersonas` 物化出的 `personas.json`），运行时可被 `AGORA_MODELS` 覆盖。 |
| **8 类后台评估与规划子智能体**（`judge`、`factcheck`、`study`、`course`、`producer`、`critic`、`researcher`、`publisher`） | `openai-codex/gpt-6.3-astra`（单一事实来源 `DEFAULT_UTILITY_MODEL`，各模块 `DEFAULT_*_MODEL` 为其别名） | `medium`（`DEFAULT_UTILITY_THINKING`） | 由 `extensions/agora/utility-runner.ts` 统一解析：`显式参数 options.model / options.thinking > 环境变量 AGORA_UTILITY_MODEL / AGORA_UTILITY_THINKING > 默认常量`；全部支持测试时注入 `runner` 跳过子进程派生。 |

**内置发言人默认模型分布：** `trump`、`amodei`、`huang`、`zuckerberg`、`palihapitiya`、`vance`（6 位）默认使用 `deepseek/deepseek-flash`；`obama`、`pichai`、`hassabis`、`nadella`、`gates`、`gu`、`rubio`（7 位）默认使用 `openai-codex/gpt-6.3-astra`。

**`loadSpeakers()`（`extensions/agora/speakers.ts`）加载顺序：** 先浅拷贝 `BUILTIN_SPEAKERS` → 再加载显式 `AGORA_PERSONAS` 或根目录 `personas.json`（同名内置角色保留未覆盖字段，新角色回退到 `DEFAULT_MODEL` / `DEFAULT_THINKING`）→ 最后应用 `AGORA_MODELS` 覆盖，确保命令行覆盖拥有最高优先级。

### 2.2 提示词工程（Prompt）：系统提示词分层、缓存稳定性与当轮指令

在架构设计上，Agora 严格区分**指令契约（Prompt Engineering）**与**动态上下文编排（Context Engineering）**（详见专文 `docs/agentic-engineering/prompt-context-engineering.md`）：

- **System Prompt（稳定指令契约）：** `prompts/` 目录下的全部 **33 个 Markdown 文件**均为静态系统提示词，只承载跨轮稳定不变的身份、格式规则、安全边界与 JSON 输出 Schema。
- **User Prompt（当轮触发意图）：** 仅指当次唤醒推理的核心指令——对主持人是用户输入的 `/debate`、`/ask` 或 `just studio "<goal>"`；对发言人是主持人当前抛出的**那一句问题（`question`）**；对 8 类后台子智能体是单次评估/规划/出版的任务指令。

#### A. 系统提示词分层（`--system-prompt` + `--append-system-prompt`）

| Agent 角色 | 基础 `--system-prompt` | 附加 `--append-system-prompt` |
| :--- | :--- | :--- |
| **默认主持人（`sorkin`）** | `prompts/<format>-host.md`（辩论模式为 `moderator.md`） | 无 |
| **切换主持人（非 `sorkin`）** | `prompts/<format>-host.md` | `buildHostAppendPrompt()`：包装 `prompts/hosts/<id>.md`（或客串角色的 `prompt`/`promptText`）并加入 `Host Identity Override` 指令，保留格式规则与 5 工具流程 |
| **发言人（`debate`、`boardroom`）** | `SPEAKERS[id].promptText ?? resolve(root, SPEAKERS[id].prompt)` | `buildSpeakerSystemAppend()`：注入 `SPEAKER_TRUST_BOUNDARY_PROMPT`（XML 不可信数据边界声明）与可选角色隔离 `<private_objective>` |
| **发言人（`podcast`、`pitch`、`learn`、`salon`）** | `SPEAKERS[id].promptText ?? resolve(root, SPEAKERS[id].prompt)` | `buildSpeakerSystemAppend()`：合并格式嘉宾叠层（`prompts/<format>-guest.md`）+ `SPEAKER_TRUST_BOUNDARY_PROMPT` + 可选 `<private_objective>` |
| **8 类评估 / 规划 / 研究 / 出版子智能体** | `prompts/judge.md`、`factchecker.md`、`study-notes.md`、`course-planner.md`、`producer.md`、`goal-critic.md`、`researcher.md`、`publisher.md` | 无（统一由 `utility-runner.ts` 的 `buildUtilityPiArgs()` 装配） |

#### B. 什么该进 `system`，什么绝不能进 `system`（Prompt Caching 与防注入准则）

决定内容放入 `system` 还是其他消息槽位（`user` / `assistant` / `tool`），遵循两条工程铁律：

1. **维护 Prompt Caching 命中率：** KV / Prefix Cache 按消息前缀逐 Token 匹配。`system` 槽位只放**多轮恒定不变**的身份、规则、工具契约与 Schema；严禁把每轮递增的对话历史、轮次编号、动态检索片段或时间戳拼进 `system`，否则每轮都会击穿系统前缀缓存，导致 TTFT 上升与输入 Token 成本飙升。
2. **防范间接提示词注入（Indirect Prompt Injection）：** `system` 拥有最高指令权威。外部 PDF/网页原文、其他辩手的发言、观众提问与盘中突发新闻均属于**不可信外部数据**，绝不能抬升到 `system` 槽位，否则他人发言中一旦出现诱导性指令，模型极易将其误判为系统规则并服从。

### 2.3 上下文工程（Context）：物理槽位映射、无状态物化与窗口治理

底层 LLM 协议只有 `system`、`user`、`assistant`、`tool` 四种物理消息角色，**并不存在独立的 `context` 角色**。因此，Agora 的 Context Engineering 根据**稳定性、信任级别与会话态**，将各类上下文精准映射到对应物理槽位：

| 物理消息角色 | 承载的 Context 内容 | 工程作用 |
| :--- | :--- | :--- |
| **`system`** | 仓库级精简契约 `AGENTS.md`（Pi 自动注入）+ 稳定人设/格式规则 | 最高指令权重 + 跨轮稳定命中 Prompt Cache |
| **`user`** | 无状态子进程经 `stdin` 物化的动态上下文（多方公开记录、轮次/阶段、听众画像、跨集摘要 `[priorContext]`、`[S1]..[Sn]` 资料块、共享突发新闻）+ 当轮问题 | 承载动态变化且可能含不可信文本的外部事件，避免击穿 `system` 缓存与越权注入 |
| **`assistant`** | **仅限当前智能体自身**在有状态会话中的过往回复与工具调用（如主持人的开场、追问与总结） | 保持视角归属清晰；多人辩论中绝不将他人发言伪造为当前发言人的 `assistant` 历史 |
| **`tool`** | 工具返回观测：`speak` 返回的 `[角色名] 原文 + [流程提示]`、`search_source` / `lookup_source` 局部检索结果、`calc` 计算值、`verify_claim` 核查结果、`whiteboard` 状态回执 | 低权威外部观测通道，支持按需拉取局部事实并驱动主持人下一轮决策 |

#### A. 无状态子进程的上下文物化（Context Materialization）

由于发言人与 8 类后台子智能体均以 `--no-session` 无状态运行（不保存多轮 `messages[]`），Agora 在每次调用前通过 TypeScript 构造器把本属于 Context 层的记忆、状态与事件序列化，连同当轮 User Prompt 一起经 `proc.stdin.end(message)`（`extensions/agora/run.ts` 与 `utility-runner.ts`）注入物理层的 `user` 槽位：

| 格式 | 上下文物化构造器 | 注入 `user` 槽位（`stdin`）的动态上下文 + 当轮问题 |
| :--- | :--- | :--- |
| **debate** | `buildDebaterMessage`（`debate.ts`） | 辩题、主持人与全部辩手名单、`第 round/rounds 轮`（含末轮提示）、按时间排列的第三人称公开记录（`[主持人 → 姓名] 问题\n\n[姓名] 发言`）+ 当前问题。 |
| **podcast** | `buildGuestMessage`（`podcast.ts`） | 主题、主持人与嘉宾姓名、`第 turn/turns 问` 进度、完整历史问答 + 当前问题。 |
| **boardroom** | `buildBoardroomMessage`（`formats.ts`） | 议题、主席与高管名单、`第 round/rounds 议程` 及阶段标签（界定问题 / 权衡取舍 / 最终表决）、完整记录 + 当前追问。 |
| **pitch** | `buildPitchMessage`（`formats.ts`） | 创业项目、创始人与投资人名单、角色感知阶段（路演 / 问答第 Q 轮 / 最终表决）、完整记录 + 当前问题。 |
| **learn** | `buildLearnGuestMessage`（`learn.ts`） | 学习主题、主持人与专家、听众画像（`level`、`style`、`duration`、可选 `background`）、`第 turn/turns 轮` 及当前渐进阶段目标、跨集先修摘要（`priorContext`）、`[S1]..[Sn]` 参考资料及引用约束、完整问答记录 + 当前问题。 |
| **salon** | `buildSalonMessage`（`formats.ts`） | 沙龙主题、主持人与嘉宾名单、`第 round/rounds 轮` 及阶段（多元视角 / 思想碰撞 / 融会贯通）、跨学科协作延展提示、完整记录 + 当前问题。 |
| **8 类后台子智能体** | `buildJudgePrompt`、`buildFactCheckPrompt`、`buildStudyPrompt`、`buildCoursePlanPrompt`、`buildProducerPrompt`、`buildCriticPrompt`、`buildResearchPrompt`、`buildPublishPrompt` | 视任务需要物化目标、退出条件、白板摘要、`[S1]..[Sn]` 资料与完整/单轮文字稿，并附带严格 JSON Schema 约束；所有后台子进程均设 5 分钟超时，盘中核查与收敛评估失败时降级为非致命提示。 |

在调用 `runDebater` 前，`index.ts` 通过 `composeSpeakerMessage()` 将**共享突发新闻**（`formatBreakingNews(activeEvents)`）以 `<breaking_news>` 包裹并插入 `<current_question>` 之前；而**角色隔离的私密目标**（`getPrivateObjective(scenario, speaker)`，在 `just studio` 中同样承载赛前研究员的 `dossier.speakerBriefs`）则按 ADR-0001 通过 `--append-system-prompt` 放入 **`system` 槽位**（`<private_objective>`），既具备最高指令权重又不破坏跨轮缓存，且绝不写入 `session.state.speeches` 或工具返回值，其他角色、主持人与导出文字稿 `transcript.md` 均完全不可见。

```text
speakerMessage（无状态上下文物化，经 proc.stdin.end(message) 写入 user 槽位）
 ├── <session_state>    格式状态（主题、名单/画像、轮次/阶段）
 ├── <prior_context>    可选跨集课程先修摘要（learn）
 ├── <sources>          可选 [S1]..[Sn] 参考资料块（learn）
 ├── <transcript>       第三人称公开对话记录（不可信数据区）
 ├── <breaking_news>    可选共享突发新闻（插在当前问题之前）
 └── <current_question> 当轮 User Prompt（主持人当前提问）

--append-system-prompt（合并为单一字符串写入 system 槽位）
 ├── 可选格式嘉宾叠层（prompts/<format>-guest.md）
 ├── SPEAKER_TRUST_BOUNDARY_PROMPT（声明 XML 数据区不可信）
 └── <private_objective> 当前发言人专属私密目标 / 赛前立场简报（仅该角色可见）
```

> **多方对话为何采用第三人称物化而非共享 session？** 在 6 人辩论中，其他人的发言对当前发言人而言是外部世界事件，而非其自身的 `assistant` 回复。无状态第三人称物化既避免了伪造双人 `user / assistant` 交替导致的角色错乱，也杜绝了主持人思考链、工具报错和他人私密目标的噪声污染。

#### B. 上下文窗口治理与已知演进边界

1. **隐式仓库上下文精简化（`AGENTS.md`）：** 即使传入 `--no-extensions --no-skills --no-prompt-templates --no-mcp`，Pi 仍会加载根目录 `AGENTS.md`，因此保持其精简可降低所有三类 Agent 的固定前缀开销。
2. **有状态主持人与分支恢复：** 交互式主持人保留完整会话历史，并通过 `restore(ctx)` 在会话恢复或 `/tree` 分支切换时重放 `ctx.sessionManager.getBranch()`，精确重建内存状态机与进度条。
3. **参考资料字符预算与 BM25 按需检索（`sources.ts` + `source-index.ts`）：** `loadSources()` 强制单块 `≤ 3,000` 字符、总计 `≤ 24,000` 字符的硬上限；同时通过 BM25 + 中文双字分词索引支持主持人（`search_source`）与发言人（`lookup_source`）按需拉取片段进入 `tool` 槽位。
4. **共享白板与跨集摘要压缩（`whiteboard.ts` + `course.ts`）：** `W1..Wn` 白板条目与 `AGORA_PRIOR_CONTEXT` 跨集摘要将长对话压缩为高信噪比锚点，供收敛评估器、赛后出版人与后续剧集消费。
5. **防注入与架构演进（详见 `docs/adr/0001-speaker-context-slot-and-xml-boundaries.md` 与 `docs/agentic-engineering/prompt-context-engineering.md`）：**（1）已完成：将整场恒定的 `private_objective` 迁入 `--append-system-prompt`（`system` 槽位）；（2）已完成：全部 6 种格式 `speakerMessage` 升级为显式 XML 边界标签并配套 `SPEAKER_TRUST_BOUNDARY_PROMPT`；（3）后续演进：为 20+ 轮超长节目引入早期轮次滚动摘要以消除线性 Token 增长。

### 2.4 工具治理与权限矩阵（Tools）

Agora 在进程派生参数层面实施严格的**分级最小权限工具隔离**。所有 Pi 内置编程工具（`read`、`write`、`edit`、`bash`、`grep`、`find`、`ls`）、MCP 服务、skills 与 prompt templates 均被彻底移除，仅向每一类 Agent 暴露其职责所需的精确只读或编排工具集。

| Agent 类别 | 派生位置 | 启用工具数 | 具体工具与隔离参数 |
| :--- | :--- | :--- | :--- |
| **交互式主持人** | `justfile`（6 个格式入口） | **5 个** | `--no-extensions --extension extensions/agora/index.ts --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim` |
| **课程 / 演播室 RPC 主持人** | `scripts/run-course.ts`、`scripts/run-studio.ts` | **5 个** | 同交互式主持人 5 工具白名单，并增加 `--mode rpc --no-session` 避免持久化 Pi 会话文件。 |
| **发言人子智能体** | `extensions/agora/run.ts:20-32` | **2 个（严格只读）** | `-p --mode json --no-session --no-extensions --extension extensions/agora/speaker-tools.ts --no-skills --no-prompt-templates --no-mcp --tools calc[,lookup_source]`；无资料索引时仅暴露 `calc`，有资料时通过 `AGORA_SOURCE_INDEX` 额外暴露只读 `lookup_source`。 |
| **8 类辅助评估 / 规划 / 研究 / 出版子智能体** | `extensions/agora/utility-runner.ts`（由 `judge`、`factcheck`、`study`、`course`、`producer`、`critic`、`research-publish` 统一调用） | **0 个（`--no-tools`）** | `-p --mode json --no-session --no-extensions --no-skills --no-prompt-templates --no-mcp --no-tools`；仅允许向 stdout 输出受约束的 JSON。 |

**发言人只读工具安全设计：**
- **`calc`（`extensions/agora/calc.ts`）：** 纯 TypeScript 编写的安全递归下降算术求值器（支持四则运算、幂运算、括号与常见数学函数），**零 `eval` / `Function` 构造器调用**，完全免疫代码注入与无限递归。
- **`lookup_source`（`extensions/agora/speaker-tools.ts`）：** 仅读取环境变量 `AGORA_SOURCE_INDEX` 指向的受控索引文件并执行只读 BM25 检索，不接受任意路径参数，杜绝目录穿越与越权文件读取。
- **递归防护：** 发言人子进程绝不加载 `extensions/agora/index.ts`，因此无法调用 `speak` 或派生嵌套子智能体；全部 8 类辅助子进程始终运行在 `--no-tools --no-extensions` 零工具沙箱内。

---

## 3. 目标驱动的自主演播室

在 v1.0 中，用户需要手动决定节目格式、主持人、阵容、轮数与剧本；v2.0 引入了目标驱动的**自主演播室（Autonomous Studio）**——用户只需通过 `just studio "<goal>"`（或先审阅方案的 `just studio-plan "<goal>"`）给出一句自然语言目标，编排脚本 `scripts/run-studio.ts` 即全自动完成“制片规划 → 赛前调研 → 收敛感知录制 → 赛后出版”的闭环流水线，产物保存在被 `.gitignore` 忽略的 `studio/<时间戳>-<slug>/` 目录中。

```text
自然语言目标（`just studio "<goal>"` / `just studio-plan "<goal>"`）
   │
   ├─► [1] 自主制片人（producer.ts + prompts/producer.md）
   │       输出经校验的 StudioPlan（format, host, cast/guest/inlinePersonas,
   │       scenario, maxRounds, exitCriteria, deliverableType）
   │       写入 studio/<时间戳>-<slug>/{plan.json, plan.md}
   │       （若指定 --plan-only 或 AGORA_PLAN_ONLY=on，在此审阅并退出）
   │
   ├─► [2] 赛前研究员（research-publish.ts + prompts/researcher.md）
   │       结合可选 AGORA_SOURCE 输出 ResearchDossier（关键引证事实、各角色立场简报、开场问题）
   │       经 materializeStudioConfig 物化 dossier.{json,md}、可选 personas.json 与合并后的 scenario.json
   │
   ├─► [3] 收敛感知 RPC 录制（pi --mode rpc + AGORA_CONVERGENCE=on）
   │       每逢轮次边界调用收敛评估器（critic.ts + prompts/goal-critic.md）
   │       • confidence >= 0.7 或达 maxRounds → stageController.conclude() 自动收尾
   │       • 尚未收敛 → 注入 formatCriticHint() 聚焦未满足的 exitCriteria
   │
   └─► [4] 赛后出版人（research-publish.ts + prompts/publisher.md）
           读取完整 transcript.md、白板 W1..Wn 与资料源，生成目标交付物：
           decision-memo.md | diligence-qa.md | flashcards.md | synthesis-brief.md
           同步写入 studio/<时间戳>-<slug>/ 与对应 episodes/<时间戳>-<id>/
```

四大核心模块与职责边界如下：

1. **自主制片人（`extensions/agora/producer.ts`、`prompts/producer.md`）：** 接收目标描述、内置主持人/发言人清单及可选资料摘要，输出并严格校验 `StudioPlan`（检查格式合法性、主持人与嘉宾无冲突、轮次上下界 `MULTI_SPEAKER_MAX_ROUNDS = 10` / `SINGLE_GUEST_MAX_ROUNDS = 12`、至少 1 条可检验的 `exitCriteria`（提示词要求 2–5 条，代码只校验非空）、可选按需创建的 `inlinePersonas` 与场景设定、以及目标产物类型 `deliverableType`）。
2. **赛前研究员（`extensions/agora/research-publish.ts`、`prompts/researcher.md`）：** 开播前对目标与资料源执行结构化研判，产出 `ResearchDossier`（含带引用的 `keyFacts`、`speakerBriefs` 与 `openingQuestions`）。`scripts/run-studio.ts` 的 `materializeStudioConfig()` 会将其与制片人场景合并为可直接由 `loadScenario()` 加载的 `scenario.json`，确保每位嘉宾仅看到自身立场简报。阵容超过 6 人时，`run-studio.ts` 会把 `AGORA_MAX_CAST` 设为阵容人数，因此不受辩论默认 6 人上限的限制。
3. **收敛评估器（`extensions/agora/critic.ts`、`prompts/goal-critic.md`）：** 当 `AGORA_CONVERGENCE=on` 时，`extensions/agora/index.ts` 在每个轮次边界（`!finished && nextRound > round && !stageController.isConcluded()`）非致命地评估 `AGORA_GOAL` 与 `AGORA_EXIT_CRITERIA`（支持 JSON 数组或 `||` 分隔）。`shouldStopSession()` 在评估置信度 `confidence >= 0.7` 且判定收敛，或已触及 `maxRounds` 时触发 `stageController.conclude()` 并引导主持人收尾；否则通过 `formatCriticHint()` 把尚未满足的条件注入下一轮 `[流程提示]`。
4. **赛后出版人（`extensions/agora/research-publish.ts`、`prompts/publisher.md`）：** RPC 录制结束后自动定位新生成的剧集目录，综合 `transcript.md`、白板记录与参考资料，按 `DeliverableFileMap` 输出四种目标专属交付物之一——`decision-memo.md`（决策备忘录）、`diligence-qa.md`（尽调问答）、`flashcards.md`（复习闪卡）或 `synthesis-brief.md`（综合简报）——并同时保存至 `studio/` 与 `episodes/` 目录。

---

## 4. 数据架构与语音工程

Agora 将纳入版本控制的配置模板与被 `.gitignore` 忽略的本地媒体/产出文件清晰分离：

- **参考语音、一键素材准备与声纹嵌入缓存（`voices/`，已忽略）：**
  - **自动化素材准备：** 新增 `scripts/voice-prep.py` 与 `just voice-prep <input> <slot>` 命令，使用 FFmpeg 自动将任意常见音视频输入转换为标准单声道 24 kHz WAV（`voices/<slot>.wav`），并调用本地 `mlx_whisper` 自动转写生成逐字一致的 UTF-8 文本（`voices/<slot>.txt`），消除手工剪辑与对齐成本。
  - **声纹嵌入缓存与预热：** `extensions/agora/qwen.py` 引入内存级 `_EMBEDDING_CACHE`（按文件路径、`mtime` 与文件大小 `size` 作为缓存键），避免同一角色多轮发言重复提取声纹特征；新增 `warmup` 协议请求，且 `VoicePlayer.prewarm(slots)` 会在扩展的 `session_start` 钩子中提前启动，在主持人开场前完成模型与声纹预热，显著降低首句合成延迟。
  - **零样本克隆与质检流水线：** 默认主持人 `sorkin` 使用 `moderator` 槽位，其余角色使用 `voice.slot` 或 `id`。`qwen.py` 通过 Apple Silicon MLX 执行零样本克隆（`Qwen3-TTS-12Hz-1.7B-Base-4bit`），每段 ≤50 词最多尝试 3 次并经 `whisper-large-v3-turbo` 错词率（≤15%）与声纹余弦相似度（≥0.70）质检，最后经 FFmpeg 两遍 `loudnorm` 标准化到 `-20 LUFS` / `-1.5 dBTP`；缺失配对文件时自动回退到 `CustomVoice` 预置音色。
- **角色库（主持人与发言人）：** 内置 4 位专职主持人（`sorkin`、`dwarkesh`、`fridman`、`rogan`）与 13 位发言人（`trump`、`obama`、`amodei`、`pichai`、`hassabis`、`huang`、`nadella`、`zuckerberg`、`gates`、`gu`、`palihapitiya`、`rubio`、`vance`）；任意角色均可通过 `host=<id>` 客串主持，并由 `assertHostNotInParticipants` 阻止冲突。自定义角色通过 `personas.json`、`AGORA_PERSONAS` 或自主制片人的 `inlinePersonas` 加载（示例见 `personas.example.json`，内置 `feynman`、`buffett`、`munger`、`jobs`）。
- **主题与资料摄取：** 主题支持任意语言；`sources.ts` 支持本地文本/代码文件、递归目录、PDF（`pdftotext` 或 Python `pypdf`）及网页 URL 自动摄取为 `[S1]..[Sn]`，并由 `source-index.ts` 构建 BM25 + 中文双字分词检索索引。
- **剧本场景库（`scenarios/`）：** 结构化 JSON 文件，包含共享简报 `briefing`、按角色隔离的私密目标 `objectives` 与按轮次触发的事件列表 `events`（内置示例 `scenarios/example-ai-crisis.json`）。
- **导出产物（`episodes/`、`courses/` 与 `studio/`，均已忽略）：**
  - 单期录制写入人类可读目录 `episodes/YYYY-MM-DD_HH-MM_<format>_<topic-slug>/{transcript.md, meta.json, episode.mp3, study-notes.md, quiz.md}`（同名自动追加 `-2`、`-3` 避免冲突），其中 `episode.ts` 导出的 **`meta.json`** 完整记录格式、模型、参与者、起止耗时、token 消耗、费用与关联产物清单。
  - 多集课程写入 `courses/<时间戳>-<slug>/{course.json, syllabus.md}`，支持 `just course-resume <dir>` 断点续跑。
  - 自主演播室写入 `studio/<时间戳>-<slug>/{plan.json, plan.md, dossier.json, dossier.md, [personas.json], scenario.json, <deliverable>.md}`。

---

## 5. 终端用户界面（TUI）

Agora 基于 `@earendil-works/pi-tui` 在 `extensions/agora/render.ts` 中实现了覆盖全部 **6 种格式**的 24-bit 真彩 RGB 终端界面：

- **核心视觉组件：** 限宽 100 列的圆角 RGB 边框卡片（`╭─ 标题 ─── 模型 ─╮`）、中文行首标点防孤立换行（`wrap()`）、带实时流式光标（`▌`）与“正在思考……”占位态的发言卡片、主持人提问竖线引用块（`┃`）、固定底部圆点进度条组件（`ui.ui.setWidget("debate", ...)`，以各角色 RGB 实心点 `●` 与空心点 `○` 标示进度并显示 `🔊 语音开` / `🔇 语音关`），以及非阻塞 Toast 通知（场景加载、突发新闻、事实核查标红、白板记录、收敛达成、观众队列、裁判裁决、学习包与导出路径）。
- **TUI 实时遥测条：** `render.ts` 提供 `SessionTelemetrySummary`，在底部进度组件旁实时汇总当前会话的累计输入/输出 token 数、已用耗时与估算费用，让长轮次对话、工具调用与多角色混用模型的成本透明可控，并与结束时导出的 `meta.json` 保持一致。

| 格式 | 开场横幅与角色标签 | 发言卡片标题 | 底部进度条与遥测状态 |
| :--- | :--- | :--- | :--- |
| `debate` | `今晚辩题`（2 人显示 `A VS B`，3+ 人分行展示） | `第 R/N 轮` | 按轮分组圆点 + `第 R/N 轮` / `总结` + 实时遥测条 |
| `podcast` | `本期播客`（`嘉宾` + `主持人`） | `第 T/N 问` | 嘉宾色圆点 + `第 T/N 问` / `收尾` + 实时遥测条 |
| `boardroom` | `董事会决策`（`与会高管` + `主席`） | `第 R/N 议程` | 分组圆点 + 议程阶段（`界定问题` / `权衡取舍` / `最终表决`）+ 实时遥测条 |
| `pitch` | `创业路演`（`创始人` + `投资人` + `主持人`） | `创始人路演` / `问答第 Q 轮` / `最终表决` | 总发言圆点 + 当前路演阶段 / `总结` + 实时遥测条 |
| `learn` | `本期学习播客`（`专家` + `主持人`） | `<Stage Name> · 第 T/N 步` | 嘉宾色圆点 + `第 T/N 步 · <Stage Name>` / `总结` + 实时遥测条 |
| `salon` | `圆桌沙龙`（`沙龙嘉宾` + `主持人`） | `<阶段> · 第 R/N 轮` | 分组圆点 + 阶段（`多元视角` / `思想碰撞` / `融会贯通`）+ 实时遥测条 |

---

## 6. 文档体系与测试验证

| 文档 | 路径 | 定位与内容 |
| :--- | :--- | :--- |
| **用户手册** | `README.md` | 中文主文档：安装依赖、快速开始、6 种格式、多集课程与断点续跑、自主演播室（`just studio`）、切换主持人、自定义角色、剧本与 `voice-prep` / Qwen3-TTS 语音克隆配置。 |
| **智能体契约** | `AGENTS.md` | 精简仓库规范，每次启动主持人与子智能体时由 Pi 自动注入项目上下文。 |
| **工程交接文档** | `HANDOFF.md` | 子系统总览表，将 `justfile`、`extensions/agora/*`、`prompts/*`、`scripts/run-course.ts`、`scripts/run-studio.ts` 与 `scripts/voice-prep.py` 逐一映射到验证命令。 |
| **交互式指南** | `playbook.html` | 独立单文件双语（中/英）网页手册，提供可视化流程、可一键复制的 CLI 命令以及 `personas.json` 与 `scenarios/*.json` 完整 Schema。 |
| **提示词与上下文工程专文** | `docs/agentic-engineering/prompt-context-engineering.md` | 深入总结多智能体 Prompt / Context 工程边界、LLM 4 种物理消息槽位决策矩阵、Prompt Caching 命中与防间接提示词注入实践，以及无状态上下文物化规范。 |
| **架构决策记录（ADR）** | `docs/adr/0001-speaker-context-slot-and-xml-boundaries.md` | 记录将 `private_objective` 迁入 `system` 槽位与为 6 格式消息增加 XML 数据/指令隔离边界的完整问题分析、权衡与验证。 |
| **技术白皮书** | `docs/technical-paper/agora-technical-paper.{md,html,pdf}` 与 `.zh.{md,html,pdf}` | 中英双语 v2.0 架构白皮书（Markdown、独立交互式 HTML 与可打印 PDF），系统化记录端到端工作流、三类 Agent 与四大基石、Agentic 工具带、自主演播室、语音工程与测试体系。 |

**自动化测试覆盖：** `just test` 运行 **245 项自动化测试**，全程无需下载语音模型即可离线快速通过：

- **21 个 Bun/TypeScript 测试套件（229 项测试）：** 覆盖全部 6 种格式状态机、角色与主持人解析、资料摄取与 BM25 索引、主持控场与共享白板、零 `eval` 计算器与发言人只读工具、统一后台子智能体运行器（`utility-runner.ts`）、发言人 `system` 槽位与 XML 信任边界（`speaker-context.test.ts`）、实时事实核查与裁判、学习包、可续跑多集课程进度 Schema、自主制片人/收敛评估器/赛前研究/赛后出版人、演播室集成、语音 `[S#]` 引用过滤、人类可读目录命名与 `meta.json` 导出，以及 `bun build` 编译验证 `extensions/agora/index.ts`、`extensions/agora/speaker-tools.ts` 与 `scripts/run-studio.ts`。
- **16 项 Python 单元测试：** 包括 `tests/test_qwen.py` 的 **9 项测试**（文本分块、音频质量评估、重试、响度归一化、`_EMBEDDING_CACHE` 声纹缓存与 `warmup` 预热协议）与 `tests/test_voice_prep.py` 的 **7 项测试**（FFmpeg 24 kHz 单声道转换、参数校验与 `mlx_whisper` 逐字稿生成流程）。
