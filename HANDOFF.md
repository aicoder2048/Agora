# Agora session handoff

Updated December 16, 2026. **All 8 roadmap capabilities plus Source-Grounded Learning Mode, the Multi-Episode Course Generator, and Roundtable Salon are now implemented**: configurable personas, MP3 + transcript export, arbitrary participant counts, 6 conversation formats (`debate`, `podcast`, `boardroom`, `pitch`, `learn`, `salon`), NotebookLM-style source ingestion (`AGORA_SOURCE` + auto-detected PDF/dir/URL inputs), automatic `study-notes.md` & `quiz.md` generation (`/notes`, `/quiz`), multi-episode podcast courses (`just course` / `just course-plan`), audience interaction (`/ask`), independent AI judges (`judge=on` / `/judge`), live fact-checking (`factcheck=on` / `/factcheck`), and private objectives + evolving scenarios (`scenario=` / `/scenario` / `/event`). See [playbook.html](playbook.html) for the interactive guide.

## Start here

The canonical workspace is `~/Python/Playground/Agora` on an Apple Silicon Mac. The old `Debate` path is a compatibility symlink. This directory has no Git repository. Preserve the existing files, particularly the local recordings and episodes. Read [AGENTS.md](AGENTS.md) and [README.md](README.md) first.

```sh
cd ~/Python/Playground/Agora
just speakers
just test
just cast=huang,rubio voice=qwen record=on debate "Should schools set aside one day a week for student projects?" 1
just guest=huang voice=qwen record=on podcast "What happens when computing becomes cheap?" 2
just cast=huang,nadella,amodei voice=off boardroom "Should we double next-gen compute capex?" 3
just cast=huang,palihapitiya,gates voice=off pitch "AI-native ERP for mid-market manufacturers" 2
just guest=hassabis level=intermediate duration=30 style=socratic record=on voice=off learn "Reinforcement learning from first principles"
just personas=personas.example.json cast=feynman,hassabis,munger,huang voice=qwen record=on salon "How breakthroughs happen at the intersection of physics, biology, and AI" 3
just learn paper.pdf
just level=intermediate course-plan "Transformer architecture and LLMs" 6
just level=intermediate duration=30 record=on voice=off course "Modern Distributed Systems" 4
just host=dwarkesh guest=hassabis level=intermediate duration=30 style=socratic voice=off learn "Reinforcement learning from first principles"
just personas=personas.example.json host=fridman cast=feynman,hassabis,munger,huang voice=off salon "How breakthroughs happen at the intersection of physics, biology, and AI" 3
just host=rogan guest=huang voice=off podcast "What happens when computing becomes cheap?" 6
just host=obama cast=huang,amodei voice=off debate "Should frontier AI models be open weights?" 2
just personas=personas.example.json host=feynman guest=huang voice=off learn "How GPUs and CUDA work from first principles"
just cast=huang,amodei,rubio scenario=scenarios/example-ai-crisis.json judge=on factcheck=on record=on voice=off debate "Emergency AI Chip Export Controls" 3
```

Commands with `voice=qwen` or `voice=on` run real Pi models and generate audio; use `voice=off` for text-only runs. Default `just debate "Topic"` remains backwards-compatible: Trump and Obama, 3 rounds, Edge TTS, no recording, judge/factcheck off. Use `just --list` for all recipes.

## What works

- **Switchable Host (`host=<id>` / `AGORA_HOST`)**: Ships with **4 dedicated built-in hosts** running `openai-codex/gpt-6.3-astra` with `--thinking medium`: `sorkin` (Andrew Ross Sorkin, default), `dwarkesh` (Dwarkesh Patel), `fridman` (Lex Fridman), and `rogan` (Joe Rogan). You can also pass any built-in or custom speaker ID as `host=<id>` for any format (e.g. `just host=dwarkesh guest=hassabis learn "..."`, `just host=fridman cast=feynman,hassabis,munger,huang salon "..."`, `just host=rogan guest=huang podcast "..."`, `just host=obama cast=huang,amodei debate "..."`, or `just personas=personas.example.json host=feynman guest=huang learn "..."`); speaker host IDs are validated not to collide with `cast`/`guest`.
- **Configurable personas & arbitrary participant count**: 13 built-in speakers (`trump`, `obama`, `amodei`, `pichai`, `hassabis`, `huang`, `nadella`, `zuckerberg`, `gates`, `gu`, `palihapitiya`, `rubio`, `vance`) plus custom personas loaded from `personas.json` or `personas=<path>` (`AGORA_PERSONAS`; see [personas.example.json](personas.example.json), which includes `feynman`, `buffett`, `munger`, and `jobs`). Supports file prompts, inline prompts (`inlinePrompt` / `promptText`), and overrides on built-in personas. Default debate cap is 6; set `max_cast=8` or `max_cast=unlimited` (`AGORA_MAX_CAST`) to allow larger panels.
- **6 conversation formats**:
  - `debate` (`/debate [rounds] topic`, default 3 rounds, range 1–10) with Andrew Ross Sorkin (`prompts/moderator.md`).
  - `podcast` (`/podcast [turns] topic`, default `guest=huang`, 6 questions, range 1–20) with `prompts/podcast-host.md` and `prompts/podcast-guest.md`.
  - `boardroom` (`/boardroom [rounds] topic`, default 3 agenda items, range 1–10) with `prompts/boardroom-host.md` (frame → trade-offs → final vote).
  - `pitch` (`/pitch [rounds] project`, default 2 Q&A rounds, range 1–6; `cast[0]` is founder, remaining are investors) with `prompts/pitch-host.md` and `prompts/pitch-guest.md` (pitch → Q&A → invest/pass verdict).
  - `learn` (`/learn [turns] topic-or-source`, default `guest=huang`, progressive stages from Intuition through Recap, range 1–20) with `prompts/learn-host.md` and `prompts/learn-guest.md`. Controlled by `level` (`beginner|intermediate|advanced`), `duration` (`10|30|60` → 4/8/12 default turns), `style` (`socratic|technical|storytelling`), `background`, and `source`.
  - `salon` (`/salon [rounds] topic`, default 3 rounds, range 1–10, 2+ panelists) with `prompts/salon-host.md` and `prompts/salon-guest.md` — a collaborative, cross-disciplinary roundtable (`多元视角` → `思想碰撞` → `融会贯通`) where thinkers build on and synthesize each other's ideas.
- **Source-grounded learning & study pack**: `source=<path|dir|pdf|url>` (`AGORA_SOURCE`) or passing a local file, directory, PDF, or URL directly to `just learn` / `/learn` auto-ingests and chunks the material with `[S1]..[Sn]` citations (`extensions/debate/sources.ts`). On completion with `record=on` — or on demand via `/notes` and `/quiz` — Agora generates `study-notes.md` and `quiz.md` alongside `transcript.md` and `episode.mp3`.
- **Multi-episode course generator**: `just course "Topic" [count]` and `just course-plan "Topic" [count]` (`plan_only=on`) plan 2–12 progressive episodes (`prompts/course-planner.md`), write `courses/<timestamp>-<slug>/{course.json,syllabus.md}`, and sequentially run episodes 01..N via Pi RPC with `AGORA_PRIOR_CONTEXT` continuity, updating `syllabus.md` with links to each episode's artifacts.
- **Audience interaction**: `/ask <question>` or `/ask @speaker <question>` queues audience questions that the host weaves into the next turn and appends to `transcript.md`.
- **Independent AI judge**: `judge=on` (`AGORA_JUDGE=on`) runs an independent judge (`prompts/judge.md`) automatically at session end, or on demand via `/judge`, displaying scores/winner and appending the verdict to `transcript.md`.
- **Live fact-checking**: `factcheck=on` (`AGORA_FACTCHECK=on`) or `/factcheck` checks factual claims after each speech (`prompts/factchecker.md`), surfaces flagged claims to the host/UI without blocking the show, and appends a fact-check report to `transcript.md`.
- **Private objectives & evolving scenarios**: `scenario=<path>` (`AGORA_SCENARIO`) or `/scenario <path>` loads JSON scenarios (see [scenarios/example-ai-crisis.json](scenarios/example-ai-crisis.json)) with shared briefing, per-speaker isolated private objectives (injected only into that speaker's prompt, never leaked to others or transcripts), and round-triggered breaking news; `/event <headline>` injects live breaking events mid-session.
- **MP3 + transcript export**: `record=on` creates a unique directory under `episodes/` with `transcript.md` (including any audience, fact-check, and judge sections) and `episode.mp3` when all segments have audio.
- **Language**: Topics can be in any language; all spoken output is English including the opening AI disclosure. UI and CLI prompts stay in Chinese.

## How the code fits together

| Area | Implementation |
|---|---|
| Launch | [justfile](justfile) configures `moderator_model` (default `openai-codex/gpt-6.3-astra`, `--thinking medium`) and exports `AGORA_HOST`, `AGORA_CAST`, `AGORA_GUEST`, `AGORA_RECORD`, `AGORA_PERSONAS`, `AGORA_SCENARIO`, `AGORA_JUDGE`, `AGORA_FACTCHECK`, `AGORA_MAX_CAST`, `AGORA_LEVEL`, `AGORA_DURATION`, `AGORA_STYLE`, `AGORA_BACKGROUND`, `AGORA_SOURCE`, `AGORA_PLAN_ONLY`, and `DEBATE_VOICE`, with recipes `speakers`, `debate`, `podcast`, `boardroom`, `pitch`, `learn`, `salon`, `course`, `course-plan`, and `test`. |
| Personas & formats | [speakers.ts](extensions/debate/speakers.ts) loads/validates built-in + custom personas, `AGORA_MAX_CAST`, and format parsing (including `learn` and `salon`). [debate.ts](extensions/debate/debate.ts), [podcast.ts](extensions/debate/podcast.ts), [formats.ts](extensions/debate/formats.ts), and [learn.ts](extensions/debate/learn.ts) implement pure state machines and format metadata. [prompts/](prompts/) holds character and role prompts (including `learn-host.md`, `learn-guest.md`, `salon-host.md`, `salon-guest.md`, `study-notes.md`, `course-planner.md`). |
| Learning & courses | [sources.ts](extensions/debate/sources.ts) ingests files, directories, PDFs, and URLs into `[S1]..[Sn]` chunks; [study.ts](extensions/debate/study.ts) generates `study-notes.md` and `quiz.md`; [course.ts](extensions/debate/course.ts) & [run-course.ts](scripts/run-course.ts) plan syllabi, manage `AGORA_PRIOR_CONTEXT`, and execute multi-episode courses. [playbook.html](playbook.html) provides an interactive usage and learning guide. |
| Interactive features | [audience.ts](extensions/debate/audience.ts) manages `/ask` queues; [scenario.ts](extensions/debate/scenario.ts) handles briefings, isolated private objectives, and breaking events; [judge.ts](extensions/debate/judge.ts) and [factcheck.ts](extensions/debate/factcheck.ts) run independent judge and live fact-check subprocesses. |
| Orchestration & UI | [index.ts](extensions/debate/index.ts) wires all 6 formats, slash commands (`/debate`, `/podcast`, `/boardroom`, `/pitch`, `/learn`, `/salon`, `/voice`, `/ask`, `/factcheck`, `/judge`, `/scenario`, `/event`, `/notes`, `/quiz`), sequential `speak` tool, lifecycle restoration, voice, and export. [render.ts](extensions/debate/render.ts) renders banners, speech cards, and progress bars. [run.ts](extensions/debate/run.ts) spawns stateless `pi -p --no-session` turns over stdin (supporting file or inline `promptText`). |
| Audio & export | [voice.ts](extensions/debate/voice.ts) queues playback; [qwen.ts](extensions/debate/qwen.ts) & [qwen.py](extensions/debate/qwen.py) run local MLX Qwen3-TTS with Whisper quality checks; [episode.ts](extensions/debate/episode.ts) writes `transcript.md` (with optional appendix sections), extra files (`study-notes.md`, `quiz.md`), and FFmpeg `episode.mp3`. |

## Voice quality and local assets

All 14 built-in people have paired `voices/<slot>.wav` and `.txt` files. Preserve the replacement Huang and Rubio references. [Source notes](voices/sources.md) document the 11 additions. Public availability does not establish permission to redistribute recordings. Keep the AI disclosure and use authorized recordings.

Qwen uses the Base model with a reference pair, or CustomVoice when both files are absent (a partial pair raises an error). It generates up to three takes per 50-word segment with Whisper verification and falls back to text-only if quality fails. Both Qwen and Edge target −20 LUFS. Keep `voices/` and `episodes/` out of version control.

## Suggested next milestones

1. End-to-end live Pi smoke tests for `boardroom`, `pitch`, `scenario`, `judge=on`, and `factcheck=on` with `record=on` and `voice=qwen`.
2. Additional built-in personas and authorized voice slots from the wishlist: Steve Jobs, Elon Musk, Warren Buffett, Charlie Munger, Jeff Bezos, Peter Thiel, Sam Altman, Richard Feynman, Lex Fridman, Joe Rogan, and Mark Cuban.
