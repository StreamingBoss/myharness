# myharness

MyHarness is a learning tool for seeing what a harness adds to an LLM: memory,
instructions, tools, skills, approvals and context management. Inspect the actual
requests and tool results while experimenting with those behaviors.

## Learning guides and demos

- [Interactive learning guide — English](docs/myharness-learning-guide.html)
- [Guide interactif — Français](docs/myharness-learning-guide.fr.html)
- [Markdown learning guide](docs/myharness-learning-guide.md)

The HTML guides offer twelve steps, a glossary, progress tracking and interactive
illustrations of memory, approvals and context. Open the HTML files in a browser
after cloning the repository; a GitHub file link shows the source. The guides
work offline and make no model calls or file changes. Their exercises explain
what to try in the running harness. Progress is saved in browser storage, and
**Reset progress** clears the guide checklist. The lessons remain readable
without JavaScript; illustrations and progress tracking require it.

## Goals and subagents

Describe your task in chat. The master can use `get_orchestration` to inspect host
permissions and ceilings, then `configure_goal` to choose an objective, completion
criteria, deadline, round limit and shared request budget. It can choose child tasks,
permitted tools, connected model routes and timeouts through its delegation tools.
The current chat turn becomes the first goal round; backend continuation never
replays the initial task. Request usage starts with the first model request and
settings changes cannot reset it or extend a running deadline.

**Under the hood** opens a read-only inspector, hidden by default. It shows the
chosen goal settings, each child's task/model/status, elapsed time, deadline,
partial output, results and attempt history. A running-child count stays visible.
Users can stop one child or the entire run; the master manages restarts and follow-ups.
Approvals have a visible indicator even with the inspector closed. Closing the
inspector does not stop work. Completion is the model's claim: inspect its evidence.

Subagents are **disabled by default**. Hosts configure delegation through
`MYHARNESS_ALLOW_SUBAGENTS=true` or `false`, or the callable settings interface.
Child tool grants and model routes remain host permissions, outside session authority;
the master cannot expand them. Read-only child tools are the default. Granted effects
inherit the master's approval policy; unanswered approvals deny effects. Children
inherit the master model, including cloud providers. Alternative routes require
host authorization and available credentials; keys remain ephemeral. Children have
isolated conversation memory and cannot delegate further children.

Default ceilings: 5 minutes per child attempt, 30 minutes per master goal, three
concurrent children, ten goal rounds and 200 shared model requests. Deadlines include
tools, approvals and child waits. The ordinary per-turn tool-loop limit remains twenty.
Set `MYHARNESS_ORCHESTRATION_LIMITS` to a JSON object with any of `masterTimeoutMs`,
`childTimeoutMs`, `maxRounds`, `maxRequests`, `maxConcurrentChildren` to override host
ceilings. Callable Node and browser backends accept the same `orchestrationLimits`
option. These are host settings, not editable fields in the inspector.

Restoring a session preserves history without restarting pending work. A new user
turn can authorize further work; the master cannot resume cancelled work by itself.
Imports do not grant child permissions.

Headless usage: `npm run headless:ts -- "Inspect the project and verify its README"`.
The CLI waits for master-configured continuation and denies approvals unless
`--approve` is supplied. Existing explicit `--goal` and callable goal/child interfaces
remain supported. Observers never advance execution; Node and browser reuse the
shared backend.

## What you can explore

| Harness behavior | What you can see and change |
| --- | --- |
| Memory | The retained messages, re-sent on each request; compare memory on and off. |
| Instructions | A base prompt, agent persona and project `AGENTS.md`, composed into the system message. |
| Tools | The definitions sent to the model, its requested calls, and the results the harness sends back. |
| Skills | Short descriptions offered to the model, then full instructions loaded on demand. |
| MCP | External servers add tools, instructions, resources and prompts; each call is approved and its JSON-RPC exchange shown. |
| Approvals | File diffs and shell commands before you approve or deny them. |
| Context | Measured input tokens, estimated pressure, trimmed tool output and visible summary requests. |
| Sessions | Saved transcript, retained memory and instruction snapshots; reset memory while keeping the transcript visible. |

The bottom **Explore → tokenization of a saved request** view can inspect individual
model calls, including tool follow-ups and compaction requests. Choose a call and
click **Inspect selected request**. Where a configured/provider tokenizer exposes
pieces, click one to see its position, ID and bytes. The view labels its source,
coverage and limitations, including count-only or unavailable results. Reopening
a saved inspection makes no new model call; fresh inspection can load a local
model or use provider quota. See [TOKENIZATION.md](TOKENIZATION.md) for Ollama
tokenizer setup, remote Gemini configuration, and exactness limits.

The **Chat** pane shows answers and actions. **Internals** shows the API exchange
and tool effects. **Explore** shows the pieces used to build a request, the model's
Ollama template, and the final prompt: the exact text an Ollama model reads,
built by Ollama with the model's own template. Hover over the
controls for explanations.

## Run entirely in the browser

Build and serve the browser edition with Node.js 20.19 or later:

```bash
npm ci
npm run start:browser
```

Open **http://localhost:5001**. This server serves static files only: the full
harness backend runs in a Worker on your browser's machine. There is one page
and no separate setup step. Until a model is connected, the model badge in the
header is red: click it to open the **Connect a model** menu, the one place to
connect or change a model.

- **Add a provider**: choose Anthropic, OpenAI, Gemini, OpenRouter, Mistral, Groq,
  Cerebras, a custom server or Ollama on this computer, paste the key (or the
  address), and click **Add**. The page lists the models the key can use; no
  model request is sent. Add as many providers as you like: each appears under
  the saved keys, masked (`sk-…a1b2`), with buttons to move it up or down and to
  forget it, and **Forget all keys** removes them all.
- **Choose a model**: the list is grouped by provider. Type in the filter to
  narrow it (`haiku`, `5.5`), and untick a provider to hide its models (the
  choice is remembered). **Refresh** lists every provider again. **Connect**
  uses the selected model.
- **Remember keys in this browser** (off by default): the keys you add are kept
  in this browser and the last model reconnects when the page opens, so you
  can check on another day which keys this browser holds. Keys are stored
  unencrypted in IndexedDB and never go into sessions or exports. Off, keys
  stay in Worker memory until the page closes, and switching it off deletes
  the stored ones.
- **Ollama**: a website can only reach Ollama if Ollama allows its origin, so
  when the request is blocked the menu shows the start command with
  `OLLAMA_ORIGINS` filled in for this page. The page does not contact Ollama
  before you choose it, because browsers may ask for local-network permission.

In the chat, `/model name` switches to the first added provider that lists a
model with that name (an exact ID first, then a unique part such as `fable`),
and `/model name:provider` asks that provider, for example
`/model claude-fable-5-2:openrouter`. The order of the saved keys decides which
provider comes first. `/model` alone shows the current model. Like a change in
the menu, the next message records it.

`/clear` empties the model's memory and the chat, Log and request panels, as in
a new session, but stays in the same session: the saved session keeps what came
before (the step-by-step replay shows it), and a reload shows the conversation
from the last `/clear` on. **New conversation**, under the message box, opens a
new session with the same model, system prompt, agent and switches instead; the
previous one stays in the Sessions list.

The menu is a view of backend state: `bootstrap` reports `model_connected`,
`providers` (masked keys and model lists) and `hidden_providers`. The scripted
demo model is no longer offered; sessions saved with it remain readable.

To distribute it, run `npm run package:browser` (requires the `zip` command).
The resulting **`dist/myharness-browser.zip`** contains a standalone static site
and backend SDK. Unzip it and serve that folder through HTTP(S), for example
`python3 -m http.server 8000`. No Node or Python backend is required by recipients;
any static hosting works. Opening `index.html` through `file://` is unsupported.
All rendering assets are bundled; inference uses your selected model provider.

### Work with local code

**Open local folder…** grants the backend direct access to a folder on the
machine running the browser. Reads inspect its current files; approved writes
and edits write back to disk. The backend rejects edits if the file changed
externally while waiting for approval. Supporting browsers require a secure
context (HTTPS or localhost) and a user gesture. Chrome and Edge support the
[File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access).
Permissions can expire: open the folder again when prompted.

**Import folder copy** creates a virtual text project
in browser storage. Changes to these copies do not modify the original folder;
use **Export session** to save a conversation with its project workspace path.
Folder copies skip binary/non-UTF8 files. Direct access reads UTF8 text up to
10 MiB per file and skips dependency directories.
A browser page cannot start programs, so the browser edition does not offer
`run_command`, and it does not offer `web_search` (DuckDuckGo refuses requests from web
pages). Tools a runtime cannot run are left out of the tool list rather than shown
disabled. When you open a local folder that contains a `.git` directory, the git tools
below work in the browser too, through [isomorphic-git](https://isomorphic-git.org). Use
the Node edition when you need shell commands.

### Files, plans and git

Besides reading, searching and writing files, the model has these tools. Everything that
changes something asks for approval first and shows what will happen:

- **`delete_file`** and **`move_file`** act on one file (never a folder). A deletion shows
  the removed lines; a move shows `from -> to`.
- **`update_plan`** lets the model write its steps down and tick them off. It changes
  nothing; the plan appears as a checklist in the chat.
- **`git_status`**, **`git_diff`** and **`git_log`** only read, so they do not ask.
- **`git_branch`** lists branches, or creates one when given a name. **`git_checkout`**
  switches to an existing branch and fails rather than overwrite uncommitted work.
  **`git_commit`** stages the given paths (default: every change) and commits what is
  staged; its approval shows the message, the files and the diff first.

There is no push, pull or clone. In the Node edition git is the real `git` program, run
without a shell in the project folder: repositories above the folder are ignored, hooks do
not run, and nothing can prompt for a password. In the browser edition isomorphic-git reads
the same repository without a git program. It reads only the repository's own
`.git/config`, so set `user.name` and `user.email` there before the model commits; it
is stricter than git about switching branches with uncommitted changes, and it compares
file contents on every status, so it is slower on large repositories.

### Connect a real model

Choose **Local Ollama**, enter its URL and model name, then start a new session.
Ollama performs inference outside the browser; the harness, tools and approvals
still run inside it, including direct access to your selected local-code folder.
Install and start Ollama and pull a model as described below. Configure
`OLLAMA_ORIGINS` on your Ollama server to allow the exact page origin, for example
`http://localhost:5001`; see the [Ollama FAQ](https://docs.ollama.com/faq).
For a site served through HTTPS, browser network policies may also restrict
connections to local HTTP services. Connection failures appear in the toolbar.
Accept any browser local-network permission prompt for your Ollama server.

Sessions, virtual projects and granted directory handles are saved in IndexedDB,
scoped to this site's origin and browser profile. Changing the host or port uses
different storage. Clearing site data removes these saves. **Export session**
saves the full conversation transcript, current model memory, the instructions in use
and project workspace path (`workspace`). Use **Import Session** in the Session section
to restore an exported session. Memory reset and compaction do not erase the saved
transcript.

## Run the Node backend locally

Use Node.js 20.19 or later, Bash and a local [Ollama](https://ollama.com/) server.
The shell tool needs a Linux/WSL environment with process-group support.
Install Ollama using its [official instructions](https://docs.ollama.com/quickstart).
Then, from this repository:

```bash
npm ci
ollama pull qwen3:8b
```

Make sure Ollama is listening at `http://localhost:11434`. If it is not already
running, start `ollama serve` in another terminal. Launch the harness:

```bash
npm run start:ts
```

Open **http://localhost:5001**. Choose a scratch project folder for your first
experiment. Model loading and generation speed depend on your hardware; the
first request can take longer.

`web.sh` and `ollama.sh` are convenience scripts for the owner's Windows/WSL
installation. `web.sh` now starts TypeScript on port 5000, or `MYHARNESS_PORT`.
The Ollama script contains a machine-specific Windows path; the commands above
are the portable setup. Windows/WSL localhost connectivity depends on your WSL
network configuration.

## A five-minute experiment with Ollama

1. Leave Harness memory on. Say “My favourite number is 42”, then ask what it is.
   Compare the two SENT blocks: the harness sends the earlier exchange again.
2. Turn memory off and ask the same question. Inspect the shorter request.
   Turning memory off in the UI resets retained memory.
3. Enable `pwd`, `list_files` and `read_file`. Ask the model to inspect a file
   in your scratch folder. Follow the tool call, result and next model request.
4. Enable `write_file` and keep approvals on. Ask for a small file, inspect the
   proposed diff and deny it. See the denial sent back as a tool result.
5. Enable `use_skill`, or type `/write-readme` followed by a request. Explore
   the difference between a skill's description and its loaded instructions.

Tools are requests from the model; the harness executes them. A model may fail
to request the intended tool. The internals make that difference visible.

## Sessions, instructions and skills

Use the Session controls to create, rename, resume, delete, export or import a
conversation. Startup restores the latest session when its model configuration
can be resumed. Replaying a saved transcript displays recorded events without
rerunning model calls, tools or approvals. If its project folder is missing,
choose a replacement before continuing.

With memory enabled, the session keeps the system prompt, agent and skill
contents it was sent with. The model, system prompt, agent, tools, skills and
token budgets can still change in the middle of a conversation: before sending,
the interface lists what changed and asks once, and the chat records each change.
**Reset memory** clears retained messages and those snapshots while preserving
the transcript. Project `AGENTS.md`
instructions refresh when resuming, successfully compacting or changing projects.
Inspect Explore to see which instructions are actually in the request.

**Add your own…**, the last entry of the System prompt and Agent lists, adds a
system prompt or an agent of yours: paste the text or load a `.md` or `.txt`
file. The harness keeps it for later sessions (in this browser for the Web
edition, in `library/` for the Local edition). The **Project file** switch,
next to **Show thinking**, leaves `AGENTS.md` out of the system message.

Skills are `skills/<name>/SKILL.md` files in the harness or project folder.
Enabling `use_skill` offers their names and short descriptions; the model can
load the full instructions on demand. Typing `/` offers slash autocomplete, and
`/write-readme your request` loads that skill directly. Recognized skill names
appear blue in the input. Green highlighting in Explore indicates skill text
present in the current harness context; it clears as that text leaves memory.

## Approvals, cancellation and repeated calls

Proposed file changes, commands, git changes and MCP tool calls show an approval
request while approvals are enabled. Each request settles as **`allowed-once`**,
**`rejected`**, **`cancelled`** or **`unavailable`**. Only `allowed-once` executes
the action. The model receives the result or specific denial, and the UI
distinguishes refusal, cancellation and a missing answer.

**Stop** aborts model requests, cancels pending approvals and, in the Node
edition, terminates running shell command process groups. Resuming an interrupted
session repairs incomplete tool exchanges without rerunning their actions.

When a model makes the same consecutive tool call with identical arguments,
the backend adds visible reminders after the third, fifth and eighth calls.
Denied calls count too. These reminders advise the model to inspect results and
change approach; they do not block execution or grant approval. Each new turn
starts a fresh repeat count.

## Context management

With Harness memory enabled, the backend trims older tool outputs at 75% context
pressure and attempts to summarize older memory at 90%. It retains the last four
messages and complete tool batches, and shows the trimming and compaction events
in the UI. Compaction can
also be requested manually. Failed, empty, interrupted or ineffective summaries
leave memory unchanged. The saved transcript remains available after trimming,
compaction or memory reset.
If the input and output reserve still exceed the working context budget, the
backend stops and asks you to compact or reset memory.

## Use the backend without the UI

The browser distribution includes `headless.html`, which starts a backend Worker
and exposes `window.harness` without loading the UI. Its public SDK exports
`WorkerClient`, `BrowserHarness`, `BrowserStorage`, `OllamaAdapter` and `DemoModel`
(a deterministic scripted model kept for tests, not offered in the page).
See [ARCHITECTURE.md](ARCHITECTURE.md) for a callable browser example.

The direct runner starts the full backend and prints NDJSON events. It requires
a configured model provider, but no HTTP server or browser. It denies changes and commands by default:

```bash
npm run headless:ts -- "List the project files" --tools pwd,list_files
```

Use `--approve` to approve every requested change and command for that invocation.
`Ctrl+C` requests cancellation. `--reset` clears retained memory; `--compact`
summarizes it. The runner restores the latest saved session. Use separate
`MYHARNESS_SESSIONS` directories when running more than one backend process.
See [ARCHITECTURE.md](ARCHITECTURE.md) for the core interface and HTTP endpoints.

Configuration uses `MYHARNESS_MODEL`, `OLLAMA_URL`, `MYHARNESS_WORKSPACE`,
`MYHARNESS_SESSIONS`, `MYHARNESS_SETTINGS`, `MYHARNESS_MCP`, `MYHARNESS_LIBRARY`,
`MYHARNESS_ROOT` and `MYHARNESS_PORT`. Defaults are `qwen3:8b`,
`http://localhost:11434`, the saved project or `workspace/`, `sessions/`,
`settings.json`, `mcp.json`, `library/`, the current directory and port 5001.

## Web search

The `web_search` tool searches the web with DuckDuckGo and returns the top five
results (title, URL, snippet) to the model. It is free and needs no account or key.
DuckDuckGo has no official search API, so the harness reads its plain HTML results page
(ads skipped): a layout change or a bot check makes the tool answer with an error rather
than guess. Only the query leaves your computer. Like `read_file`, a search does not ask
for approval, and the query and results are visible in the chat. It is Node-only; the
browser edition reports it unsupported.

Exa search is also included through the root `mcp.json`, using its free hosted
MCP endpoint without an account or API key. Its tool appears as
`mcp__exa__web_search_exa` in the **MCP exa** tool group. Select it to offer it to
the model. Calls use the backend's MCP approval policy, and Stop cancels requests.
Results are external, untrusted content. Anonymous usage is rate limited by
public IP, so users of a hosted backend share the allowance; this is suitable for
experiments rather than an unlimited public search service.

On an already running Node service, choose **Explore → MCP servers → Reload MCP
servers**, then select the Exa tool. Startup also loads it automatically. If
`MYHARNESS_MCP` points to another file, add the `exa` entry there instead. For the
browser edition, import `mcp.json` to connect through its HTTP MCP adapter.

To use your own Exa account quota in Node, add
`"headers": { "x-api-key": "${EXA_API_KEY}" }` to the `exa` entry and set
`EXA_API_KEY` in the server environment. Keep literal keys out of the configuration
file. See [Exa's MCP documentation](https://exa.ai/mcp) for access and limits.

## Connect MCP servers

[MCP](https://modelcontextprotocol.io) servers give the harness more tools without
changing its code. List them in `mcp.json` in the harness folder, or in the file
named by `MYHARNESS_MCP`. The format is the common `mcpServers` object:

```json
{
  "mcpServers": {
    "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/demo"] },
    "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" } },
    "old": { "type": "sse", "url": "http://localhost:8080/sse" },
    "later": { "command": "my-server", "disabled": true }
  }
}
```

`command` starts a local stdio server (`args`, `env` and `cwd` are optional); `url`
connects over Streamable HTTP, and `"type": "sse"` uses the deprecated 2024-11-05
HTTP+SSE transport. `${NAME}` and `${NAME:-default}` read environment variables.
The file is read at startup and by **Explore → MCP servers → Reload**, never from
the project folder, so opening a project cannot start processes.

The harness speaks every published MCP revision: the stateless 2026-07-28 protocol
(`server/discover`, metadata on every request) and the older `initialize` handshake
(2025-11-25 back to 2024-11-05), detecting which one each server uses. What a server
reports becomes visible harness behavior:

- **Tools** appear below the chat as `mcp__<server>__<tool>`, grouped by server and
  unticked in new sessions. Ticked tools are sent to the model like harness tools.
  Every call asks for approval while approvals are on, because the harness cannot
  see what an external tool does; the server's hints (such as `readOnlyHint`) are
  shown but not trusted.
- **Instructions** from a server join the system message while its tools are ticked.
- **Resources** are read through `list_mcp_resources` and `read_mcp_resource`.
- **Prompts** run as slash commands: `/mcp__<server>__<prompt> arguments…`.

**Explore → MCP servers** shows each server's status, protocol revision, tools,
prompts, warnings, recent stderr and the JSON-RPC wire log. Internals shows each
call's request and response. Static `headers` cover token authentication; OAuth
sign-in, sampling, elicitation, roots and change subscriptions are not supported.

**Explore → MCP servers → Find MCP servers…** searches an MCP registry, chosen in the
dialog: [GitHub's registry](https://api.mcp.github.com) (the one VS Code uses; curated,
most-starred first, the default) or the official
[MCP Registry](https://registry.modelcontextprotocol.io). A registry lists servers,
not tools: a server's tools are only known once the harness connects to it.
**Preview tools** connects once to a remote server, lists its tools, prompts and
resources and disconnects, without calling anything. Packages (npm, PyPI, Docker,
NuGet) are never run for a preview. If the server requires authentication, enter
the full value (for example, `Bearer <token>`) in **Authorization header (optional)**.
The field is cleared after sending and the value is used only for that preview;
OAuth sign-in is not supported. Configure headers separately to use the server
in conversations. **Show configuration** gives the `mcpServers`
entry to paste into your configuration file, with `${NAME}` placeholders and notes
for the keys or arguments it needs. Registry entries are published by their
authors and not reviewed: check what a command runs before adding it.

After **Show configuration**, edit the configuration fields as needed, then choose
**Add to harness** to add the entry to the harness config, replacing any same-named server entry, then reload servers.
The **Authorization header to save** field accepts the full header value if a token
is needed. Node stores it in the configured MCP file; browser headers stay in memory.
Adding a package starts its command.

**Explore → MCP servers → MCP configuration JSON** shows the active configuration
source and its editable JSON. This view works independently of the model provider.
In the browser edition, the source is browser storage, rather than a filesystem
`mcp.json`. With the local `npm run start:browser` server, edits, additions and
imports also print the browser storage location and current JSON (including
in-memory authentication headers) in that server's terminal.

In the browser edition, **Import MCP config** loads the same file. The Worker can
reach HTTP servers that allow the page origin and the MCP headers (CORS); stdio
servers are reported unsupported. Header values stay in Worker memory and are not
saved, so import the file again after reloading.

## Gemini, OpenAI and Claude

The browser edition connects directly from its Worker to the selected provider.
Click the model badge, add your provider API key in the menu, select a model and connect. Connecting refreshes the
page state without reloading. The key input clears immediately, and keys stay in
Worker memory unless **Remember keys in this browser** is on: sessions, exports and
inspection events never contain credentials. The cross next to a saved key forgets it. After a
reload without remembered keys, saved cloud transcripts remain inspectable; add the key again to chat
or compact. Reconnecting the same model and limits keeps the current session.
Changing the provider, model or limits starts a new session while idle.

Gemini defaults to `gemini-3.8-flash`; `gemini-3.5-flash-lite` is another selection.
OpenAI and Claude require an explicit API model ID available on your account.
Paid API usage is billed to your provider account. Quota and model access depend
on that account; the harness never retries generation or substitutes a model.

For Node/headless execution, set `MYHARNESS_PROVIDER` to `gemini`, `openai` or
`anthropic`, with the matching `GEMINI_API_KEY`, `OPENAI_API_KEY` or
`ANTHROPIC_API_KEY`. Node HTTP configuration uses these server credentials and
rejects API keys in its configuration body. For example, with your key already
in the environment:

```bash
MYHARNESS_PROVIDER=gemini MYHARNESS_SESSIONS=/tmp/myharness-demo-sessions \
  npm run headless:ts -- "Read README.md" --tools read_file
```

Set `MYHARNESS_MODEL` for another model. The cloud default working context is
8,192 tokens, set with the slider in the context line or via `MYHARNESS_CONTEXT_LENGTH`.
The working context is the harness budget, separate from the provider's physical limit.
The slider stops at the model's maximum when the provider publishes it (Ollama, Anthropic,
Gemini, OpenRouter, Groq, Mistral) and at 1M otherwise.
No output limit is sent unless the API requires one: Anthropic gets the model's own
maximum (128,000 tokens on current models). `MYHARNESS_MAX_OUTPUT_TOKENS` sets a
limit for every provider; that space is then reserved when checking pressure. Ollama retains metadata discovery and its
configurable `OLLAMA_URL`. The existing Vertex adapter remains available through
`MYHARNESS_PROVIDER=vertex` and its Google Cloud environment credentials.

Compaction is an additional request to the selected model, without tools, with
up to 2,048 output tokens. Empty, interrupted, limited or ineffective summaries
leave memory unchanged. Stop aborts requests and denies pending approvals.
SENT shows the provider body without authentication headers; RECEIVED shows
assembled native data, normalized calls and measured usage. Unavailable usage
counts display as unknown. Provider thinking and summaries are shown only when
exposed by the API. Internal cloud prompt templates are unavailable.

These adapters use the native [Gemini Interactions API](https://ai.google.dev/gemini-api/docs/interactions-overview),
[OpenAI Responses API](https://developers.openai.com/api/docs/guides/reasoning) and
[Claude Messages API](https://platform.claude.com/docs/en/build-with-claude/streaming).
Text, harness function tools and MCP tools are supported. Media, hosted tools and
advanced reasoning controls remain subsequent features. Authenticated cloud
browser and headless checks have not been performed; deterministic tests use
scripted provider responses.

## Hosted providers with a free option

These services share one adapter, because they all speak OpenAI-style
[Chat Completions](https://openrouter.ai/docs/api/reference/overview). Choose one in
the connection menu, add your key and pick a model.
Each list shows only models that accept tool definitions where the provider says which
do, because the harness needs tools. Keys are handled like the other cloud keys:
Worker memory only and never saved in sessions or exports, unless **Remember keys
in this browser** keeps them in this browser.

| Provider | Free access | Key variable (Node) |
|---|---|---|
| [OpenRouter](https://openrouter.ai/) | Models whose ID ends in `:free`, with daily request caps | `OPENROUTER_API_KEY` |
| [Mistral](https://console.mistral.ai/) | A free experimentation plan for personal use | `MISTRAL_API_KEY` |
| [Groq](https://console.groq.com/) | A free plan with per-model daily caps | `GROQ_API_KEY` |
| [Cerebras](https://cloud.cerebras.ai/) | A one-time trial credit; may need a payment method | `CEREBRAS_API_KEY` |
| A server you name | Whatever that server offers, including free local ones (see below) | `CUSTOM_API_KEY` (optional) |

Plans and limits change; check the provider's own page.

For Node/headless execution, set `MYHARNESS_PROVIDER` (`openrouter`, `mistral`, `groq`,
`cerebras` or `custom`), the key variable above and an explicit `MYHARNESS_MODEL`,
such as `vendor/model`.

### Your own provider

Choose **Custom server** in the connection menu to try any server
that speaks OpenAI-style Chat Completions: LM Studio (`http://localhost:1234/v1`), llama.cpp's
server (`http://localhost:8080/v1`), vLLM, Ollama's `/v1` address
(`http://localhost:11434/v1`), a company gateway, or another hosted service. Enter the
address, a key if the server wants one (many local servers do not), and pick a model from
its `/models` list. The harness uses only `/models` and `/chat/completions`.

- The address must be `https://`. Plain `http://` is accepted only for this computer or
  your local network (localhost, 10.x, 172.16-31.x, 192.168.x, `*.local`). A password,
  query or fragment in the address is refused.
- A browser page can call a server only if it allows this website's origin (CORS). Most
  local servers have a setting for it; if the model list fails, check that first.
- The model must support tool calls, or the harness cannot act. The list does not say which
  models do, so a model without tool support answers with plain text.
- The address and key stay in memory only, like the other keys: enter them again after a
  reload, unless **Remember keys in this browser** is on. In Node, set `MYHARNESS_PROVIDER=custom`, `MYHARNESS_CUSTOM_URL`, optionally
  `CUSTOM_API_KEY`, and `MYHARNESS_MODEL`.

Services that send no CORS headers cannot be called from a web page, so they are not
offered (checked with preflight requests: NVIDIA NIM, Cloudflare Workers AI, Zhipu).

Each assistant turn is replayed exactly as returned, with its `reasoning_details`
where the provider sends them, so models that require their reasoning during a tool
loop keep working. HTTP 402 means the account has no credits left. Checked live: a
headless tool loop (list_files, then read_file) on a free OpenRouter reasoning model.
The HTTP 402 "no credits left" message was checked in the browser against a paid model with
an empty balance. The others are covered by scripted tests only. Groq's CDN once refused
requests from the development network (HTTP 403) and later answered browser preflight
requests with CORS headers, so it is reachable from some networks only.

## Scope and limits

This is a local, single-user learning tool. The HTTP service has no authentication;
keep it on localhost. File tools check that resolved paths stay in the chosen
project folder. Shell commands run with your account's permissions and are not
sandboxed; approvals are on by default. Missing approval responses deny the action.
MCP stdio servers also run with your permissions, and MCP tools can do whatever
their server does; configure only servers you trust.

SENT contains the actual model API payload. RECEIVED combines streamed content
and thinking with the final statistics. The final prompt is built by Ollama in a
separate render-only request, without generating; it is not a capture of the
generation request itself, and other model services do not show theirs. Token estimates use character
counts; the context meter uses Ollama's measured input count in real-model mode
and a labelled demo estimate in scripted mode. Summaries are lossy.
Displayed thinking is model-provided text, not a guarantee of its internal reasoning.

Prompt-library files are community-collected examples from
[system_prompts_leaks](https://github.com/asgeirtj/system_prompts_leaks), with
unverified product attribution. Selecting one sends its text literally, including
any placeholders. These examples do not reproduce those products' tools or behavior.
Sessions and exports may contain messages, file contents, command output and local
paths; inspect them before sharing. Exports do not bundle project files.

## Development and further reading

- [ARCHITECTURE.md](ARCHITECTURE.md): backend boundaries, interface and current limitations.
- [TESTING.md](TESTING.md): deterministic verification and coverage gates.
- [PYTHON_HARNESS.md](PYTHON_HARNESS.md): memory and context in the minimal CLI reference.
- [HANDOVER.md](HANDOVER.md) and [AGENTS.md](AGENTS.md): contributor and operating rules.

Install development checks, including the Python parity reference and Chromium:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
npx playwright install chromium
npm run coverage:ts
.venv/bin/python -m coverage run -m unittest discover -s tests
.venv/bin/python -m coverage report -m
```

The TypeScript backend and Python test reference have enforced 100% line and
branch coverage. Python is only needed for development parity checks or the
unchanged minimal `harness.py` example. The retired full backend lives under
`tests/python_reference/`; it is no longer a supported application runtime.
The browser edition runs both UI and backend on the learner's machine. The Node
edition remains available for shell tools, the HTTP API and the terminal runner.

## Tokenizer helper (optional)

The browser edition needs nothing installed. One thing a web page cannot do is
show how a local Ollama model splits a request into tokens, because that needs
the model's vocabulary file. An optional helper program on your computer does
that and nothing else:

```bash
./token-helper                                    # serves https://harnessarium.com
./token-helper --origin http://localhost:5001     # serves another page
./token-helper --install                          # also start it at every login
```

Download it for Linux, macOS or Windows from the
[latest release](https://github.com/StreamingBoss/myharness/releases/latest). It
is one program of under 10 MB and needs nothing else installed. From a checkout,
`npm run build:token-helper` builds it.

Then open **Tokens** in the harness, open **Show token pieces for my Ollama
model (optional)** and click **Connect**. There is no pairing code: the helper
only answers the websites it was started for. After the first Connect the page
reconnects by itself whenever the helper is running; **Forget helper** stops
that. Downloads, start at login and building from source are described in
[TOKENIZATION.md](TOKENIZATION.md#browser-harness-through-the-tokenizer-helper).

The earlier loopback bridge (pairing codes, native files, shell commands, web
search from the website) has been removed. Use the Node edition (`./web.sh` or
`npm run start:ts`) for shell commands and web search.

[Copilot feasibility](docs/copilot-feasibility.md) records the research on a
Copilot provider; it is not implemented.

## License

MIT. See [LICENSE](LICENSE).
