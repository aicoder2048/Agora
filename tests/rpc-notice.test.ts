import { expect, test } from "bun:test";
import { formatRpcNotice, missingAudioWarning } from "../extensions/agora/rpc-notice.ts";

test("headless runs surface warning and error notifications from the session", () => {
	expect(
		formatRpcNotice({ type: "extension_ui_request", method: "notify", message: "语音已关闭：三次合成都未通过语音质量检查", notifyType: "warning" }),
	).toBe("  ⚠ 语音已关闭：三次合成都未通过语音质量检查");
	expect(formatRpcNotice({ type: "extension_ui_request", method: "notify", message: "导出失败", notifyType: "error" })).toBe(
		"  ✖ 导出失败",
	);
});

test("headless runs show info notifications plainly and ignore other events", () => {
	expect(formatRpcNotice({ type: "extension_ui_request", method: "notify", message: "已保存录音和文字稿 · x" })).toBe(
		"  · 已保存录音和文字稿 · x",
	);
	expect(formatRpcNotice({ type: "agent_end" })).toBeUndefined();
	expect(formatRpcNotice({ type: "extension_ui_request", method: "select", message: "x" })).toBeUndefined();
});

test("a voiced episode without episode.mp3 gets a loud warning", async () => {
	const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "agora-audio-"));
	try {
		expect(missingAudioWarning("qwen", dir)).toContain("没有生成 episode.mp3");
		expect(missingAudioWarning("off", dir)).toBeUndefined();
		await writeFile(join(dir, "episode.mp3"), "x");
		expect(missingAudioWarning("qwen", dir)).toBeUndefined();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
