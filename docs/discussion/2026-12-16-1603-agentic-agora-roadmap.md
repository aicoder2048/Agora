# Agora Roadmap Discussion: Agentic Tools, Harness Engineering & Autonomous Studio

**Timestamp:** 2026-12-16 16:03:37 PST  
**Context:** Architectural brainstorming on expanding Agora's Pi tool surface, harness engineering for better UX, and evolving Agora from a fixed-round conversation studio into a goal-driven autonomous multi-agent system.

---

## Current Baseline

- **Host / Moderator Pi Agent:** Holds exactly one custom tool (`speak`) via `--tools speak` (`extensions/agora/index.ts`), with all built-in Pi coding tools, MCP servers, skills, and prompt templates stripped.
- **Speaker & Utility Subagents:** Run statelessly (`--no-session`) with **zero tools** (`--no-tools`).
- **Execution model:** User specifies format, host, cast/guest, round count, and optional sources/scenarios up front; state machines advance deterministically through fixed rounds.

---

## 1. High-Value Tools to Develop & Register

### 1.1 Host / Moderator Agent Tools (Showrunner Capabilities)

| Tool | Purpose & Value |
| :--- | :--- |
| **`search_source(query)`** | Instead of injecting up to 24,000 characters of `sources.ts` into every turn, index large corpora (books, repos, 10+ PDFs) and let the host pull exact `[S#]` passages on demand to grill a guest or verify a quote. |
| **`verify_claim(claim, speaker)`** | Elevates `factcheck.ts` from a passive post-speech hook into an active tool so the host can challenge a suspicious statistic *mid-turn* before calling the next speaker (optionally backed by read-only web search when online). |
| **`stage_control`** (`grant_rebuttal`, `call_straw_poll`, `inject_pivot`, `conclude`) | Replaces rigid fixed round counts. Lets the host grant a 1-turn rebuttal during a sharp clash, run a mid-session straw poll in `boardroom`/`pitch`, or close early once consensus is reached. |
| **`whiteboard(action, item)`** | A shared structured scratchpad (`add_claim`, `log_tradeoff`, `record_vote`, `mark_open_question`) rendered live in the TUI and exported directly into board minutes or `study-notes.md`. |
| **`caucus(speaker, prompt)`** | For `boardroom`, `pitch`, or crisis `scenarios/`, lets the chair run a brief 1-on-1 private check-in with a single participant before returning to the main floor. |

### 1.2 Speaker Subagent Tools (Strictly Read-Only & Sandboxed)

Keep speakers barred from `speak`, shell, and file-write tools so turn-taking and process safety remain deterministic, while adding targeted cognitive tools:

| Tool | Purpose & Value |
| :--- | :--- |
| **`lookup_source(query)`** | Lets experts in `learn` or `debate` query a large local corpus on demand and cite verified `[S#]` chunks instead of relying on a truncated prompt slice. |
| **`calc(expression)`** | Deterministic math / unit-economics evaluator for `pitch` (margins, burn, TAM), `boardroom` (capex ROI), and `learn` (formulas) to eliminate LLM arithmetic hallucinations. |
| **`web_lookup(query)`** *(opt-in via `web=on`, rate-limited & cached)* | Lets speakers retrieve post-cutoff facts during current-events debates or podcasts instead of guessing statistics. |

---

## 2. Harness Engineering to Upgrade UX

1. **Pre-warm Qwen3-TTS & Cache Speaker Embeddings:**
   - Currently `extensions/agora/qwen.py` starts lazily on the first `say()` and recomputes `embedding(tts, wav)` on every turn (`qwen.py:134`).
   - Pre-warming the worker at `session_start` and `@cache`-ing each slot's reference speaker embedding cuts first-turn latency significantly.
2. **One-Command Voice Prep (`just voice-prep <clip.mp4|wav> <slot>`):**
   - Automates creating `voices/<slot>.wav` (mono, 24 kHz, trimmed via `ffmpeg`) and `voices/<slot>.txt` (auto-transcribed via `mlx_whisper`), removing the biggest onboarding friction for local Qwen3-TTS cloning.
3. **Live Barge-In & Steering (`/steer <direction>`):**
   - Beyond queuing `/ask` for the next turn, let the user interrupt audio playback immediately, steer the host's next angle, or inject a live follow-up mid-round.
4. **Usage, Cost & Latency HUD + Run Manifest (`meta.json`):**
   - `extensions/agora/run.ts` already returns `usage` per turn, yet it is not displayed or persisted. Surfacing cumulative token/cost/latency in the progress bar and writing `meta.json` per episode makes model benchmarking (`deepseek-flash` vs `gpt-6.3-astra`) effortless.
5. **Resumable Courses (`--resume <course-dir>`):**
   - Allow `scripts/run-course.ts` to skip completed episodes and retry only failed ones so 8–12 episode unattended courses are crash-resilient.
6. **Optional Local Web Studio:**
   - Stream extension events over SSE from a lightweight Bun server so listeners can read transcripts, click `[S#]` citations, scrub generated audio, and submit `/ask` or `/event` from a browser alongside the TUI.

---

## 3. Making Agora Truly Agentic & Autonomous Toward a Goal

Today Agora is **script-driven**: the user specifies format, host, cast, rounds, and sources up front. To make Agora **goal-driven** (for example: *"Stress-test our Series B pitch until every diligence objection is resolved"* or *"Turn these 5 papers into a 4-episode mastery course with code labs"*), layer five autonomous loops over the existing engine:

1. **Autonomous Producer / Showrunner (`just studio "<goal>"`):**
   - Accepts a plain-language goal plus optional files/URLs and autonomously chooses the format (or a **multi-stage pipeline**, e.g., `learn` briefing → `debate` stress-test → `boardroom` decision), selects the host and cast (or synthesizes tailored inline personas and private objectives), and defines explicit **exit criteria**.
2. **Convergence-Based Stopping Instead of Fixed Rounds:**
   - Evolve `judge.ts` into a phase-level **Goal Critic** bounded by a `max_rounds` safety cap:
     - `boardroom`: iterate trade-offs until supermajority consensus or a clearly framed deadlock memo is reached.
     - `pitch`: continue Q&A until every investor's top diligence blockers are resolved and converted into concrete invest/pass conditions.
     - `learn`: adapt dynamically — insert an extra deep-dive or misconception turn when gaps remain rather than marching mechanically through fixed turns.
3. **Autonomous Pre-Show Research & Briefing:**
   - Before Turn 1, a Research Agent gathers relevant local files/repos/URLs, builds a deduplicated `[S1]..[Sn]` dossier, and drafts opposing steelman briefs for each speaker so Turn 1 starts at expert depth.
4. **Goal-Specific Post-Show Deliverables (Publisher Agent):**
   - Synthesize deliverables matched to the user's goal beyond `transcript.md` + `episode.mp3`: an executive decision memo (`boardroom`), investor diligence Q&A + risk matrix (`pitch`), Anki flashcards / hands-on exercises (`learn`), or an RSS podcast feed (`course`).
5. **Closed-Loop Quality Gate & Persistent Studio Memory:**
   - For unattended runs, run a post-episode Critic verifying persona fidelity, `[S#]` citation grounding, and audio completeness — automatically regenerating only weak segments before publishing.
   - Maintain a lightweight local memory (`studio-memory.json`) of the user's background, mastered concepts, and prior decisions so future sessions skip already-known basics and build continuously over time.

---

## Recommended Starting Milestones

1. **Milestone A (Highest-leverage Autonomy):** `just studio "<goal>"` Producer Agent + Convergence-based stopping loop (`Goal Critic` + `stage_control`).
2. **Milestone B (Highest-leverage UX & Tools):** `qwen.py` pre-warm & embedding cache + `just voice-prep` + `search_source` / `lookup_source` tool + `meta.json` telemetry HUD.

---

## 4. Prioritized & Sequenced Implementation Roadmap

Ordered by **dependency chain** (each wave unlocks the next) and **value-to-effort ratio**:

| Seq | Item | Area | Priority | Value / Effort | Why This Position in Sequence |
| :-: | :--- | :--- | :-: | :--- | :--- |
| **1** | **Qwen3-TTS pre-warm, embedding cache & `just voice-prep`** | 2 · Harness | **P0** | **High / Low** (1–2 hrs) | Instant UX win on every voiced run; removes manual `voices/<slot>.wav` + `.txt` onboarding friction with zero architectural risk. |
| **2** | **Telemetry HUD (`usage`/latency) + `meta.json` + `--resume` for `run-course.ts`** | 2 · Harness | **P0** | **High / Low** (2–3 hrs) | Establishes observability and crash-resilient checkpoints *before* introducing multi-step autonomous runs. |
| **3** | **`search_source` (Host) & `lookup_source` (Speaker) tools** | 1 · Tools | **P1** | **Very High / Medium** | Breaks the 24k-char prompt cap in `sources.ts` so Agora scales to whole repos, books, and 10+ PDFs with verified `[S#]` citations. Unlocks #8. |
| **4** | **`stage_control` & `whiteboard` tools (Host)** | 1 · Tools | **P1** | **Very High / Medium** | Replaces rigid fixed-round pacing with dynamic rebuttals/polls/early-conclude and builds a live structured artifact. **Direct prerequisite for #7.** |
| **5** | **`verify_claim` (Host) & `calc` (Speaker) tools** | 1 · Tools | **P1** | **High / Low–Med** | Upgrades fact-checking from passive post-speech to active mid-turn interrogation and eliminates math hallucinations in `pitch`/`boardroom`/`learn`. |
| **6** | **Autonomous Producer (`just studio "<goal>"`)** | 3 · Agentic | **P1** | **Very High / Medium** | First true goal-driven entrypoint: turns a plain-language goal + files into format selection, host/cast (or inline personas), scenario, and exit criteria. |
| **7** | **Convergence-Based Stopping (`Goal Critic`)** | 3 · Agentic | **P1** | **Very High / Medium** | Pairs `judge.ts` rubric evaluation with #4 (`stage_control`) so shows stop when the goal is met (consensus, diligence cleared, concept mastered) rather than after fixed N rounds. |
| **8** | **Pre-Show Research & Post-Show Publisher Agents** | 3 · Agentic | **P2** | **High / Medium** | Builds on #3 (`search_source`) and #4 (`whiteboard`) to prepare steelman dossiers before Turn 1 and emit goal-specific artifacts (decision memos, diligence Q&A, flashcards, RSS). |
| **9** | **Live Barge-In (`/steer`) & `caucus` tool** | 1 & 2 | **P2** | **Medium–High / Medium** | Deepens human-in-the-loop control during interactive sessions (instant audio pause + direction pivot + 1-on-1 chair check-in). |
| **10** | **Closed-Loop Quality Gate & Persistent `studio-memory.json`** | 3 · Agentic | **P2** | **High / Med–High** | Enables unattended overnight reliability (auto-regenerate weak segments) and cross-session continuity (skip mastered basics, recall prior boardroom decisions). |
| **11** | **Opt-in `web_lookup` (Speaker) & Local Web Studio (SSE)** | 1 & 2 | **P3** | **Medium / High** | High polish, higher maintenance surface; best added after the core tool and autonomous producer loops stabilize. |

### Recommended 3-Sprint Execution Plan

- **Sprint 1 (Foundation & Fast Wins — Items 1–2):** Ship immediate audio latency + onboarding wins and add `meta.json` + course `--resume` so every later experiment is measurable and resumable.
- **Sprint 2 (Agentic Tool Belt — Items 3–5):** Give the Host real showrunner tools (`search_source`, `stage_control`, `whiteboard`, `verify_claim`) and speakers safe read-only tools (`lookup_source`, `calc`).
- **Sprint 3 (Autonomous Studio — Items 6–8):** Layer `just studio "<goal>"`, convergence-based stopping, and pre/post-show Producer/Publisher agents directly on top of the Sprint 2 tools.
