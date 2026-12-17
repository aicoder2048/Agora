# Agora 互动课程：从使用到智能体工程

12 课，分 3 步：

| 步骤 | 课程 |
|---|---|
| 1 功能篇：上手使用 | AG01 全景与启动 · AG02 六种节目格式 · AG03 会话互动、剧本、多集课程与自主演播室 · AG04 语音 · AG05 目录结构与数据流 |
| 2 技术篇：智能体四大基石 | AG06 三类 Pi Agent 与大模型 · AG07 提示词 · AG08 上下文 · AG09 工具 |
| 3 技术篇：智能体工程 | AG10 提示词工程与上下文工程的边界 · AG11 实战：ADR-0001 · AG12 Harness 工程与全课复盘 |

来源是 Agora 仓库自己的文档和源码：白皮书、Prompt/Context 工程专文、ADR-0001、README.md、playbook.html、justfile 和 `extensions/agora/`。清单见 `tools/sources.json`。

## 打开课程

在 Agora 根目录运行：

```sh
just lessons
```

然后打开 <http://127.0.0.1:8777/lessons/>。不开服务也能直接双击 `index.html` 学，只是没有 AI 助教和 AI 讲师。

## AI 助教

右栏的助教读过本课的全部来源。选中一段话问它，或点演示右上角的“问 AI”。

- 模型是 DeepSeek，走 DeepSeek 官方 API，**按量计费**。key 放在 `lessons/.env`（`DEEPSEEK_API_KEY=...`），只在本机服务里用。`.env` 已被 git 忽略。
- 助教能联网（DeepSeek Search / Fetch，每 1000 次 0.75 美元）。在 `.env` 写 `DEEPSEEK_WEB=off` 关闭。
- “记笔记”把选中的对话整理成 Markdown，存在 `study-notes/`。

## AI 讲师

讲师打开一个 Chrome 窗口，带你走读每一课：滚动并高亮正在讲的地方，亲手操作演示，用语音讲解，遇到常见疑问就在右栏公开问助教。讲完一课倒数 5 秒进入下一课。

```sh
just lessons --lecture          # 从 AG01 开讲
just lessons --lecture AG06     # 从某一课开讲
just lecture AG02 --from s3     # 课程服务已在另一个终端运行时，从某一节开讲
```

控制键：空格暂停/继续，← / → 上一步/下一步，`R` 换个讲法，`Esc` 离开输入框。

- 需要 just ≥ 1.54（Ctrl+C 才能干净退出）和本机 Chrome。
- 语音用 edge-tts，免费，但要联网。音频不进 git（`lessons/lecturer/audio/` 已被忽略）。第一次先合成：`just lecture-audio`（每课约 1 分钟）；不合成时讲师边讲边合成。
- 讲师的代问和你自己的提问，每次是一个 DeepSeek 请求（按量计费）。每课 1–2 次代问。
- “换个讲法”：`.env` 里有 `MOONSHOT_API_KEY` 时用 Kimi，否则用 DeepSeek。

讲稿在 `lecturer/scripts/AG01.json`…，写法见 `lecturer/AUTHORING.md`。改了课程页以后运行 `just lecture-check --readouts`，核对讲稿里的数字。

## 维护

- 课程编写规范：`AUTHORING.md`。
- 来源变了以后，课程页顶部会提示。运行 `uv run --no-project python tools/serve.py --check` 看漂移，改完课文再 `--snapshot`。
- 单元测试：`uv run --no-project python -m unittest discover -s tools -p "test_*.py"`；讲师：`cd lecturer && uv run pytest -q`。都不调用模型。
