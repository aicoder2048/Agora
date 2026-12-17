# 课程编写规范（给写课程的人和 AI 看）

本课程的来源是 Agora 仓库自己的文档和源码，全部登记在 `tools/sources.json`：技术篇以 `docs/technical-paper/agora-technical-paper.zh.md`（白皮书）、`docs/agentic-engineering/prompt-context-engineering.md`（专文）、`docs/adr/0001-speaker-context-slot-and-xml-boundaries.md`（ADR-0001）为准；功能篇以 `README.md`、`playbook.html`、`justfile` 为准。**文档与源码不一致时以源码为准**（`extensions/agora/*.ts`），并在课文里写明。
布局：左 = 学习路线与本课小节，中 = 图文课程，右 = AI 助教。

每篇课程 = 课程目录根下一个独立 HTML。双击就能打开（`file://`）；AI 助教需要本地服务 `tools/serve.py`。

**参考样板：`AG01-overview-justfile.html`。** 写新课之前先完整读一遍它，照它的结构、组件和语气写。

## 1. 文件与目录

| 路径 | 用途 |
|---|---|
| `Lxx-*.html` | 课程页。文件名必须和 `assets/course-lib.js` 里 `CL.LESSONS` 的 `file` 一致 |
| `assets/course-config.js` | 课程配置：`CL.CONFIG`、`CL.STEPS`、`CL.LESSONS`、可选 `CL.TUTOR_*`；多课共用的课程函数也挂在这里的 `CL` 上 |
| `assets/course-theme.css` | 多课共用的课程样式，只用 CSS 变量。单课的局部样式写在那一课的 `<style>` 里 |
| `assets/course.css` | 公用样式。框架文件，各门课相同，不要改 |
| `assets/course-lib.js` | 公用脚本。框架文件，不要改 |
| `assets/course-tutor.js` | AI 助教前端（自动加载；可拖宽、可“记笔记”）。框架文件，不要改 |
| `notes.html` | 学习笔记页：列出并渲染 `study-notes/*.md` |
| `study-notes/` | 从助教对话整理出的 Markdown 笔记（服务端写入） |
| `assets/glossary-data.js` | 共用术语表 + 分类表 `CL_GLOSSARY_CATS` |
| `assets/glossary-add-<课号>.js` | 写课时新增术语的临时文件，最后由 `node tools/finalize.mjs --merge` 合并 |
| `img/` | 空。原文没有配图（白皮书、专文、ADR、playbook.html 都没有 img/svg），课程用内联 SVG 示意图 |
| `tools/sources.json` | 来源清单：课程名、端口、助教人设与课程规则，以及每个来源的 `path` / `scope` / `aliases` / `snapshot`（见第 9 节） |
| `tools/serve.py` | 本地服务 + DeepSeek 转发。各门课逐字相同，不要改；课程配置都在 `sources.json` |
| `errata.md` | AI 助教发现的“课文与来源矛盾”（服务端写入，作者核对后改课文、删条目） |
| `tools/check_page.py` | 真 Chrome 检查：JS 错误、坏链接、缺术语、演示没渲染、图片没加载、横向滚动 |
| `tools/finalize.mjs` | 合并术语、生成“出现在哪些课程”反向链接、报告缺失术语 |

## 2. 页面骨架（照抄 L01）

```html
<head>  course.css → course-theme.css → glossary-data.js → course-config.js → [glossary-add-X.js] → course-lib.js
<header id="cl-topbar"></header>
<div class="layout">
  <aside class="toc"> 本课目录 <ol><li><a href="#s1">…</a></li>… </ol></aside>
  <main>
    .hero（kicker = "Lxx · 步骤名"，h1，一句导语，.meta）
    .objectives（学完本课，你能够：3–5 条，动词开头）
    section.lesson-sec#s1 … #sN   每节 h2 带 <span class="num">01</span>
    最后一节：自测（3–5 道 .quiz）+ 速记表 + 相关课程 .related
    <nav id="cl-pager" data-current="本文件名.html"></nav>
    <p class="disclaimer">原文出处 + “补充内容和模拟演示是课程作者的解释”</p>
  </main>
</div>
<script> CL.onReady(function(){ … }) </script>
```

## 3. 组件速查

- 原文配图：`<figure class="fig"><img src="img/fig04.jpg" alt="…"><figcaption><b>原文图 4</b>说明</figcaption></figure>`。点图放大；AI 助教自动加“问 AI”（把图片发给模型）。
- 原文金句：`blockquote.src` + `<cite>§2.1</cite>`，原样引用，少量。
- `.callout.rule` 核心规则；`.callout.note` 补充（**作者补充一律放这里，标题写“补充”**）；`.callout.tip` 提示；`.callout.warn` 局限/常见误解。第一行 `<span class="ttl">标题</span>`。
- `.grid-2 / .grid-3 > .kp`（`.k` 标签、`.v` 大字、`p`）；`.vs` 方案对照卡（`.good` / `.bad`）。
- `ol.steps`；`ul.checklist`；`.tbl-wrap > table.tbl`；`.pill.fast/.slow/.hot`；`.src-ref`。
- 互动演示：`.chart-card` > `.chart-head`（`.chart-title` + `label.ctrl` / `.btn`）→ `.demo#id` → `.readout` → `.chart-foot`。**结论数字写进 `.readout` 或 `.chart-foot`**，AI 助教才能读到。
- 时间线：`CL.lanes("#el", [{name, segs:[{t0,t1,cls:"c1".."c6",text}], ticks:[t]}], {t1, unit})`。
- 消息流：`ul.msgs > li.(drop|fast|slow|act)`，内含 `.src`、正文、`.verdict`。
- 内联 SVG：放在 `.diagram` 或 `.demo` 里，用 `.box .box.hl .box.dim .edge .edge.hl .edge.dash`、`text.sm`，自动适配主题。注意：共享样式会覆盖 SVG text 的 `fill="…"` 属性，特殊颜色用内联 `style="fill:…"`。
- `.quiz[data-answer=正确选项下标从0起]` > `.q` + `.opts > button…` + `.explain`。
- 术语：`<a class="term" href="glossary.html#id">词</a>`，ID 必须存在。课程互链：`<a href="L03-xxx.html#s3">`。

## 4. course-lib.js 速查

```js
CL.$("#id")  CL.$$(".x")  CL.fmt(x, 1)  CL.esc(s)  CL.pctl(arr, 95)
const r = CL.rng(42); r()      // 可复现随机数。小种子前几十个数会高低交替，需要时先丢弃约 50 个
CL.lanes(el, lanes, opts)      // 时间线泳道
CL.C.blue/orange/teal/purple/red/gray/gold/pink
CL.onTheme(fn)                 // 主题切换回调（JS 里用了颜色时重画）
CL.cssVar("--ink")
```

## 5. 术语表

- 先查 `assets/glossary-data.js`，有就用那个 ID。
- 没有：写进自己的 `assets/glossary-add-<课号>.js`（并在页面 head 引入）：
  `Object.assign(window.CL_GLOSSARY, { "id-kebab": { term, en, cat, short, body, see: [] } });`
- `cat` 只用 `CL_GLOSSARY_CATS` 里的分类。不要改 `glossary-data.js` 本身。

## 6. 写作规范（ASD-STE100 风格的简明中文）

完整规则、中文落地和改写示例：skill 的 `references/asd-ste100-zh.md`。交付前运行 `python3 ~/.claude/skills/interactive-courseware/scripts/ste_lint.py 你的文件.html`，逐条判断并改写。下面是要点：


1. 一句话只说一件事，≤ 25 字为佳。2. 主动语态，主语明确。3. 先结论后理由，每节第一段说清这节讲什么。
4. 术语第一次出现就解释或链接术语表。5. 同一个东西始终用同一个词，沿用原文用词。6. 指令用祈使句。
7. 数字具体，只用原文给出的数字；演示数字标明“模拟”。8. 语气专业平实，不夸张，不堆感叹号。
9. **忠于原文**：观点、例子、数字、限定语（“初步”“原型”“尚未默认开启”）都要讲到；补充放 `.callout.note` 标“补充”。

## 7. 互动演示（课程的核心价值）

- 每课至少 2 个演示，必须**揭示原文的一个机制或权衡**，不是装饰。
- 演示是简化模型：`.chart-foot` 写清假设、与原文数据的关系；不要把模拟结果说成原文结论。
- 数字由页面 JS 现算；正文引用演示结果时写“在这个模拟里”。用 `CL.rng(seed)` 保证可复现。
- **演示的简化假设要在终点状态下成立。** 播完、全部勾选、切到最后一个场景时，读数仍要和课文、来源一致。常见错误：工作已全部完成（`allDone`）之后的调用，演示仍按“成功”或“可补救”计。写完用 learner driver 的 `settle` 把每个演示推到终点，逐条看读数。
- 演示控件的标签沿用速记表和术语表里的词，同一个东西始终同一个词。

## 8. 自检（交付前必须做）

```bash
uv run --no-project --with playwright python tools/check_page.py 你的文件.html --shots <scratchpad>
uv run --no-project --with playwright python tools/check_page.py 你的文件.html --theme dark --shots <scratchpad>
uv run --no-project --with playwright python tools/check_page.py 你的文件.html --theme ink --width 1500 --shots <scratchpad>
```
- 只允许“链接到还没写好的其他课程”这类 broken link。
- 打开截图看：演示有内容、文字没溢出/重叠、三个主题都可读。元素截图里压在上面的顶栏是 sticky 造成的假象，不是 bug。

## 9. 来源清单、勘误与漂移

- **登记来源。** 课文引用的每个来源（原文、某个源码文件、另一篇文章、论文、笔记）都登记在 `tools/sources.json`。`scope` 取 `all`（每课都带）、`cited`（课文提到 `path` 或任一 `aliases` 时才带）或课程文件名列表（列出的课一定带，其余课提到时也带）。`aliases` 写课文里实际用的写法，例如 `state.ts`、书名、小节前缀；有歧义的写法（如两个 `index.ts`）不要做 alias。
- **检查。** `uv run --no-project python tools/serve.py --check` 列出每课带了哪些资料、超出预算省略了哪些、哪些文件缺失（报错），以及课文里像文件名或《书名》、但没有登记的引用（警告）。
- **快照。** 课文和来源核对一致后运行 `uv run --no-project python tools/serve.py --snapshot`。在 git 里且没有未提交改动的来源记提交号，其他来源记 sha256，并把内容副本存进 `tools/.snapshots/`。之后来源一变，引用它的课程顶部会出现提示，`/api/drift` 列出变化，助教也会拿到提交列表和 diff 节选。改完课文，再拍一次快照。
- **勘误。** 助教发现课文与来源矛盾时，在回答末尾输出 ```` ```errata ```` 块；服务端记进 `errata.md`（`GET /api/errata` 可列出），页面显示“疑似勘误”卡片。助教也会误报：先对照来源核实，再改课文，最后删掉条目。

## 10. AI 讲师的讲稿

每课可以有一份讲稿 `lecturer/scripts/<课号>.json`，讲师照着它高亮页面元素、操作演示、讲解。写法见 `lecturer/AUTHORING.md`。
讲稿用选择器指向页面元素，并引用演示的读数。所以改了课程页（小节 id、演示控件的 id、演示的计算、自测题顺序）之后，重跑讲稿自检：

```bash
cd lecturer && uv run lecturer.py check <课号> --readouts
```

有错误就改讲稿；读数变了就改讲稿里的数字，再 `uv run lecturer.py audio <课号>` 重新合成改过的句子。

## 11. 本课程的约定（Agora 专用）

- 课号 `AG01`–`AG12`，文件名见 `assets/course-config.js`。步骤：1 功能篇（AG01–05）、2 四大基石（AG06–09）、3 智能体工程（AG10–12）。
- 原文没有配图。架构、消息结构、流程用内联 SVG（`.diagram` 或 `.demo` 里）画，figcaption 写“示意图（课程重绘）”，不写“原文图”。
- 引用位置写法：`<cite>白皮书 §2.3</cite>`、`<cite>专文 §2.1</cite>`、`<cite>ADR-0001 §3</cite>`、`<cite>README §六种节目格式</cite>`、`<cite>run.ts</cite>`。
- **Harness 工程**是课程的归纳，原文没有这个词。用到时放 `.callout.note` 标“补充”。
- **滚动摘要**（20+ 轮早期轮次摘要）是原文列出的后续演进项，还没实现。不要写成现有功能。
- 演示里引用的常量要出自源码并在 `.chart-foot` 注明文件：单块 3,000 / 总计 24,000 字符（sources.ts）、BM25 k1=1.5 b=0.75 与中文双字切词（source-index.ts）、反驳上限 2（stage-control.ts）、收敛阈值 0.7 与 maxRounds 必停（critic.ts）、子进程 5 分钟超时（run.ts）、语音质检 ≤50 词 / 3 次 / WER ≤15% / 相似度 ≥0.70 / −20 LUFS / −1.5 dBTP（白皮书 §4）、FORMAT_META 轮数（formats.ts）。
- 坑：**6 人上限只约束 debate**（`parseCast` 读 `AGORA_MAX_CAST`）；boardroom、pitch、salon 用 `parseParticipants`，只要求至少 2 人。主持人冲突在 `bun -e` 导入 speakers.ts 时检查，pi 还没启动。
- 语音变量叫 `voice`，导出的环境变量叫 `AGORA_VOICE`（旧名 `DEBATE_VOICE` 已删除，不再读取）。
- 示例命令默认带 `voice=off`。运行节目会真实调用模型，课文第一次给可运行命令的地方要有计费提示。
- 本课程挂在 Agora 的 justfile 上：`just lessons`（打开课程）、`just lessons --lecture AG01`（讲师）、`just lecture-check`、`just lecture-audio`。模板里的 `course` 命令和 Agora 的多集课程命令重名，所以改名。
