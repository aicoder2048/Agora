/* 课程配置：按课程修改。这是课程自己的文件，sync_course.py 不会动它。
 * 框架文件（course-lib.js、course-tutor.js、course.css）各门课相同，用 sync_course.py 升级。
 * 页面里它要排在 course-lib.js 之前（见 AUTHORING.md 第 2 节）。
 */
window.CL = window.CL || {};

CL.CONFIG = {
  prefix: "ag",          // localStorage 键前缀，每门课唯一（file:// 下所有课程共用一个源）
  title: "Agora 互动课程：从使用到智能体工程",
  seal: "议",              // 顶栏图章，一个字
  sourceLink: "../docs/technical-paper/agora-technical-paper.zh.md", // 顶栏“原文”链接，相对课程目录
  port: 8777,                // tools/serve.py 的端口，和 tools/sources.json 的 course.port 一致
  lessonsDir: "lessons", // 课程目录名，离线提示里的命令和地址用它
};

// 学习路线：3–5 步。课程顺序 = 推荐学习顺序（翻页也按这个顺序）
CL.STEPS = [
  { n: 1, name: "功能篇：上手使用", desc: "用 justfile 启动六种节目，配置语音，看懂目录和产出。" },
  { n: 2, name: "技术篇：智能体四大基石", desc: "从大模型、提示词、上下文和工具四个契约看三类 Pi Agent。" },
  { n: 3, name: "技术篇：智能体工程", desc: "提示词工程、上下文工程和 Harness 工程的理论与 Agora 实践。" },
];
// file 必须和课程文件名一致；src = 对应原文章节
CL.LESSONS = [
  { step: 1, file: "AG01-overview-justfile.html", id: "AG01", title: "全景与启动：从 just 到 pi", src: "README §快速开始 · 白皮书 §1.1" },
  { step: 1, file: "AG02-six-formats.html", id: "AG02", title: "六种节目格式", src: "README §六种节目格式" },
  { step: 1, file: "AG03-live-controls-course-studio.html", id: "AG03", title: "会话互动、剧本、多集课程与自主演播室", src: "README §观众互动 §剧本 §课程 · 白皮书 §3" },
  { step: 1, file: "AG04-voice.html", id: "AG04", title: "语音：Edge、Qwen3-TTS 与声纹克隆", src: "README §语音 · 白皮书 §4" },
  { step: 1, file: "AG05-directories-data.html", id: "AG05", title: "目录结构与数据流", src: "AGENTS.md §项目结构 · 白皮书 §4" },
  { step: 2, file: "AG06-agents-models.html", id: "AG06", title: "三类 Pi Agent 与大模型", src: "白皮书 §2、§2.1" },
  { step: 2, file: "AG07-prompts.html", id: "AG07", title: "提示词：系统提示词分层", src: "白皮书 §2.2" },
  { step: 2, file: "AG08-context.html", id: "AG08", title: "上下文：四个物理槽位与上下文物化", src: "白皮书 §2.3" },
  { step: 2, file: "AG09-tools.html", id: "AG09", title: "工具：5 / 2 / 0 权限矩阵", src: "白皮书 §1.2、§2.4" },
  { step: 3, file: "AG10-prompt-vs-context.html", id: "AG10", title: "提示词工程与上下文工程的边界", src: "专文 §1–§5" },
  { step: 3, file: "AG11-adr-0001.html", id: "AG11", title: "实战：ADR-0001 槽位迁移与 XML 边界", src: "ADR-0001 · 专文 §6" },
  { step: 3, file: "AG12-harness.html", id: "AG12", title: "Harness 工程与全课复盘", src: "白皮书 §1、§3、§5、§6" },
];

// 可选：AI 助教的快捷问题（第二项 = 是否附截图）。
// TUTOR_QUICK 追加在通用问题之后；TUTOR_QUICK_BASE 整组替换通用问题（通用问题偏技术文章，面向小学生等读者时替换）。
CL.TUTOR_QUICK = [["这一节对应 Agora 源码的哪个文件或函数？", false], ["给我一条能直接运行的 just 命令示例", false]];
// CL.TUTOR_QUICK_BASE = [["用更简单的话讲讲这一节", false], ["这张图怎么看？", true], ["考考我：就这一节出一道题", false]];
// 可选：图片 / 演示右上角“问 AI”的预填问题
// CL.TUTOR_ASK_FIG = "这张图该怎么看？它说明了本课的哪个设计点？";
// CL.TUTOR_ASK_DEMO = "这个演示该怎么看？现在的结果说明了什么？";
// 可选：助教空面板的提示（纯文字列表）和末尾的免责一句
// CL.TUTOR_TIPS = ["没看懂的概念或句子（先在正文里选中它）", "让我出题考你"];
// CL.TUTOR_NOTE = "以原文为准。";

// 多课共用的课程自己的函数也写在这里，挂到 CL 上（course-lib.js 会保留它们）。
// 改动会改变演示读数：写进正文和讲稿的数字要重核。
