# Automatio plugin for xyOps

Hand a task to an [Automatio](https://automatio.ai) agent from an event or a workflow. You write the task in plain words. The agent opens pages in a real browser, does research, writes and runs code, and brings back the finished result. The job shows the answer and passes it to the next job.

| Tool | What it does | Data for the next job |
| --- | --- | --- |
| **Run a Task** | Hands a task to the agent and waits for the answer | `answer`, `taskId`, `status`, `creditsSpent`, `link` |
| **Search the Web** | Searches the web | `results`, each with `title`, `url` and `description` |
| **Read a Web Page** | Reads the main text of a public page | `title`, `url`, `content` |
| **Take a Screenshot** | Attaches a picture of a public page | the file, and its name in `screenshot` |

## Requirements

- `npx` (Node.js 20 or newer) and `git` on the server that runs the job. The official xyOps container has both.
- An Automatio account and an API key. A new account starts with 1,000 free credits, no card needed. Each call uses credits. Prices: [automatio.ai/pricing](https://automatio.ai/pricing).

## Environment variables

| Name | |
| --- | --- |
| `AUTOMATIO_API_KEY` | Required. Create it at [automatio.ai/integrations](https://automatio.ai/integrations?tab=api-keys). Tick **Agent runs** for tasks and then **Data tools** for the other tools. |

Add the key in xyOps under **Secrets**: create a secret with the variable `AUTOMATIO_API_KEY` and assign it to this plugin.

## Examples

A daily report: an event with the tool **Run a Task**, a schedule trigger, and the task

> Open https://nodejs.org and tell me the newest LTS version of Node.js and the date of its release.

A workflow: the first job reads a list, the second one hands each row to the agent. The task can hold values of the job before it:

> Find the address of the head office of {{ data.company }} and answer with the address only.

## Good to know

- A job waits 15 minutes for the answer; you can set 1 to 240. After that the job fails, the task goes on, and the message holds its link. Use **Continue Task** with a `taskId` to go on with an earlier task.
- When you abort the job, the plugin stops the task too.
- When the agent has a question, the job fails with a link where you can answer it.
- A task start is repeated after a network error without starting a second task. The other tools are not repeated after a server error, because the first call may have been paid.
- The answers are written by an AI and can be wrong or incomplete.

## Data

The plugin sends what you enter (the task, the search, the address of the page) to automatio.ai. It collects no usage data of its own. How Automatio handles data: [automatio.ai/privacy](https://automatio.ai/privacy).

## Work on it

`npm test` runs the plugin as xyOps does, with a stand-in for the service. `test/in-xyops.js` imports `xyops.json` into a real xyOps and runs jobs there.

Help: support@automatio.ai or an [issue](https://github.com/automatio-co/xyplug-automatio/issues). MIT License.
