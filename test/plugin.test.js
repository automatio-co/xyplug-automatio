"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { spawn } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const plugin = join(__dirname, "../index.js");

// Runs the plugin as xyOps does: job on STDIN, messages on STDOUT, a stand-in for the service.
async function run(t, params, answers, { key = "made-up-key", stopAfter } = {}) {
	const calls = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		calls.push({ call: `${request.method} ${request.url}`, body: body && JSON.parse(body), key: request.headers.authorization });
		const [status, answer] = answers[Math.min(calls.length - 1, answers.length - 1)];
		response.writeHead(status).end(typeof answer === "string" ? answer : JSON.stringify(answer).replaceAll("HOST", `http://127.0.0.1:${server.address().port}`));
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	t.after(() => server.close());
	const cwd = mkdtempSync(join(tmpdir(), "xyplug-"));
	const child = spawn(process.execPath, [plugin], { cwd, env: { PATH: process.env.PATH, AUTOMATIO_API_KEY: key, AUTOMATIO_BASE_URL: `http://127.0.0.1:${server.address().port}`, AUTOMATIO_LOOK_MS: "5", AUTOMATIO_RETRY_MS: "1" } });
	child.stdin.end(JSON.stringify({ xy: 1, id: "j1", params }));
	let out = "";
	child.stdout.on("data", (chunk) => {
		out += chunk;
		if (stopAfter && out.includes(stopAfter)) child.kill("SIGTERM");
	});
	const exit = await new Promise((done) => child.on("close", done));
	const messages = out.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
	return { calls, cwd, exit, out, end: messages.at(-1), data: Object.assign({}, ...messages.map((m) => m.data)), sections: messages.flatMap((m) => m.sections ?? []), files: messages.flatMap((m) => m.files ?? []) };
}

test("a task is started, waited for and handed over", async (t) => {
	const job = await run(t, { tool: "run_task", goal: "Find it", continue_task: "t0" }, [[202, { jobId: "t1", status: "running" }], [200, { jobId: "t1", status: "running" }], [200, { jobId: "t1", status: "completed", result: "42", creditsSpent: 12 }]]);
	assert.equal(job.end.code, 0);
	assert.deepEqual(job.data, { answer: "42", taskId: "t1", status: "completed", creditsSpent: 12, link: "https://automatio.ai/chat/t1" });
	assert.equal(job.sections[0].content, "42");
	assert.deepEqual(job.calls[0], { call: "POST /agent", body: { goal: "Find it", idempotencyKey: "xyops-j1", conversationId: "t0" }, key: "Bearer made-up-key" });
	assert.equal(job.calls[2].call, "GET /agent/t1");
});

test("a start is repeated with the same idempotency key", async (t) => {
	const job = await run(t, { tool: "run_task", goal: "Find it" }, [[503, ""], [202, { jobId: "t1", status: "completed", result: "ok" }]]);
	assert.equal(job.end.code, 0);
	assert.deepEqual(job.calls[0].body, job.calls[1].body);
});

test("a task that failed or asks something fails the job", async (t) => {
	assert.equal((await run(t, { tool: "run_task", goal: "x" }, [[200, { jobId: "t1", status: "failed", result: "It broke." }]])).end.code, "failed");
	assert.match((await run(t, { tool: "run_task", goal: "x" }, [[200, { jobId: "t1", status: "awaiting_input" }]])).end.description, /question.*chat\/t1/);
});

test("an aborted job stops its task", async (t) => {
	const job = await run(t, { tool: "run_task", goal: "x" }, [[202, { jobId: "t1", status: "running" }]], { stopAfter: "is working" });
	assert.equal(job.exit, 143);
	assert.equal(job.calls.at(-1).call, "POST /agent/t1/cancel");
});

test("a search gives a table and data for the next job", async (t) => {
	const job = await run(t, { tool: "search_web", query: "x", country: "DE" }, [[200, { success: true, data: { results: [{ title: "A", url: "https://a.example", description: "First", content: "long" }] } }]]);
	assert.deepEqual(job.data.results, [{ title: "A", url: "https://a.example", description: "First" }]);
	assert.deepEqual(job.sections[0].rows, [["A", "https://a.example", "First"]]);
	assert.deepEqual(job.calls[0].body, { query: "x", country: "de" });
});

test("a paid call is not repeated after a server error", async (t) => {
	const job = await run(t, { tool: "read_page", url: "https://a.example" }, [[500, ""]]);
	assert.equal(job.end.code, 500);
	assert.equal(job.calls.length, 1);
});

test("a picture is saved in the job's folder and the key stays with Automatio", async (t) => {
	const job = await run(t, { tool: "take_screenshot", url: "https://a.example", filename: "../../page.png" }, [[200, { success: true, data: { screenshotUrl: "HOST/p.png" } }], [200, "PNG"]]);
	assert.deepEqual(job.files, ["page.png"]);
	assert.equal(readFileSync(join(job.cwd, "page.png"), "utf8"), "PNG");
	assert.equal(job.calls[1].key, undefined);
});

test("a refusal says what fixes it", async (t) => {
	assert.match((await run(t, { tool: "read_page", url: "https://a.example" }, [[401, "<html>"]])).end.description, /API key is wrong/);
	assert.match((await run(t, { tool: "run_task", goal: "x" }, [[200, {}]], { key: "" })).end.description, /AUTOMATIO_API_KEY is not set/);
	assert.match((await run(t, { tool: "run_task", goal: " " }, [[200, {}]])).end.description, /Task is empty/);
	assert.match((await run(t, { tool: "constructor" }, [[200, {}]])).end.description, /no tool "constructor"/);
});

test("the listing matches the code", () => {
	const { data } = JSON.parse(readFileSync(join(__dirname, "../xyops.json"), "utf8")).items[0];
	const { version } = require("../package.json");
	assert.equal(data.command, `npx -y github:automatio-co/xyplug-automatio#v${version}`);
	const code = readFileSync(plugin, "utf8");
	for (const { id, fields } of data.params[0].data.tools) {
		assert.ok(code.includes(`${id}:`), id);
		for (const field of fields) assert.ok(code.includes(`params.${field.id}`) || code.includes(`(params, "${field.id}"`), field.id);
	}
});
