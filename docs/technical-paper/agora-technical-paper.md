# Agora: Architecture and Engineering of a Multi-Agent Pi Studio

**Document version:** 2.0  
**Date:** December 17, 2026  
**Repository:** `Agora` (`extensions/agora/`, `prompts/`, `scripts/`, `tests/`)  
**Formats covered:** Markdown (`agora-technical-paper.md`), HTML (`agora-technical-paper.html`), PDF (`agora-technical-paper.pdf`)

---

## Abstract

Agora is a local-first multi-agent conversation, simulation, learning, and autonomous production studio built on the Pi coding agent runtime (`pi`), Bun, TypeScript, and local MLX speech synthesis. Rather than relying on a monolithic chat loop or shared-memory agent framework, Agora separates orchestration from generation across OS process boundaries. A single long-lived **Host Pi Agent** runs inside an interactive terminal session (or headless RPC session) with a governed belt of **5 studio tools** (`speak`, `search_source`, `stage_control`, `whiteboard`, `verify_claim`), while every guest turn executes inside an isolated, stateless **Speaker Subagent Pi Process** granted **2 strictly read-only tools** (`calc`, `lookup_source`), and every utility evaluator (judge, fact-checker, study pack generator, course planner, producer, convergence critic, researcher, and publisher) runs in a **zero-tool (`--no-tools`)** subprocess.

Version 2.0 documents Agora's complete architecture: (1) **Harness & Voice**—Qwen3-TTS speaker embedding caching (`_EMBEDDING_CACHE`), `warmup` prewarming, `scripts/voice-prep.py`, live TUI telemetry HUD (`SessionTelemetrySummary`), `meta.json` run manifests, human-readable episode folders, and resumable multi-episode courses; (2) **Agentic Tool Belt**—five host orchestration tools and two read-only speaker tools (`extensions/agora/speaker-tools.ts`); (3) **Autonomous Studio** (`just studio`)—goal-driven planning (`producer.ts`), pre-show research (`research-publish.ts`), round-boundary convergence control (`critic.ts`), and structured deliverable publishing; alongside (4) the three Pi agent classes and four cornerstones (Model, Prompt Engineering, Context Engineering, and Tool Governance), data contracts, 24-bit RGB TUI, documentation map, and 245 automated tests.

---

## 1. End-to-End Execution Workflow

Agora orchestrates multi-agent dialogue across four execution layers—plus an optional **Autonomous Studio** meta-layer (`scripts/run-studio.ts`) that plans, researches, runs, and publishes end-to-end from a single user goal.

```text
User CLI (`just cast=huang,amodei voice=qwen debate "Topic" 3` or `just studio "<goal>"`)
   │
   ▼
[Layer 1: justfile / scripts/run-studio.ts / scripts/run-course.ts]
   • Exports env vars: AGORA_HOST, AGORA_CAST, AGORA_GUEST, AGORA_FORMAT,
     AGORA_MODELS, AGORA_PERSONAS, AGORA_SCENARIO, AGORA_RECORD, AGORA_CONVERGENCE,
     AGORA_SOURCE_INDEX, AGORA_VOICE...
   • Pre-computes optional --append-system-prompt via `bun -e` if host != sorkin
   • Execs `pi` with `--no-extensions --extension extensions/agora/index.ts`
     and `--tools speak,search_source,stage_control,whiteboard,verify_claim`
   │
   ▼
[Layer 2: Host Pi Agent + Agora Extension (`extensions/agora/index.ts`)]
   • On `session_start`: prewarms local Qwen3-TTS speaker embeddings via `VoicePlayer.prewarm(slots)`
   • Loads `speakers.ts` (validates personas, cast/guest, host collision, model overrides)
   • Registers format command (`/debate`, `/podcast`, `/boardroom`, `/pitch`, `/learn`, `/salon`)
     plus live control commands (`/voice`, `/ask`, `/scenario`, `/event`, `/factcheck`,
     `/judge`, `/notes`, `/quiz`)
   • Registers 5 Host tools: `speak`, `search_source`, `stage_control`, `whiteboard`, `verify_claim`
   │
   ▼
[Layer 3: Turn Loop (Manual Slash Command → Agentic Tool Belt)]
   • Slash command initializes format state machine, StageController, Whiteboard, and SourceIndex,
     then injects a custom start message with `{ triggerTurn: true }`
   • Host LLM opens the show (spoken via `message_end` hook → VoicePlayer)
   • Host LLM agentically invokes `speak`, `search_source`, `stage_control`, `whiteboard`,
     and `verify_claim`; extension updates live TUI telemetry HUD (`SessionTelemetrySummary`)
   • At round boundaries (when `AGORA_CONVERGENCE=on`): runs `critic.ts` and auto-concludes
     via `stageController.conclude()` once exit criteria converge (`confidence >= 0.7`)
     or `round >= maxRounds`
   │
   ▼
[Layer 4: On-the-Fly Subagent Spawning (`run.ts` / utility runners)]
   • Speaker turn: spawns `pi -p --mode json --no-session --no-extensions \
       --extension extensions/agora/speaker-tools.ts --tools calc[,lookup_source] \
       --system-prompt <persona>`
   • Utility evaluators (`judge`, `factcheck`, `study`, `course`, `producer`, `critic`,
     `researcher`, `publisher`): spawn with `--no-extensions --no-tools`
   • Pipes dynamically constructed user prompt into `proc.stdin.end(speakerMessage)`
   • Streams `text_delta` JSON events back to Pi TUI via `onUpdate`
   • Queues TTS (`VoicePlayer` → Edge TTS or cached MLX `uv run --script qwen.py`)
   • Returns `[Speaker] <text>\n\n[流程提示] <next-step + hints>` as the tool result
   │
   ▼
[Completion (`agent_settled` hook & Post-Show Publishing)]
   • In `learn` mode with `record=on`: spawns `study.ts` → `study-notes.md` + `quiz.md`
   • When `AGORA_JUDGE=on`: spawns `judge.ts` → scorecard & verdict
   • Drains audio queue and writes `episodes/YYYY-MM-DD_HH-MM_<format>_<slug>/{transcript.md, meta.json, episode.mp3}`
   • In `studio` mode: `research-publish.ts` generates goal deliverables (`decision-memo.md`,
     `diligence-qa.md`, `flashcards.md`, or `synthesis-brief.md`) under `studio/<ts>-<slug>/`
```

### 1.1 From `just` to `pi`

Every interactive session begins in `justfile`. Each format recipe (`debate`, `podcast`, `boardroom`, `pitch`, `learn`, `salon`) performs four deterministic steps before handing control to `pi`:

1. **Environment validation:** Checks `AGORA_VOICE`, `AGORA_RECORD`, `AGORA_JUDGE`, `AGORA_FACTCHECK`, and (for `learn`/`course`) `AGORA_LEVEL`, `AGORA_DURATION`, `AGORA_STYLE`.
2. **Host identity resolution:** Runs a quick Bun one-liner importing `MODERATOR` and `buildHostAppendPrompt` from `extensions/agora/speakers.ts`. When `host=sorkin` (default), `host_append` is empty. For `dwarkesh`, `fridman`, `rogan`, or any speaker-as-host, `buildHostAppendPrompt` returns an identity override block passed via `--append-system-prompt`.
3. **Interactive fallback:** If the user omitted the topic or round count on the CLI, the bash recipe prompts interactively on stdin.
4. **Process replacement (`exec pi`):** Launches `pi` with `--no-extensions --extension extensions/agora/index.ts`, disables default skills/MCP/prompt templates, restricts tools to `--tools speak,search_source,stage_control,whiteboard,verify_claim`, attaches the format's host system prompt (`--system-prompt prompts/<format>-host.md`), and feeds the initial slash command (`"/debate $rounds $topic"`) as the first input.

### 1.2 Manual Slash Commands vs. Agentic Tool Belt

Inside a running Pi session, control alternates between **human-initiated slash commands** and **LLM-initiated tool calls**:

- **Format-starting slash commands** (only the active format's command is registered for that process): `/debate [rounds] <topic>`, `/podcast [turns] <topic>`, `/boardroom [rounds] <topic>`, `/pitch [rounds] <project>`, `/learn [turns] <topic|path|url>`, and `/salon [rounds] <topic>`. Running one resets per-run state, instantiates the format's state machine, `StageController`, `Whiteboard`, and `SourceIndex`, creates an `Episode` recorder if `AGORA_RECORD=on`, renders the opening TUI banner, and sends a custom message with `{ triggerTurn: true }` to wake the Host agent.
- **Mid-session interactive slash commands** (always registered):
  - `/voice` toggles speech playback on/off and aborts queued audio when muted.
  - `/ask [@speaker] <question>` pushes a listener question into `AudienceQueue`, which the extension injects into the next `speak` tool result hint for the host to weave in.
  - `/scenario <path>` loads a JSON scenario file; `/event <headline>` injects live breaking news into the next turn.
  - `/factcheck` toggles per-speech claim verification.
  - `/judge`, `/notes`, and `/quiz` trigger on-demand independent evaluation or study-pack generation.
- **Agentic 5-Tool Host Belt:** Once triggered, the Host LLM drives the show autonomously using five governed tools:
  1. `speak({ speaker, question })` (`executionMode: "sequential"`): Invokes a speaker subagent and returns `[Speaker] <text>\n\n[流程提示] <next-step + hints>` from the state machine, including phase/stage guidance, flagged fact-checks, newly triggered breaking news, active whiteboard state, and dequeued `/ask` audience questions.
  2. `search_source({ query, topK })` (`source-index.ts`): Runs BM25 + CJK bigram search over indexed `[S1]..[Sn]` source chunks so the host can retrieve grounded passages on demand.
  3. `stage_control({ action, ... })` (`stage-control.ts`): Gives the host structured floor management—`grant_rebuttal` (capped at 2 rebuttals per session to prevent infinite loops), `call_straw_poll`, `inject_pivot`, and `conclude`.
  4. `whiteboard({ action, ... })` (`whiteboard.ts`): Maintains a shared numbered ledger (`W1..Wn`) of `claims`, `tradeoffs`, `votes`, and `questions`, exported as a structured appendix in `transcript.md`.
  5. `verify_claim({ claim, speaker })` (`factcheck.ts`): Performs active mid-turn claim verification tagged with `currentSessionRound` without waiting for end-of-turn background checks.

### 1.3 On-the-Fly Subagent Spawning and Resumable Multi-Episode RPC

Agora spawns subagents in two patterns:

1. **Stateless one-shot JSON subprocesses (`pi -p --mode json --no-session`):**
   - `extensions/agora/run.ts` (`runDebater`) spawns a fresh `pi` process per guest turn with `--no-extensions --extension extensions/agora/speaker-tools.ts --tools calc` (or `--tools calc,lookup_source` when `AGORA_SOURCE_INDEX` is set), streams `message_update` / `text_delta` events to the TUI, enforces a 5-minute timeout (`TIMEOUT_MS = 5 * 60_000`), and returns `{ text, usage }`.
   - All 8 utility evaluators (`judge.ts`, `factcheck.ts`, `study.ts`, `course.ts`, `producer.ts`, `critic.ts`, `research-publish.ts`) delegate subprocess execution to a single shared runner (`extensions/agora/utility-runner.ts`, `runUtilityPrompt`) running stateless `pi -p --mode json --no-session --no-extensions --no-tools` processes with dedicated JSON-schema system prompts.
2. **Resumable Headless RPC Orchestration (`scripts/run-course.ts`):**
   - For `just course`, `run-course.ts` invokes `planCourse` (`course.ts`) to generate a 2–12 episode syllabus (`course.json` with per-episode progress schema and `syllabus.md`), then loops over incomplete episodes `01..N`, spawning `pi --mode rpc --no-session --extension extensions/agora/index.ts --tools speak,search_source,stage_control,whiteboard,verify_claim --system-prompt prompts/learn-host.md`.
   - If a run is interrupted, `just course-resume <dir>` (`scripts/run-course.ts --resume <dir>`) reloads `course.json`, skips already completed episodes, rebuilds `AGORA_PRIOR_CONTEXT` from finished episodes, and resumes cleanly from the first unfinished episode.

### 1.4 Autonomous Studio Orchestration (`scripts/run-studio.ts`)

Agora provides a goal-first autonomous production pipeline via `just studio "<goal>"` and `just studio-plan "<goal>"` (plan-only preview), storing all artifacts under gitignored `studio/<ts>-<slug>/`:

1. **Autonomous Producer (`extensions/agora/producer.ts`, `prompts/producer.md`):** Translates a free-form user goal into a validated `StudioPlan` JSON object specifying `format`, `host`, `cast` (and optional `inlinePersonas` generated on the fly), `scenario` (briefing, private objectives, round events), `exitCriteria` (the prompt asks for 2–5; the validator only requires at least one non-empty entry), and `deliverableType` (`decision-memo`, `diligence-qa`, `flashcards`, or `synthesis-brief`).
2. **Pre-Show Researcher (`extensions/agora/research-publish.ts`, `prompts/researcher.md`):** Synthesizes a structured `ResearchDossier` from supplied sources or topic context and writes an indexed corpus (`AGORA_SOURCE_INDEX`) so both Host (`search_source`) and Speakers (`lookup_source`) can cite grounded evidence.
3. **Convergence-Guided RPC Production (`extensions/agora/critic.ts`, `prompts/goal-critic.md`):** Launches the planned session headlessly via `pi --mode rpc` with `AGORA_CONVERGENCE=on`. When the planned cast exceeds 6, `run-studio.ts` sets `AGORA_MAX_CAST` to the cast size, so the default 6-speaker cap does not apply. At every round boundary, the **Convergence Goal Critic** evaluates the transcript against `StudioPlan.exitCriteria`. When criteria converge (`confidence >= 0.7`) or `round >= maxRounds`, the extension automatically calls `stageController.conclude()`, steering the host into a crisp closing summary instead of running superfluous rounds.
4. **Post-Show Publisher (`extensions/agora/research-publish.ts`, `prompts/publisher.md`):** Distills the completed transcript, whiteboard ledger, judge scorecard, and research dossier into a decision-ready deliverable: `decision-memo.md`, `diligence-qa.md`, `flashcards.md`, or `synthesis-brief.md`.

---

## 2. Three Pi Agent Classes & The Four Cornerstones

Every agent in Agora falls into one of **three lifecycle/privilege classes**, each governed by four explicit contracts: **Model**, **Prompt Engineering**, **Context Engineering**, and **Tool Governance**:

| Pi Agent Class | Lifecycle & Session State | Tool Privilege | Core Role & Entry Point |
| :--- | :--- | :--- | :--- |
| **1. Host / Moderator (Primary Agent)** | Long-lived (stateful interactive with `/tree` branch restore; headless `--mode rpc --no-session` for courses & studio) | **5 orchestration & verification tools** | Opening, floor control, source search, shared whiteboard, mid-turn verification (`justfile`, `extensions/agora/index.ts`) |
| **2. Speaker Subagent** | Ephemeral per turn (`-p --mode json --no-session`) | **2 strictly read-only tools** (`calc`, `lookup_source`) | In-character response to current question with zero state leakage and no recursive spawning (`extensions/agora/run.ts`) |
| **3. 8 Background Evaluator & Planner Subagents** | Ephemeral per task (`-p --mode json --no-session`) | **0 tools (`--no-tools`)** | Judge, fact-checker, study pack, course planner, producer, goal critic, researcher, and publisher; unified via `extensions/agora/utility-runner.ts` |

### 2.1 Model Configuration

Models are resolved through a strict, predictable precedence hierarchy depending on the agent role:

| Agent Role | Default Model | Default Thinking | Configuration & Override Path |
| :--- | :--- | :--- | :--- |
| **Host / Moderator** (all 4 built-in hosts and speaker-as-host) | `openai-codex/gpt-6.3-astra` | `medium` | `moderator_model` variable in `justfile` (CLI override: `just moderator_model=<model> ...`); passed to `run-course.ts` / `run-studio.ts` via `AGORA_MODERATOR_MODEL`. Cannot be overridden via `AGORA_MODELS`. |
| **Built-in Speakers** (13 personas) | Alternating `deepseek/deepseek-flash` (6) and `openai-codex/gpt-6.3-astra` (7) in `BUILTIN_SPEAKERS` | `medium` | 1) `BUILTIN_SPEAKERS` default in `speakers.ts` → 2) `personas.json` or `AGORA_PERSONAS` (`model`, `thinking`) → 3) `AGORA_MODELS` env var (`id=model,id2=model2`, CLI `models=...`). |
| **Custom & Inline Personas** (`personas.json`, `AGORA_PERSONAS`, `StudioPlan.inlinePersonas`) | `deepseek/deepseek-flash` (`DEFAULT_MODEL`) if omitted | `medium` (`DEFAULT_THINKING`) | Per-persona `model` and `thinking` fields in JSON, overridable at runtime via `AGORA_MODELS`. |
| **All 8 Background Utility Evaluators & Planners** (`judge`, `factcheck`, `study`, `course`, `producer`, `critic`, `researcher`, `publisher`) | `openai-codex/gpt-6.3-astra` (single source of truth `DEFAULT_UTILITY_MODEL`; per-module `DEFAULT_*_MODEL` exports are aliases) | `medium` (`DEFAULT_UTILITY_THINKING`) | Resolved centrally in `extensions/agora/utility-runner.ts`: `explicit options.model/thinking > env AGORA_UTILITY_MODEL / AGORA_UTILITY_THINKING > default constants`; every module supports injectable `runner` for offline unit testing. |

**Built-in speaker model split:** `trump`, `amodei`, `huang`, `zuckerberg`, `palihapitiya`, `vance` default to `deepseek/deepseek-flash`; `obama`, `pichai`, `hassabis`, `nadella`, `gates`, `gu`, `rubio` default to `openai-codex/gpt-6.3-astra`. Using heterogeneous model families across panelists reduces stylistic convergence.

**Precedence inside `loadSpeakers()` (`extensions/agora/speakers.ts`):**
1. Shallow-copy `BUILTIN_SPEAKERS`.
2. Load `AGORA_PERSONAS` (explicit path) or `./personas.json` (auto-discovered at repo root). Existing IDs inherit omitted fields from their built-in base; new IDs fall back to `DEFAULT_MODEL` and `DEFAULT_THINKING`.
3. Parse `AGORA_MODELS` (`parseModelOverrides`) and overwrite `speakers[id].model` last so CLI overrides always win.

### 2.2 Prompt Engineering: System Prompt Layering, Cache Stability & Turn Triggers

Architecturally, Agora separates **instruction contracts (Prompt Engineering)** from **dynamic state assembly (Context Engineering)**—see the companion guide `docs/agentic-engineering/prompt-context-engineering.md`:

- **System Prompts (Stable Contracts):** All **33 Markdown files** in `prompts/` (including `prompts/hosts/`) are static system prompts encoding cross-turn identity, format rules, trust boundaries, and strict JSON schemas.
- **User Prompts (Single-Turn Intent):** The actual user/turn trigger—for the Host, `/debate`, `/ask`, or `just studio "<goal>"`; for a Speaker, the Host's current `question`; for utility subagents, the single evaluation/planning/publishing task directive.

#### A. System Prompt Layering (`--system-prompt` + `--append-system-prompt`)

| Agent | Base `--system-prompt` | Optional `--append-system-prompt` |
| :--- | :--- | :--- |
| **Host (`sorkin`)** | `prompts/<format>-host.md` (`moderator.md` for debate) | None |
| **Host (non-Sorkin)** | `prompts/<format>-host.md` | `buildHostAppendPrompt()`: wraps `prompts/hosts/<id>.md` (or speaker's `prompt`/`promptText`) with a `Host Identity Override` directive preserving format rules and tool workflow |
| **Speaker (`debate`, `boardroom`)** | `SPEAKERS[id].promptText ?? resolve(root, SPEAKERS[id].prompt)` | `buildSpeakerSystemAppend()`: injects `SPEAKER_TRUST_BOUNDARY_PROMPT` (XML untrusted-data clause) + optional role-isolated `<private_objective>` |
| **Speaker (`podcast`, `pitch`, `learn`, `salon`)** | `SPEAKERS[id].promptText ?? resolve(root, SPEAKERS[id].prompt)` | `buildSpeakerSystemAppend()`: combines format guest overlay (`prompts/<format>-guest.md`) + `SPEAKER_TRUST_BOUNDARY_PROMPT` + optional `<private_objective>` |
| **8 Background Utility Subagents** | `prompts/judge.md`, `prompts/factchecker.md`, `prompts/study-notes.md`, `prompts/course-planner.md`, `prompts/producer.md`, `prompts/goal-critic.md`, `prompts/researcher.md`, or `prompts/publisher.md` | None (assembled uniformly via `buildUtilityPiArgs()` in `utility-runner.ts`) |

#### B. What Belongs in `system` vs. Other Wire Roles (Prompt Caching & Anti-Injection)

Two hard engineering rules govern slot placement:

1. **Preserve Prompt Caching Hit Rates:** KV/prefix caches match token-by-token from the beginning of the prompt. Keeping `system` strictly invariant across turns preserves cache hits and minimizes TTFT and input token costs. Never interpolate per-turn transcripts, round counters, retrieved passages, or timestamps into `system`.
2. **Prevent Indirect Prompt Injection:** `system` carries root-level instruction authority. External PDFs/web pages, other panelists' speeches, audience questions, and breaking news are **untrusted data** and must never be elevated into `system`, where embedded instructions could hijack model behavior.

### 2.3 Context Engineering: Wire-Slot Mapping, Context Materialization & Window Governance

LLM wire protocols expose only four message roles (`system`, `user`, `assistant`, `tool`)—**there is no dedicated `context` role**. Agora's Context Engineering therefore maps each context artifact onto the wire role matching its stability, trust level, and session model:

| Wire Role | Context Carried | Engineering Rationale |
| :--- | :--- | :--- |
| **`system`** | Compact repository contract `AGENTS.md` (auto-loaded by Pi) + stable persona/format rules | Highest instruction authority + cross-turn Prompt Cache stability |
| **`user`** | Materialized dynamic context for stateless subagents (3rd-person public transcript, round/stage metadata, learner profile, `[priorContext]`, `[S1]..[Sn]` source chunks, breaking news) + current turn question | Holds dynamic and potentially untrusted external data without thrashing `system` cache or elevating authority |
| **`assistant`** | **Only this agent's own prior outputs** and tool calls in stateful sessions (the Host's openings, questions, and summaries) | Preserves clean agency boundaries; never fakes other speakers' utterances as the current speaker's `assistant` turns |
| **`tool`** | Tool observations: `speak` result (`[Speaker] text + [流程提示]`), `search_source` / `lookup_source` passages, `calc` outputs, `verify_claim` alerts, `whiteboard` receipts | Lower-authority observation channel for on-demand facts and deterministic state-machine feedback |

#### A. Context Materialization for Stateless Subagents (`--no-session`)

Because speaker and utility subagents run statelessly (`--no-session`), Agora performs **Context Materialization** before each invocation: TypeScript builders serialize the public transcript, stage metadata, source excerpts, and breaking news alongside the current question into a single payload piped to `proc.stdin.end(message)` (`extensions/agora/run.ts` and `utility-runner.ts`), which lands in the LLM wire protocol's `user` slot:

| Format | Materialization Builder | Dynamic Context + Current Turn Question Piped to `stdin` |
| :--- | :--- | :--- |
| **debate** | `buildDebaterMessage` (`debate.ts`) | Topic, moderator + full debater roster, `round/rounds` (with final-round notice), chronological 3rd-person public transcript (`[主持人 → Name] question\n\n[Name] text`), and current question. |
| **podcast** | `buildGuestMessage` (`podcast.ts`) | Topic, host + guest names, `turn/turns` progress, full Q&A history, and current question. |
| **boardroom** | `buildBoardroomMessage` (`formats.ts`) | Topic, chair + executives roster, agenda item `round/rounds` + phase label (problem framing / trade-offs / final vote), full transcript, and current prompt. |
| **pitch** | `buildPitchMessage` (`formats.ts`) | Startup topic, founder + investor roster, role-aware phase (`pitch` / `qa` round / `verdict`), full transcript, and current prompt. |
| **learn** | `buildLearnGuestMessage` (`learn.ts`) | Topic, host + expert, learner profile (`level`, `style`, `duration`, optional `background`), `turn/turns` + current progressive stage (`stage.name` and `stage.goal`), optional `priorContext` from earlier course episodes, optional `sourceContext` with `[S1]..[Sn]` citation rules, full Q&A history, and current question. |
| **salon** | `buildSalonMessage` (`formats.ts`) | Theme, host + panelist roster, `round/rounds` + salon phase (`多元视角` / `思想碰撞` / `融会贯通`), collaborative build-on guidance, full transcript, and current question. |
| **8 Utility Subagents** | `buildJudgePrompt`, `buildFactCheckPrompt`, `buildStudyPrompt`, `buildCoursePlanPrompt`, `buildProducerPrompt`, `buildCriticPrompt`, `buildResearchPrompt`, `buildPublishPrompt` | Materialize goal, exit criteria, whiteboard summary, `[S1]..[Sn]` sources, and full/single-turn transcript with strict JSON schema instructions; all enforce a 5-minute timeout, with non-fatal degradation for mid-session fact-checks and convergence checks. |

Before spawning `runDebater`, `index.ts` uses `composeSpeakerMessage()` to wrap **Shared Breaking News** (`formatBreakingNews(activeEvents)`) in `<breaking_news>` immediately before `<current_question>`, while passing the **Role-Isolated Private Objective** (`getPrivateObjective(scenario, speaker)`, also carrying per-speaker `dossier.speakerBriefs` in `just studio`) into `--append-system-prompt` (`system` wire slot, per ADR-0001). Because `<private_objective>` lives in the speaker's `system` slot and is never written into `session.state.speeches` or tool results, it receives full instruction authority without breaking prefix caching—and **other speakers, the host, and `transcript.md` never see it**.

```text
speakerMessage (Context Materialization piped via proc.stdin.end(message) → wire `user` slot)
 ├── <session_state>    Format metadata (topic, roster/profile, stage/round)
 ├── <prior_context>    Optional prior-episode recap (learn)
 ├── <sources>          Optional [S1]..[Sn] source excerpts (learn)
 ├── <transcript>       3rd-person public transcript (untrusted data zone)
 ├── <breaking_news>    Optional shared breaking news (inserted before question)
 └── <current_question> Current Turn User Prompt (the host's active question)

--append-system-prompt (single combined string → wire `system` slot)
 ├── Optional format guest overlay (prompts/<format>-guest.md)
 ├── SPEAKER_TRUST_BOUNDARY_PROMPT (explicit untrusted-data policy)
 └── <private_objective> Role-isolated private objective / pre-show brief
```

> **Why 3rd-person materialization beats shared sessions in multi-party rooms:** In a 6-speaker debate, other panelists' speeches are external world events rather than the current speaker's own `assistant` turns. Stateless materialization eliminates role confusion, host reasoning leakage, and cross-speaker private-objective contamination.

#### B. Window-Size Governance & Architectural Evolution Boundaries

1. **Compact Workspace Context (`AGENTS.md`):** Pi always loads `AGENTS.md` even under `--no-extensions --no-skills --no-prompt-templates --no-mcp`, so keeping it terse minimizes fixed token overhead across all three agent classes.
2. **Stateful Host & Branch Restoration:** The interactive Host maintains its own conversation history and implements `restore(ctx)` to replay `ctx.sessionManager.getBranch()` entries on session reload or `/tree` branching.
3. **Source Budgeting & BM25 Retrieval (`sources.ts`, `source-index.ts`):** `loadSources()` enforces hard character budgets (`DEFAULT_MAX_CHUNK_CHARS = 3,000` per `[S#]` chunk, `DEFAULT_MAX_TOTAL_CHARS = 24,000` total), while BM25 + CJK bigram indexing lets Host (`search_source`) and Speakers (`lookup_source`) pull exact passages into the `tool` slot on demand.
4. **Whiteboard & Cross-Episode Compression (`whiteboard.ts`, `course.ts`):** `W1..Wn` ledger entries and `AGORA_PRIOR_CONTEXT` recaps provide dense state anchors for the critic, publisher, and subsequent course episodes.
5. **Anti-Injection Hardening & Remaining Evolution (detailed in `docs/adr/0001-speaker-context-slot-and-xml-boundaries.md` and `docs/agentic-engineering/prompt-context-engineering.md`):** (1) **Implemented:** session-invariant `private_objective` directives now live in `--append-system-prompt` (`system` slot); (2) **Implemented:** all 6 format builders emit explicit XML boundary tags paired with `SPEAKER_TRUST_BOUNDARY_PROMPT`; (3) **Future work:** rolling early-turn summarization for 20+ round runs to bound linear token growth.

### 2.4 Tool Governance Across Every Agent

Agora follows strict **least-privilege tool isolation** enforced via Pi CLI flags at process spawn time. Every built-in Pi coding tool (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`), every MCP server, every skill, and every prompt template is stripped from every agent.

| Agent Type | Spawn Site | Pi Flags Applied | Enabled Tools | Removed / Prohibited Capabilities |
| :--- | :--- | :--- | :--- | :--- |
| **Interactive Host** | `justfile` (`debate`, `podcast`, `boardroom`, `pitch`, `learn`, `salon`) | `--no-extensions --extension extensions/agora/index.ts --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim` | **5 Host tools:** `speak`, `search_source`, `stage_control`, `whiteboard`, `verify_claim` | All built-in Pi file/shell tools, all other extensions, skills, prompt templates, MCP tools. |
| **Course & Studio RPC Host** | `scripts/run-course.ts`, `scripts/run-studio.ts` | `--mode rpc --no-session --no-extensions --extension extensions/agora/index.ts --no-skills --no-prompt-templates --no-mcp --tools speak,search_source,stage_control,whiteboard,verify_claim` | **5 Host tools** (identical to Interactive Host) | Same as Interactive Host, plus `--no-session`. |
| **Speaker Subagent** | `extensions/agora/run.ts` | `-p --mode json --no-session --no-extensions --extension extensions/agora/speaker-tools.ts --no-skills --no-prompt-templates --no-mcp --tools calc[,lookup_source]` | **2 strictly read-only tools:** `calc` (safe recursive-descent arithmetic parser in `calc.ts`, zero `eval`) and `lookup_source` (read-only BM25 query against `AGORA_SOURCE_INDEX`) | All built-in file/shell tools, `speak`/stage mutations (cannot recursively spawn subagents), network writes, skills, MCP, sessions. |
| **8 Background Utility Evaluators & Planners** | `extensions/agora/utility-runner.ts` (shared by `judge`, `factcheck`, `study`, `course`, `producer`, `critic`, `research-publish`) | `-p --mode json --no-session --no-extensions --no-skills --no-prompt-templates --no-mcp --no-tools` | **None (`--no-tools`)** — constrained to structured JSON stdout | All tools, all extensions, skills, MCP, sessions. |

Notice the structural safety guarantee: **no agent can execute shell commands, mutate arbitrary workspace files, or trigger recursive agent loops**. Speakers can verify math (`calc`, recursive-descent parser with zero `eval`) and look up pre-indexed source passages (`lookup_source`), while all floor control, whiteboard mutations, and subagent spawning remain exclusively under the Host's governed extension.

---

## 3. Data Architecture

Agora separates version-controlled configuration/templates from gitignored local media and generated outputs.

### 3.1 Reference Voices, Prep Pipeline, and Embedding Cache (`voices/`, gitignored)

Local zero-shot voice cloning (`voice=qwen`) is powered by `extensions/agora/qwen.py` running via `uv run --script` on Apple Silicon MLX:

- **One-command voice preparation (`scripts/voice-prep.py`, `just voice-prep <input> <slot>`):** Converts any input audio/video recording via FFmpeg into a clean mono 24 kHz WAV at `voices/<slot>.wav` and transcribes it automatically with `mlx_whisper` into `voices/<slot>.txt`.
- **Slot mapping:** Default host `sorkin` maps to `moderator`; other built-in hosts (`dwarkesh`, `fridman`, `rogan`) and all 13 built-in speakers map to their ID; custom personas map to `voice.slot` or `id`.
- **Speaker embedding cache & startup prewarm:** `qwen.py` caches extracted reference speaker embeddings in memory (`_EMBEDDING_CACHE`) keyed by `(wav_path, mtime_ns, size)` so repeated turns skip redundant audio feature extraction while auto-invalidating whenever a reference file changes. `qwen.py` also accepts a `warmup` JSON stdin request, invoked automatically by `VoicePlayer.prewarm(slots)` on `session_start` so the first spoken turn starts without cold-start stalls.
- **Runtime verification & loudness:** Generates up to 3 attempts per ≤50-word chunk using `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-4bit`, verifies each take via `mlx-community/whisper-large-v3-turbo` word-error check (≤15% missing) + speaker cosine similarity (≥0.70) + silence/clipping checks, and normalizes loudness via two-pass FFmpeg `loudnorm` (`-20 LUFS`, `-1.5 dBTP`). Missing pairs fall back to `Qwen3-TTS-12Hz-1.7B-CustomVoice-4bit` presets; half-present pairs raise an explicit error.

### 3.2 Persona Library (Hosts and Speakers)

- **4 Built-in Dedicated Hosts** (`BUILTIN_HOSTS` in `speakers.ts`): `sorkin` (Andrew Ross Sorkin, default), `dwarkesh` (Dwarkesh Patel, `prompts/hosts/dwarkesh.md`), `fridman` (Lex Fridman, `prompts/hosts/fridman.md`), `rogan` (Joe Rogan, `prompts/hosts/rogan.md`). Any built-in or custom speaker can also be promoted to host via `host=<id>`, with collision validation (`assertHostNotInParticipants`) ensuring the host cannot simultaneously sit in `cast` or `guest`.
- **13 Built-in Speakers** (`BUILTIN_SPEAKERS` in `speakers.ts`, prompts in `prompts/<id>.md`): `trump`, `obama`, `amodei`, `pichai`, `hassabis`, `huang`, `nadella`, `zuckerberg`, `gates`, `gu`, `palihapitiya`, `rubio`, `vance`.
- **Custom & Inline Persona Library** (`personas.json`, `AGORA_PERSONAS`, or `StudioPlan.inlinePersonas`; template in `personas.example.json` containing `feynman`, `buffett`, `munger`, `jobs`): accepts a JSON array, `{ "personas": [...] }`, or an ID-keyed object. Supports file-based `prompt`, inline `promptText` / `inlinePrompt: true`, partial overrides on built-in speakers, custom `rgb` colors, `icon`, `model`, `thinking`, and `voice` settings.

### 3.3 Topics, Source Ingestion, and BM25 Indexing

Agora accepts topics in any language on the CLI or inside slash commands. For **source-grounded learning and studio research**, `extensions/agora/sources.ts` and `extensions/agora/source-index.ts` ingest and index:

- Local text/code/Markdown files (`.md`, `.txt`, `.ts`, `.py`, `.json`, etc.)
- Recursive directories (deterministic sort, skipping dotfiles and `node_modules`/`.git`)
- PDFs (extracted via `pdftotext` or Python `pypdf`)
- Web URLs (HTML stripped of scripts/styles/nav, with title extraction and arXiv support)
- Comma-separated combinations of any of the above, indexed into `[S1]..[Sn]` chunks searchable via BM25 + CJK bigrams (`search_source` and `lookup_source`).

### 3.4 Scenarios (`scenarios/`)

Scenarios are structured JSON files validated by `extensions/agora/scenario.ts` (or generated dynamically by `producer.ts`). The bundled sample `scenarios/example-ai-crisis.json` (*Emergency Semiconductor Export Controls & Frontier AI Compute Crisis*) demonstrates all three primitives:
- `briefing`: shared crisis context injected into the host's opening prompt.
- `objectives`: a map of `speakerId -> privateGoal` (e.g., distinct hidden agendas for `huang`, `amodei`, and `rubio`) isolated per speaker turn.
- `events`: round-indexed breaking news (`{ round, headline, detail }`) triggered once via `drainRoundEvents`, plus ad-hoc live events via `/event`.

### 3.5 Generated Outputs (`episodes/`, `courses/`, and `studio/`, all gitignored)

- **Single episodes (`episodes/YYYY-MM-DD_HH-MM_<format>_<topic-slug>/`, with atomic `-2`/`-3` collision suffixes):**
  - `transcript.md` (with optional Audience Q&A, Whiteboard `W1..Wn` ledger, Fact-Check, AI Judge, and Source Index appendices),
  - `meta.json` (structured run manifest capturing format, cast, models, token/cost/latency telemetry, and artifact inventory),
  - `episode.mp3` (when `record=on` and all segments have audio),
  - `study-notes.md` and `quiz.md` in `learn` mode.
- **Multi-episode courses (`courses/<timestamp>-<slug>/`):** `course.json` (structured syllabus + resumable per-episode progress schema for `just course-resume <dir>`) and `syllabus.md` (auto-updated table linking each episode's transcript, MP3, study notes, and quiz).
- **Autonomous Studio runs (`studio/<timestamp>-<slug>/`):** `studio-plan.json`, `research-dossier.json`, episode recordings/transcripts, and the goal deliverable (`decision-memo.md`, `diligence-qa.md`, `flashcards.md`, or `synthesis-brief.md`).

---

## 4. Terminal User Interface (TUI)

Agora renders a rich, true-color (24-bit ANSI RGB) Terminal User Interface inside Pi via `@earendil-works/pi-tui` (`extensions/agora/render.ts` and `extensions/agora/index.ts`), supporting all **6 formats** plus live session telemetry.

### 4.1 Core Visual Primitives (`extensions/agora/render.ts`)

- **Rounded RGB Cards (`card()`):** Width-capped at `MAX_WIDTH = 100` columns with `╭─ title ─── note ─╮` headers and `╰────╯` footers painted in each persona's 24-bit RGB color (`\x1b[38;2;r;g;bm`).
- **CJK-Aware Line Wrapping (`wrap()`):** Wraps ANSI-styled lines with `wrapTextWithAnsi` and prevents orphaned leading Chinese punctuation (`，。！？；：、）》」』”’`) by pulling them onto the prior line.
- **Streaming Speech Cards (`renderSpeech()`):** Displays the speaker's icon, colored name, progress/phase label, model short-name in the top-right corner, `"正在思考……"` before the first token arrives, and a live RGB block cursor (`▌`) while tokens stream in via `onUpdate`.
- **Host Question Callouts (`renderQuestion()`):** Renders `🎤 Host → Target` with a colored vertical bar (`┃`) framing the exact spoken English question.
- **Live Progress Widget & Telemetry HUD (`SessionTelemetrySummary`):** Persistent single-line footer (`ui.ui.setWidget("debate", [line])`) showing filled (`●`, colored per speaker) vs. empty (`○`) turn dots grouped by round, current phase/stage label, voice status (`🔊 语音开` / `🔇 语音关`), and live cumulative telemetry (`· 4.2k tok · 18.4s · $0.012`) tracking turns, total tokens, latency, and cost in real time.
- **Non-blocking Toast Notifications (`ui.ui.notify`):** Surfaces scenario loading, breaking news alerts, stage control actions, whiteboard updates, flagged fact-check warnings, convergence critic verdicts, audience queue counts, AI judge verdicts, study-pack generation, and episode export paths without interrupting the conversation stream.

### 4.2 TUI Layout Across All Six Formats

| Format | Banner Title & Roles | Speech Card Unit & Phase Label | Progress Widget & Telemetry HUD |
| :--- | :--- | :--- | :--- |
| **debate** | `今晚辩题` — `A VS B` (2 debaters) or stacked roster (3+) | `第 R/N 轮` | Grouped round dots + `第 R/N 轮` / `总结` + voice + telemetry HUD |
| **podcast** | `本期播客` — `嘉宾` + `主持人` | `第 T/N 问` | Guest-colored dots + `第 T/N 问` / `收尾` + voice + telemetry HUD |
| **boardroom** | `董事会决策` — `与会高管` + `主席` | `第 R/N 议程` | Grouped dots + `第 R/N 议程（界定问题/权衡取舍/最终表决）` / `决议` + voice + telemetry HUD |
| **pitch** | `创业路演` — `创始人` + `投资人` + `主持人` | `创始人路演` / `问答第 Q 轮` / `最终表决` · `第 S/Total 环节` | Total-speech dots + active pitch phase / `总结` + voice + telemetry HUD |
| **learn** | `本期学习播客` — `专家` + `主持人` | `<Stage Name> · 第 T/N 步` (e.g., `Intuition`, `Mechanics`, `Recap`) | Guest-colored dots + `第 T/N 步 · <Stage Name>` / `总结` + voice + telemetry HUD |
| **salon** | `圆桌沙龙` — `沙龙嘉宾` + `主持人` | `<Phase> · 第 R/N 轮` (`多元视角` / `思想碰撞` / `融会贯通`) | Grouped dots + `第 R/N 轮（<Phase>）` / `总结` + voice + telemetry HUD |

---

## 5. Documentation Ecosystem

Agora maintains five complementary documentation artifacts targeting different audiences:

| Artifact | Path | Target Audience & Purpose |
| :--- | :--- | :--- |
| **Project README** | `README.md` | Primary Chinese user manual: prerequisites, quick start, all 6 formats, resumable courses, Autonomous Studio (`just studio`), switchable hosts, custom personas, interactive commands, scenarios, `just voice-prep` & Qwen3-TTS setup, and testing. |
| **Agent Instructions** | `AGENTS.md` | Compact repository contract automatically loaded into Pi's project context on every host and subagent run; summarizes language rules, format contracts, directory layout, and test commands. |
| **Session Handoff** | `HANDOFF.md` | Engineering status briefing mapping every subsystem (`justfile`, `extensions/agora/*`, `prompts/*`, `scripts/*`) to its implementation and verification commands. |
| **Interactive Playbook** | `playbook.html` | Self-contained bilingual (EN/ZH) interactive web guide with visual walkthroughs, copyable CLI recipes, learning workflows, and exact JSON schemas for `personas.json` and `scenarios/*.json`. |
| **Prompt & Context Engineering Guide** | `docs/agentic-engineering/prompt-context-engineering.md` | Deep-dive engineering playbook on Prompt vs. Context boundaries, LLM 4-role wire-slot placement, Prompt Caching vs. Indirect Prompt Injection, and stateless Context Materialization. |
| **Architecture Decision Record** | `docs/adr/0001-speaker-context-slot-and-xml-boundaries.md` | ADR-0001 recording the diagnosis, tradeoffs, and implementation of moving `private_objective` to the `system` slot and adding XML data/instruction boundaries. |
| **Technical White Paper** | `docs/technical-paper/agora-technical-paper.{md,html,pdf}` | This v2.0 architectural reference documenting the execution workflow, Autonomous Studio, the three Pi agent classes and four cornerstones (Model, Prompt, Context, Tools), data contracts, TUI design, and verification coverage. |

---

## 6. Verification & Test Coverage

The repository ships with **245 automated tests** (`just test`), all runnable offline without downloading speech or LLM weights:

- **229 Bun/TypeScript tests across 21 test files** under `tests/`: covering persona validation, host switching, all 6 format state machines, audience queue, scenario & private-objective isolation, speaker `system` slot & XML trust boundaries (`speaker-context.test.ts`), BM25 + CJK bigram source indexing (`source-index.ts`), safe recursive-descent calculator (`calc.ts`), read-only speaker tools (`speaker-tools.ts`), stage controller (`stage-control.ts`), whiteboard ledger (`whiteboard.ts`), unified utility runner (`utility-runner.ts`), judge & active mid-turn fact-checker (`judge.ts`, `factcheck.ts`), source ingestion & study-pack generation, resumable course planning (`course.ts`), Autonomous Producer (`producer.ts`), Convergence Goal Critic (`critic.ts`), Pre-Show Researcher & Post-Show Publisher (`research-publish.ts`), voice `[S#]` citation stripping (`voice.ts`), TUI rendering & telemetry HUD (`render.ts`), human-readable episode folders, `meta.json` & MP3 export (`episode.ts`), and `bun build` compilation checks.
- **16 Python unit tests:** 9 tests in `tests/test_qwen.py` (chunking, quality assessment, retries, loudness normalization, `_EMBEDDING_CACHE` hit/invalidation, and `warmup` stdin handling) + 7 tests in `tests/test_voice_prep.py` (FFmpeg 24 kHz mono conversion, `mlx_whisper` transcript generation, CLI validation, and overwrite guards).
