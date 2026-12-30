"use strict";
// Imports xyops.json into a real xyOps and runs jobs in it, with a stand-in for the service.
// usage: node test/in-xyops.js [command]   (command: runs this instead of the one in xyops.json)
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const XYOPS = "http://localhost:5522/api";
const command = process.argv[2];
let session = {};

async function api(path, body, wait = 90_000) {
	const response = await fetch(`${XYOPS}/${path}`, { method: "POST", headers: { "content-type": "application/json", ...session }, body: JSON.stringify(body), signal: AbortSignal.timeout(wait) });
	const answer = await response.json();
	if (answer.code) throw new Error(`${path}: ${answer.code} ${answer.description}`);
	const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
	if (cookies) session = { ...session, cookie: cookies };
	return answer;
}

const page = { success: true, data: { title: "T", url: "https://a.example", content: "Text of the page" } };
const service = createServer((request, response) => {
	if (request.headers.authorization !== "Bearer made-up-key") return response.writeHead(401).end("{}");
	if (request.url === "/agent") return response.writeHead(202).end('{"jobId":"t1","status":"running"}');
	if (request.url === "/agent/t1") return response.end('{"jobId":"t1","status":"completed","result":"**42**","creditsSpent":3}');
	response.end(JSON.stringify(page));
});

async function main() {
	await new Promise((done) => service.listen(8099, "0.0.0.0", done));
	for (let i = 0; ; i++) {
		const login = await api("user/login", { username: "admin", password: "admin" }, 5000).catch((error) => error);
		if (login.username) {
			if (login.csrf_token) session["x-csrf-token"] = login.csrf_token;
			console.log(`signed in, session: ${Object.keys(session)}`);
			break;
		}
		console.log(login.message);
		if (i > 30) throw login;
		await new Promise((done) => setTimeout(done, 2000));
	}
	const { data } = JSON.parse(readFileSync(join(__dirname, "../xyops.json"), "utf8")).items[0];
	const { plugin } = await api("app/create_plugin/v1", { ...data, ...(command && { command }) });
	console.log(`plugin ${plugin.id} imported, runs: ${plugin.command}`);
	await api("app/create_secret/v1", {
		title: "Automatio", enabled: true, plugins: [plugin.id],
		fields: [{ name: "AUTOMATIO_API_KEY", value: "made-up-key" }, { name: "AUTOMATIO_BASE_URL", value: "http://172.17.0.1:8099" }],
	});
	const run = async (params) => {
		const { event } = await api("app/create_event/v1", { title: params.tool, enabled: true, category: "general", targets: ["main"], algo: "random", plugin: plugin.id, params, triggers: [{ type: "manual", enabled: true }] });
		for (let i = 0; ; i++) {
			// The server inside the container needs a moment after the start before it takes jobs.
			const answer = await api("app/run_event/v1/wait", { id: event.id }).catch((error) => error);
			if (answer.job) return answer.job;
			console.log(`run ${params.tool}: ${answer.message ?? JSON.stringify(answer)}`);
			if (i > 10) throw answer;
			await new Promise((done) => setTimeout(done, 2000));
		}
	};
	const task = await run({ tool: "run_task", goal: "Find it", wait_minutes: 1 });
	console.log(`run_task: code ${task.code}, ${task.description}`);
	assert.equal(task.code, 0);
	assert.equal(task.data.answer, "**42**");
	const read = await run({ tool: "read_page", url: "https://a.example" });
	console.log(`read_page: code ${read.code}, ${read.description}`);
	assert.equal(read.data.content, "Text of the page");
	const empty = await run({ tool: "search_web", query: " " });
	console.log(`search_web without a search: code ${empty.code}, ${empty.description}`);
	assert.equal(empty.code, "params");
}

main().then(() => process.exit(0), (error) => {
	console.error(error);
	process.exit(1);
});
