#!/usr/bin/env node
// xyOps event plugin for Automatio. Reads the job from STDIN and reports in the xyOps wire protocol on STDOUT.
"use strict";
const { writeFile } = require("node:fs/promises");
const { basename } = require("node:path");

const API = process.env.AUTOMATIO_BASE_URL || "https://automatio.ai/api/v1";
const KEYS = "https://automatio.ai/integrations?tab=api-keys";
const LOOK_EVERY = Number(process.env.AUTOMATIO_LOOK_MS || 5000);
const RETRY_AFTER = Number(process.env.AUTOMATIO_RETRY_MS || 2000);

const say = (message) => process.stdout.write(JSON.stringify({ xy: 1, ...message }) + "\n");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

class Refusal extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

const REASONS = {
	401: `The API key is wrong or was deleted. Create one at ${KEYS}`,
	402: "No credits are left, or the key has reached its limit. See https://automatio.ai/pricing",
	403: `This key may not do that. Tick "Agent runs" for tasks and "Data tools" for the other tools at ${KEYS}`,
	404: "No task with this ID belongs to the key.",
	429: "Too many calls in a short time, or the key has reached its limit for today.",
};

// `again` is only for calls that are safe to repeat: a task start carries an idempotency key, a search does not.
async function call(method, path, body, again) {
	for (let attempt = 1; ; attempt++) {
		let response;
		try {
			response = await fetch(API + path, {
				method,
				headers: { authorization: `Bearer ${process.env.AUTOMATIO_API_KEY.trim()}`, "content-type": "application/json" },
				body: body && JSON.stringify(body),
				signal: AbortSignal.timeout(180_000),
			});
		} catch (error) {
			if (again && attempt < 4) {
				await sleep(RETRY_AFTER * attempt);
				continue;
			}
			throw new Refusal("network", `Could not reach Automatio: ${error.cause?.message ?? error.message}`);
		}
		const answer = await response.json().catch(() => ({}));
		if (response.ok) return answer;
		if (attempt < 4 && (response.status === 429 || (again && response.status >= 500))) {
			await sleep(RETRY_AFTER * attempt);
			continue;
		}
		const said = typeof answer.error === "string" && answer.error ? answer.error : REASONS[response.status];
		throw new Refusal(response.status, said || `The call failed on Automatio's side (${response.status}). Try again later.`);
	}
}

async function tool(name, body) {
	const answer = await call("POST", `/tools/${name}`, body, false);
	if (answer.success === false || !answer.data) throw new Refusal("tool", typeof answer.error === "string" ? answer.error : "The answer held no data.");
	return answer.data;
}

function need(params, id, title) {
	const value = String(params[id] ?? "").trim();
	if (!value) throw new Refusal("params", `${title} is empty.`);
	return value;
}

let runningTask;

async function runTask(params, job) {
	const goal = need(params, "goal", "Task");
	const minutes = Math.max(1, Number(params.wait_minutes) || 15);
	const continues = String(params.continue_task ?? "").trim();
	let task = await call("POST", "/agent", { goal, idempotencyKey: `xyops-${job.id || Date.now()}`, ...(continues && { conversationId: continues }) }, true);
	runningTask = task.jobId;
	const link = `https://automatio.ai/chat/${task.jobId}`;
	console.log(`Task ${task.jobId} started: ${link}`);
	const from = Date.now();
	say({ status: "The agent is working..." });
	while (task.status === "running" && Date.now() - from < minutes * 60_000) {
		await sleep(LOOK_EVERY);
		task = await call("GET", `/agent/${encodeURIComponent(runningTask)}`, undefined, true);
	}
	if (task.status === "running") throw new Refusal("timeout", `The task still runs after ${minutes} minutes. It goes on at ${link}`);
	runningTask = undefined;
	const answer = String(task.result ?? "").trim();
	say({ data: { answer, taskId: task.jobId, status: task.status, creditsSpent: task.creditsSpent ?? 0, link } });
	if (answer) say({ sections: [{ id: "answer", type: "markdown", title: "Answer", content: answer }] });
	if (task.status === "awaiting_input") throw new Refusal("question", `The agent has a question. Answer it at ${link}`);
	if (task.status !== "completed") throw new Refusal(task.status, `The task ended as ${task.status}. See ${link}`);
	if (task.resultWithheld) throw new Refusal("withheld", `The answer is shown in Automatio only, because the task may have used your Google data: ${link}`);
	return task.stoppedEarly ? `Ended early (${task.stoppedEarly}), so the answer may not be complete.` : "The task is done.";
}

async function searchWeb(params) {
	const country = String(params.country ?? "").trim().toLowerCase();
	const data = await tool("web_search", { query: need(params, "query", "Search"), ...(country && { country }) });
	const results = (data.results ?? []).map(({ title = "", url = "", description = "" }) => ({ title, url, description }));
	say({ data: { results } });
	say({ sections: [{ id: "results", type: "table", title: "Results", header: ["Title", "Address", "Description"], rows: results.map((r) => [r.title, r.url, r.description]) }] });
	return `${results.length} results.`;
}

async function readPage(params) {
	const { title = "", url = "", content = "" } = await tool("web_read_url", { url: need(params, "url", "Page address") });
	say({ data: { title, url, content } });
	return `Read ${content.length} characters.`;
}

async function takeScreenshot(params) {
	const { screenshotUrl } = await tool("web_screenshot", { url: need(params, "url", "Page address"), fullPage: params.full_page === true });
	// The picture lies on another host, so the key is not sent along.
	const picture = await fetch(screenshotUrl, { signal: AbortSignal.timeout(60_000) });
	if (!picture.ok) throw new Refusal(picture.status, "The picture could not be downloaded.");
	const file = basename(String(params.filename ?? "").trim() || "screenshot.png");
	await writeFile(file, Buffer.from(await picture.arrayBuffer()));
	say({ files: [file], data: { screenshot: file } });
	return `Saved ${file}.`;
}

const TOOLS = { run_task: runTask, search_web: searchWeb, read_page: readPage, take_screenshot: takeScreenshot };

// An aborted job stops its task too, so that it spends nothing more.
process.on("SIGTERM", async () => {
	const stop = runningTask && call("POST", `/agent/${encodeURIComponent(runningTask)}/cancel`, {}, false).catch(() => {});
	await Promise.race([stop, sleep(4000)]);
	process.exit(143);
});

async function main() {
	let input = "";
	for await (const chunk of process.stdin) input += chunk;
	const job = JSON.parse(input || "{}");
	const params = job.params ?? {};
	if (!process.env.AUTOMATIO_API_KEY?.trim()) throw new Refusal("key", `The secret AUTOMATIO_API_KEY is not set for this plugin. Create a key at ${KEYS} and add it in the Secret Vault.`);
	const work = Object.hasOwn(TOOLS, params.tool ?? "") ? TOOLS[params.tool] : undefined;
	if (!work) throw new Refusal("params", `There is no tool "${params.tool ?? ""}".`);
	return await work(params, job);
}

main().then(
	(description) => say({ code: 0, description }),
	(error) => say({ code: error.code || "error", description: error.message }),
);
