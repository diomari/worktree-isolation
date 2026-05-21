/**
 * Pi adapter for `wti`.
 *
 * Install with `install.sh --harness pi` to drop this file into
 * `.pi/extensions/` and let pi auto-discover it from the repo root.
 *
 * It exposes:
 * - /wti-create <branch>
 * - /wti-remove [--path <worktree-path>] <branch>
 * - wti_create tool
 * - wti_remove tool
 */

import { spawnSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";

type WtiRun = {
	status: number;
	stdout: string;
	stderr: string;
	error?: string;
};

type WtiJson = Record<string, unknown>;

function runWti(args: string[]): WtiRun {
	const result = spawnSync("wti", args, {
		cwd: process.cwd(),
		env: process.env,
		encoding: "utf8",
	});

	return {
		status: result.status ?? 1,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
		error: result.error ? String(result.error.message ?? result.error) : undefined,
	};
}

function parseJson(text: string): WtiJson | null {
	try {
		return JSON.parse(text) as WtiJson;
	} catch {
		return null;
	}
}

function splitArgs(input: string): string[] {
	const out: string[] = [];
	const re = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
	for (const match of input.match(re) ?? []) {
		if ((match.startsWith('"') && match.endsWith('"')) || (match.startsWith("'") && match.endsWith("'"))) {
			out.push(match.slice(1, -1));
		} else {
			out.push(match);
		}
	}
	return out;
}

function parseRemoveArgs(input: string): { branch?: string; path?: string; force: boolean } {
	const parts = splitArgs(input);
	const positional: string[] = [];
	let path: string | undefined;
	let force = false;

	for (let i = 0; i < parts.length; i += 1) {
		const part = parts[i];
		if (part === "--path" && parts[i + 1]) {
			path = parts[++i];
			continue;
		}
		if (part.startsWith("--path=")) {
			path = part.slice("--path=".length);
			continue;
		}
		if (part === "--force" || part === "-f") {
			force = true;
			continue;
		}
		positional.push(part);
	}

	return {
		branch: positional.join(" ").trim() || undefined,
		path,
		force,
	};
}

function createSummary(payload: WtiJson): string {
	const path = String(payload.path ?? "");
	const dbName = String(payload.db_name ?? "");
	const redisDb = String(payload.redis_db ?? "");
	const bootstrapStatus = String(payload.bootstrap_status ?? "");
	return [
		`created worktree: ${path}`,
		dbName ? `db: ${dbName}` : null,
		redisDb ? `redis db: ${redisDb}` : null,
		bootstrapStatus ? `bootstrap: ${bootstrapStatus}` : null,
	].filter(Boolean).join("\n");
}

function removeSummary(payload: WtiJson, target: string): string {
	const released = (payload.released as Record<string, unknown> | undefined) ?? {};
	const found = Boolean(released.found);
	const isLast = Boolean(released.is_last);
	const slug = String(released.slug ?? "");
	const dbName = String(released.db_name ?? "");
	const redisDb = String(released.redis_db ?? "");

	return found
		? [
			`removed worktree: ${target}`,
			slug ? `slug: ${slug}` : null,
			dbName ? `db: ${dbName}` : null,
			redisDb ? `redis db: ${redisDb}` : null,
			isLast ? "slot released" : "slot shared with another worktree",
		].filter(Boolean).join("\n")
		: `no registry entry found for: ${target}`;
}

function toolResult(text: string, details: Record<string, unknown>) {
	return {
		content: [{ type: "text" as const, text }],
		details,
	};
}

function runCreate(branch: string) {
	const target = branch.trim();
	if (!target) {
		return toolResult("wti create: branch name is required", { ok: false });
	}

	const result = runWti(["create", target, "--json"]);
	const payload = parseJson(result.stdout);
	if (result.error || result.status !== 0 || !payload) {
		return toolResult(
			`wti create failed${result.status ? ` (exit ${result.status})` : ""}: ${result.stderr || result.stdout || result.error || "unknown error"}`,
			{ ok: false, branch: target, exitCode: result.status, stderr: result.stderr, stdout: result.stdout, error: result.error },
		);
	}

	return toolResult(createSummary(payload), { ok: true, ...payload });
}

function runRemove(input: { branch?: string; path?: string; force?: boolean }) {
	const target = input.path?.trim() || input.branch?.trim() || "";
	if (!target) {
		return toolResult("wti remove: branch name or --path is required", { ok: false });
	}

	const args = ["remove", "--json"];
	if (input.path?.trim()) {
		args.push("--path", input.path.trim());
	} else {
		args.push(target);
	}
	if (input.force) {
		args.push("--force");
	}

	const result = runWti(args);
	const payload = parseJson(result.stdout) ?? {};
	if (result.error || ![0, 3].includes(result.status)) {
		return toolResult(
			`wti remove failed${result.status ? ` (exit ${result.status})` : ""}: ${result.stderr || result.stdout || result.error || "unknown error"}`,
			{ ok: false, target, exitCode: result.status, stderr: result.stderr, stdout: result.stdout, error: result.error },
		);
	}

	return toolResult(removeSummary(payload, target), {
		ok: true,
		...payload,
		exitCode: result.status,
	});
}

export default function wtiPiAdapter(pi: ExtensionAPI) {
	pi.registerTool({
		name: "wti_create",
		label: "wti create",
		description: "Create an isolated worktree with its own Postgres and Redis resources",
		promptSnippet: "Create an isolated git worktree with dedicated Postgres and Redis resources.",
		promptGuidelines: [
			"Use wti_create when the user asks to start a fresh branch workspace or isolated worktree.",
		],
		parameters: Type.Object({
			branch: Type.String({ description: "Branch name to create (for example: feat/checkout-flow)" }),
		}),
		execute: async (_toolCallId, params) => runCreate(params.branch),
	});

	pi.registerTool({
		name: "wti_remove",
		label: "wti remove",
		description: "Remove an isolated worktree and release its resources",
		promptSnippet: "Remove an isolated git worktree and release its Postgres and Redis slot.",
		promptGuidelines: [
			"Use wti_remove when the user asks to tear down a worktree, clean up a branch workspace, or reclaim its database and Redis slot.",
		],
		parameters: Type.Object({
			branch: Type.Optional(Type.String({ description: "Branch name to remove" })),
			path: Type.Optional(Type.String({ description: "Absolute worktree path to remove" })),
			force: Type.Optional(Type.Boolean({ description: "Pass --force to git worktree remove", default: false })),
		}),
		execute: async (_toolCallId, params) => runRemove(params),
	});

	pi.registerCommand("wti-create", {
		description: "Create an isolated worktree via wti",
		handler: async (args, ctx) => {
			const branch = args.trim();
			if (!branch) {
				ctx.ui.notify("Usage: /wti-create <branch>", "error");
				return;
			}

			const result = runCreate(branch);
			const text = result.content[0]?.text ?? "";
			ctx.ui.notify(text, result.details?.ok === false ? "error" : "info");
		},
	});

	pi.registerCommand("wti-remove", {
		description: "Remove an isolated worktree via wti",
		handler: async (args, ctx) => {
			const parsed = parseRemoveArgs(args);
			if (!parsed.branch && !parsed.path) {
				ctx.ui.notify("Usage: /wti-remove [--path <worktree-path>] <branch>", "error");
				return;
			}

			const result = runRemove(parsed);
			const text = result.content[0]?.text ?? "";
			ctx.ui.notify(text, result.details?.ok === false ? "error" : "info");
		},
	});
}
