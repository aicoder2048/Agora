import { existsSync } from "node:fs";
import { join } from "node:path";

const MARKS = { info: "·", warning: "⚠", error: "✖" } as const;

/** 无头 RPC 运行没有界面：把会话里的 notify 转成一行终端输出，其他事件返回 undefined。 */
export function formatRpcNotice(event: Record<string, unknown>): string | undefined {
	if (event.type !== "extension_ui_request" || event.method !== "notify") return undefined;
	const kind = event.notifyType === "warning" || event.notifyType === "error" ? event.notifyType : "info";
	return `  ${MARKS[kind]} ${String(event.message ?? "")}`;
}

/** 开了语音却没有 episode.mp3：说明有语音没合成出来，往上看 ⚠ 行找原因。 */
export function missingAudioWarning(voice: string, episodeDir: string): string | undefined {
	if (voice === "off" || existsSync(join(episodeDir, "episode.mp3"))) return undefined;
	return `⚠ 开了语音（voice=${voice}），但这一期没有生成 episode.mp3：${episodeDir}。往上看 ⚠ 开头的行找原因。`;
}
