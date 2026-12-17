import { describe, expect, test } from "bun:test";
import { buildHostNudge, MAX_HOST_NUDGES, shouldNudgeHost, planSettle } from "../extensions/agora/nudge.ts";

const ongoing = { sessionActive: true, finished: false, concluded: false, aborted: false, spokeThisRun: false, nudgesSoFar: 0 };

describe("shouldNudgeHost", () => {
	test("nudges when the host ended a run without calling speak mid-session", () => {
		expect(shouldNudgeHost(ongoing)).toBe(true);
	});

	test("does not nudge when the host called speak this run", () => {
		expect(shouldNudgeHost({ ...ongoing, spokeThisRun: true })).toBe(false);
	});

	test("does not nudge once the session is finished or concluded", () => {
		expect(shouldNudgeHost({ ...ongoing, finished: true })).toBe(false);
		expect(shouldNudgeHost({ ...ongoing, concluded: true })).toBe(false);
	});

	test("does not nudge after the user aborts or with no session", () => {
		expect(shouldNudgeHost({ ...ongoing, aborted: true })).toBe(false);
		expect(shouldNudgeHost({ ...ongoing, sessionActive: false })).toBe(false);
	});

	test("stops nudging after the cap so a model that never calls tools cannot loop", () => {
		expect(shouldNudgeHost({ ...ongoing, nudgesSoFar: MAX_HOST_NUDGES - 1 })).toBe(true);
		expect(shouldNudgeHost({ ...ongoing, nudgesSoFar: MAX_HOST_NUDGES })).toBe(false);
	});
});

describe("buildHostNudge", () => {
	test("tells the host to call speak and not repeat itself", () => {
		const text = buildHostNudge();
		expect(text).toContain("speak");
		expect(text).toContain("Do not repeat");
	});
});

test("a settle that nudges the host keeps the episode open and the process alive", () => {
	expect(planSettle({ nudged: true, headless: true })).toEqual({ finishEpisode: false, shutdown: false });
	expect(planSettle({ nudged: true, headless: false })).toEqual({ finishEpisode: false, shutdown: false });
});

test("a headless run shuts pi down only after the episode is saved", () => {
	expect(planSettle({ nudged: false, headless: true })).toEqual({ finishEpisode: true, shutdown: true });
});

test("an interactive session saves the episode but stays open", () => {
	expect(planSettle({ nudged: false, headless: false })).toEqual({ finishEpisode: true, shutdown: false });
});
