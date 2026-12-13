// Interface language (static/i18n.js): t() and tn() take the English text; numbers follow the language's format.
const { t, tn } = MyHarnessI18n;
(function () {
  const root = document.documentElement, button = document.getElementById("theme-toggle");
  const effective = () => root.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const paint = () => { button.textContent = effective() === "dark" ? t("Light theme") : t("Dark theme"); };
  button.addEventListener("click", () => {
    root.dataset.theme = effective() === "dark" ? "light" : "dark";
    try { localStorage.setItem("theme", root.dataset.theme); } catch {}
    paint();
  });
  paint();
  // Keep the choice made on the start page: another tab or a page restored from the back/forward cache may hold an older theme.
  const apply = () => {
    try { const saved = localStorage.getItem("theme"); if (saved === "light" || saved === "dark") root.dataset.theme = saved; else delete root.dataset.theme; } catch {}
    paint();
  };
  window.addEventListener("storage", event => { if (event.key === "theme" || event.key === null) apply(); });
  window.addEventListener("pageshow", event => { if (event.persisted) apply(); });
})();
// Narrow screens show one pane at a time (CSS hides the other). Display only: the harness is not involved.
const paneButtons = [...document.querySelectorAll("#pane-switch button")];
function showPane(pane) {
  document.body.dataset.pane = pane;
  for (const button of paneButtons) button.setAttribute("aria-pressed", String(button.dataset.pane === pane));
}
paneButtons.forEach(button => button.addEventListener("click", () => showPane(button.dataset.pane)));
showPane("chat");
const messagesEl = document.getElementById("messages");
const terminalEl = document.getElementById("terminal");
const memoryEl = document.getElementById("memory");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");
const stopBtn = document.getElementById("stop");
const queueNote = document.getElementById("queue-note");
const compactBtn = document.getElementById("compact");
const contextMeter = document.getElementById("context-meter");
const resetBtn = document.getElementById("reset");
const memoryCheckbox = document.getElementById("use-memory");
const toolsCheckbox = document.getElementById("use-tools");
const askApprovalCheckbox = document.getElementById("ask-approval");
const projectFileCheckbox = document.getElementById("use-project-file");
const goalsCheckbox = document.getElementById("use-goals");
const goalsEnabled = new URLSearchParams(location.search).get("goals") === "1";
document.body.classList.toggle("goals-off", !goalsEnabled);
const clearBtn = document.getElementById("clear");
const agentSelect = document.getElementById("agent");
const promptSelect = document.getElementById("prompt");
const projectInput = document.getElementById("project");
const setProjectBtn = document.getElementById("set-project");
const projectError = document.getElementById("project-error");
let initialTerminal = terminalEl.textContent;
const API_BASE = window.MYHARNESS_API_BASE || new URLSearchParams(location.search).get("api") || "";
const api = (path) => API_BASE + path;
const backendFetch = (...args) => (window.MYHARNESS_FETCH || fetch)(...args);
let session = {};
let sessionEvents = [];
let toolCheckboxes = [];
let contextLength = 0;
let initialized = false;
const tokenViewer = new TokenViewer(document.getElementById('tokenization'), (path, options) => backendFetch(api(path), options), busy => setControlsDisabled(busy));
const requestView = new RequestView(document.getElementById('request-view'));
const vocabularyViewer = new VocabularyViewer(document.getElementById('vocabulary'), (path, options) => backendFetch(api(path), options));
const orchestrationPanel = new OrchestrationPanel(document.getElementById('chat-pane'), (path, options) => backendFetch(api(path), options), () => ({ use_memory: memoryCheckbox.checked, ask_approval: askApprovalCheckbox.checked, goals: goalsCheckbox.checked, project_file: projectFileCheckbox.checked, tools: toolCheckboxes.filter(box => box.checked).map(box => box.value), agent: agentSelect.value, prompt: promptSelect.value }));
const sessionSelect = document.getElementById("session-select");
const sessionStatus = document.getElementById("session-status");

function markSessionSaving() { sessionStatus.textContent = t("saving…"); }
async function saveSessionSettings() {
  if (!session.id) return;
  markSessionSaving();
  const settings = {use_memory: memoryCheckbox.checked, tools: currentTools(),
    ask_approval: askApprovalCheckbox.checked, goals: goalsCheckbox.checked, project_file: projectFileCheckbox.checked};
  try {
    const response = await backendFetch(api("/sessions/" + session.id), {method: "PATCH", headers: {"Content-Type":"application/json"}, body: JSON.stringify({settings})});
    if (!response.ok) throw responseError(await response.json());
    session = await response.json(); sessionStatus.textContent = t("saved");
  } catch (error) { sessionStatus.textContent = t("Save failed:") + " " + displayError(error); }
}

// "New session" is the backend's placeholder name until the first message names the session: shown translated.
const sessionName = name => name === "New session" ? t("New session") : name;
// Where an agent or skill comes from: the MyHarness library ("harness"), the project folder, or a saved session.
const sourceLabel = source => ({ harness: t("harness"), user: t("yours"), project: t("project"), "saved session": t("saved session") })[source] || source;
// Recorded sessions ship with the page (recorded/index.json, built from recorded-sessions/<language>/): those in the
// interface language, or in English where that language has none. Without the index (Node host) there are none.
let recordedSessions = [], savedSessions = [], savedSelected = "";
const RECORDED = "recorded:";
async function loadRecordedSessions() {
  try {
    const response = await fetch("recorded/index.json");
    const index = response.ok ? await response.json() : [];
    const own = index.filter(item => item.language === MyHarnessI18n.lang);
    recordedSessions = own.length ? own : index.filter(item => item.language === "en");
  } catch { recordedSessions = []; }
  fillSessionSelect(savedSessions, savedSelected);
}
// Rename and Delete act on the session selected in the list; a recorded session ships with the page and has neither.
function updateSessionActions() {
  const recorded = sessionSelect.value.startsWith(RECORDED);
  for (const id of ["rename-session", "delete-session"]) document.getElementById(id).disabled = recorded;
}
sessionSelect.addEventListener("change", updateSessionActions);
function fillSessionSelect(items, selected) {
  savedSessions = items; savedSelected = selected;
  sessionSelect.replaceChildren();
  let target = sessionSelect;
  if (recordedSessions.length) {
    const group = document.createElement("optgroup"); group.label = t("Recorded sessions");
    for (const item of recordedSessions) group.append(new Option(item.name, RECORDED + item.file));
    const own = document.createElement("optgroup"); own.label = t("Saved in this browser");
    sessionSelect.append(group, own); target = own;
  }
  for (const item of items) {
    const date = new Date(item.created_at).toLocaleString(MyHarnessI18n.locale);
    target.append(new Option(sessionName(item.name) + " — " + date + " — " + item.workspace, item.id));
  }
  sessionSelect.value = selected;
  updateSessionActions();
  const active = items.find(item => item.id === selected);
  document.getElementById("session-title").textContent = active ? sessionName(active.name) : "…";
}
// The context slider sets the working context. Its stops are the powers of two up to the model's maximum, the maximum
// itself and the current value; without a published maximum the scale ends at 1M. The fill shows how full the
// working context is, up to the handle. The backend checks the value, and it applies from the next message.
const contextSlider = document.getElementById("context-limit");
const contextTicks = document.getElementById("context-ticks");
let contextMaximum = null, contextStops = [], contextUsed = null;
function contextLabel(tokens) {
  if (tokens % 1048576 === 0) return tokens / 1048576 + "M";
  if (tokens % 1024 === 0) return tokens / 1024 + "k";
  return tokens >= 1000000 ? +(tokens / 1000000).toFixed(1) + "M" : Math.round(tokens / 1000) + "k";
}
function buildContextSlider() {
  const maximum = contextMaximum || Math.max(1048576, contextLength);
  const stops = new Set([maximum, contextLength]);
  for (let tokens = 2048; tokens < maximum; tokens *= 2) stops.add(tokens);
  contextStops = [...stops].filter(tokens => tokens > 0).sort((a, b) => a - b);
  contextSlider.max = String(contextStops.length - 1);
  contextSlider.value = String(Math.max(0, contextStops.indexOf(contextLength)));
  contextTicks.replaceChildren(...contextStops.map((tokens, index) => {
    const tick = document.createElement("span");
    tick.style.left = (contextStops.length > 1 ? 100 * index / (contextStops.length - 1) : 0) + "%";
    // Only round stops and the maximum are labelled; a value set elsewhere is a stop without a label.
    tick.textContent = tokens === maximum || Number.isInteger(Math.log2(tokens)) ? contextLabel(tokens) : "";
    return tick;
  }));
}
function updateContextMeter(used, windowSize = contextLength) {
  contextUsed = used;
  const handle = contextStops.length > 1 ? Number(contextSlider.value) / (contextStops.length - 1) : 1;
  contextSlider.style.setProperty("--used", (used == null || !windowSize ? 0 : 100 * handle * Math.min(1, used / windowSize)) + "%");
  const usage = windowSize ? 100 * used / windowSize : 0;
  const percent = Math.round(usage);
  contextMeter.className = used == null ? "" : (usage >= 90 ? "red" : usage >= 75 ? "amber" : "");
  contextMeter.firstChild.textContent = used == null
    ? t("context: — / {size}", { size: windowSize })
    : t("context: {used} / {size} ({percent}%)", { used, size: windowSize, percent });
  contextSlider.setAttribute("aria-valuetext", contextLabel(contextStops[Number(contextSlider.value)] || windowSize));
}
// While dragging, the gauge shows the value under the handle; releasing it sends the value.
contextSlider.addEventListener("input", () => updateContextMeter(contextUsed, contextStops[Number(contextSlider.value)]));
contextSlider.addEventListener("change", async () => {
  const value = contextStops[Number(contextSlider.value)];
  if (value !== contextLength) {
    // The new state reaches every view (the settings use it to start a new session with this context).
    try { await postJson("/context", { contextLength: value }); window.dispatchEvent(new CustomEvent("myharness:state", { detail: await (await backendFetch(api("/bootstrap"))).json() })); return; }
    catch (error) { addDivider(displayError(error)); }
  }
  buildContextSlider(); updateContextMeter(contextUsed);
});

function handleContextEvent(event) {
  if (event.action === "compact_request") {
    printBlock(t("SENT to model — compaction"), JSON.stringify(event.wire_request || event.payload, null, 2), "sent");
  } else if (event.action === "compact_response") {
    printBlock(t("RECEIVED from model — compaction"), JSON.stringify(event.response, null, 2), "received");
  } else {
    addDivider(formatFailure(event.failure, event.reason));
    printBlock(t("CONTEXT — {action}", { action: event.action }), formatFailure(event.failure, event.reason) + (event.summary ? "\n\n" + event.summary : ""));
    if (event.summary) renderChatBubble("assistant", t("[Summary of earlier conversation]") + "\n" + event.summary);
  }
  if (event.memory !== undefined) memoryEl.textContent = event.memory;
  if (event.skill_context) activeSkillContext = event.skill_context;
}

compactBtn.addEventListener("click", async () => {
  setControlsDisabled(true);
  try {
    const response = await backendFetch(api("/compact"), {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({use_memory: memoryCheckbox.checked, session_id: session.id}),
    });
    if (!response.ok) throw responseError(await response.json());
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const {value, done} = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, {stream: true});
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line) handleContextEvent(JSON.parse(line));
      }
      if (done) break;
    }
  } catch (error) {
    handleContextEvent({action: "error", reason: t("Compaction failed:") + "\n" + displayError(error)});
  } finally {
    setControlsDisabled(false);
    activeSkillContext = null;
    refreshExplorer();
  }
});

function renderChatBubble(role, text) {
  const div = document.createElement("div");
  div.className = "msg " + role;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

const SEP = "-".repeat(40);
const modelHeader = (model, count) => SEP + "\n" + t("MODEL") + "\n" + SEP + "\n" + t("Model: {model}  (working context: {count} tokens)", { model, count }) + "\n\n";

// Alternating plain/highlighted pieces keep user input visible in native requests.
function nativeRequestParts(request) {
  const highlighted = [];
  let marker = "@@USER:";
  const original = JSON.stringify(request);
  while (original.includes(marker)) marker = "@" + marker;
  const encoded = JSON.stringify(request, (key, value) => {
    if (value && typeof value === "object" && (value.role === "user" || value.type === "user_input")) {
      const index = highlighted.push(JSON.stringify(value, null, 2)) - 1;
      return marker + index + "@@";
    }
    return value;
  }, 2);
  const parts = encoded.split(new RegExp('"' + marker + '(\\d+)@@"'));
  return parts.map((part, index) => {
    if (!(index % 2)) return part;
    const before = parts[index - 1];
    const indent = before.slice(before.lastIndexOf("\n") + 1).match(/^\s*/)[0];
    return highlighted[Number(part)].replaceAll("\n", "\n" + indent);
  });
}

// body is plain text or alternating plain/highlighted pieces.
function printBlock(title, body, className = "") {
  const span = document.createElement("span");
  span.className = className;
  span.append(SEP + "\n" + title + "\n" + SEP + "\n");
  const parts = Array.isArray(body) ? body : [body];
  parts.forEach((part, index) => {
    if (index % 2 && part) {
      const b = document.createElement("b");
      b.textContent = part;
      span.append(b);
    } else span.append(part);
  });
  span.append("\n\n");
  terminalEl.appendChild(span);
  terminalEl.scrollTop = terminalEl.scrollHeight;
}

function printModelRequest(event, saved) {
  requestView.addRequest(event);
  if (event.wire_request) printBlock(saved ? t('SENT to {provider} (saved)', { provider: event.provider }) : t('SENT to {provider}', { provider: event.provider }), nativeRequestParts(event.wire_request), 'sent');
  else printBlock(saved ? t('SENT to model (saved)') : t('SENT to model'), event.parts, 'sent');
  if (event.prefix_text) printBlock(t('PREFIX REUSE'), event.prefix_text);
}

function replaySessionEvent(event) {
  // Replay is display-only: it never calls the model, tools, approvals, or project endpoints.
  if (event.type === "chat_user") renderChatBubble("user", (event.source === "harness" ? t("[Harness continuation]") + "\n" : "") + (event.content || ""));
  else if (event.type === "request") printModelRequest(event, true);
  else if (event.type === "response") {
    requestView.addResponse(event);
    printBlock(t("RECEIVED from model (saved)"), event.parts, "received");
    if (event.tokens) printBlock(t("TOKENS"), event.tokens);
    if (event.timing_text) printBlock(t("TIMING"), event.timing_text);
    if (event.tokens_in !== undefined) updateContextMeter(event.tokens_in, event.context_length);
  } else if (event.type === "turn_timing") printBlock(t("TURN TIMELINE"), event.timeline_text);
  else if (event.type === "thinking") renderChatBubble("thinking", event.content || "");
  else if (event.type === "chunk") { if (event.content) renderChatBubble("assistant", event.content); }
  else if (event.type === "tool") {
    printToolBlock(event);
    addDivider(t("used tool {name}", { name: event.name }));
    renderPlan(event);
  } else if (event.type === "command") {
    printCommandBlock(event);
  } else if (event.type === "change") {
    printChangeBlock(event);
  } else if (event.type === "action") printActionBlock(event);
  else if (event.type === "mcp") renderMcpEvent(event, false);
  else if (event.type === "mcp_prompt") addDivider(t("used MCP prompt {name} from {server}", { name: event.name, server: event.server }));
  else if (event.type === "context") handleContextEvent(event);
  else if (event.type === "project_instructions") addDivider(event.changed ? t("— project instructions refreshed (changed) —") : t("— project instructions refreshed —"));
  else if (event.type === "reset") addDivider(event.reason === CLEARED ? t("— conversation cleared —") : t("— memory reset —"));
  else if (event.type === "setup_changed") addSetupDivider(event);
  else if (event.type === "guard") renderGuardEvent(event);
  else if (event.type === "stopped") { printBlock(t("STOPPED"), formatFailure(event.failure, event.reason)); addDivider(formatFailure(event.failure, event.reason)); }
}

// A loop-hygiene guard fired in the backend: the reminder it added to the conversation is shown verbatim.
function printActionBlock(event) {
  printBlock(event.approved ? t("ACTION — {name}", { name: event.name }) : t("ACTION — {name} ({outcome})", { name: event.name, outcome: denialLabel(event) }), event.title + "\n\n" + event.detail + (event.approved ? "\n\n" + t("result:") + " " + event.result : ""));
}
// Log blocks shared by the live turn and session replay. Labels are translated; what the harness ran is shown as is.
function toolResultText(event) {
  return /^(error:|unsupported:|unavailable:)/.test(event.result) ? formatFailure(event.failure, event.result) : event.result;
}
function printToolBlock(event) {
  printBlock(t("TOOL — the harness ran {name}", { name: event.name }), t("arguments:") + " " + event.arguments + "\n" + t("result:") + " " + toolResultText(event));
}
function printCommandBlock(event) {
  printBlock(t("COMMAND — {status}", { status: event.approved ? event.status : denialLabel(event) }), "$ " + event.command + (event.approved ? "\n\n" + event.output : ""));
}
function printChangeBlock(event) {
  printBlock(event.approved ? t("FILE CHANGE — {path} (written)", { path: event.path }) : t("FILE CHANGE — {path} ({outcome})", { path: event.path, outcome: denialLabel(event) }), (event.note ? t("note:") + " " + event.note + "\n\n" : "") + event.diff);
}

// update_plan: the model's checklist, shown in the chat. Text only; nothing here is a harness decision.
function renderPlan(event) {
  if (event.name !== "update_plan" || !String(event.result).startsWith("Plan updated")) return;
  const box = element("div", null, "plan");
  box.append(element("div", event.result.split("\n")[0], "plan-title"));
  for (const item of JSON.parse(event.arguments).items) box.append(element("div", ({ pending: "[ ] ", in_progress: "[~] ", done: "[x] " })[item.status] + item.step, "plan-item plan-" + item.status));
  messagesEl.appendChild(box); messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderGuardEvent(event) {
  printBlock(t("GUARD — repeated tool call ({tool} x{count}, {level} reminder added to the conversation)", { tool: event.tool, count: event.count, level: event.level }), event.content);
  addDivider(t("harness reminded the model: repeated {tool}", { tool: event.tool }));
}

// Draws recorded events into the chat and the inspector, one event at a time. Markdown is rendered when a reply is
// complete or a batch ends, so a long streamed reply is not re-rendered for every chunk.
function createReplayer() {
  let assistant = null, assistantText = "", thinking = null, thinkingText = "", dirty = false;
  const flush = () => { if (dirty) renderMarkdown(assistant, assistantText); dirty = false; };
  return {
    flush,
    feed(event) {
      if (event.type === "chunk") {
        if (!assistant) assistant = renderChatBubble("assistant", "");
        assistantText += event.content || ""; dirty = true;
        return;
      }
      if (event.type === "thinking") {
        if (!thinking) thinking = renderChatBubble("thinking", "");
        thinkingText += event.content || ""; thinking.textContent = thinkingText;
        return;
      }
      flush();
      if (event.type === "response") [assistant, assistantText] = completeReply(event, assistant, assistantText);
      replaySessionEvent(event);
      if (typeof event.memory === "string") memoryEl.textContent = event.memory;
      if (["tool", "chat_user", "stopped", "context", "guard"].includes(event.type)) {
        assistant = null; assistantText = ""; thinking = null; thinkingText = "";
      }
    },
  };
}

function replaySession(events = sessionEvents, header = initialTerminal) {
  // The open session is shown from its last /clear on; the step-by-step replay shows everything.
  if (events === sessionEvents) { const last = events.findLastIndex(event => event.type === "reset" && event.reason === CLEARED); if (last >= 0) events = events.slice(last); }
  messagesEl.replaceChildren();
  terminalEl.textContent = header;
  requestView.reset();
  const replayer = createReplayer();
  for (const event of events) replayer.feed(event);
  replayer.flush();
}

function completeReply(event, bubble, text) {
  if (typeof event.content === "string" && event.content !== "" && event.content !== text) {
    if (!bubble) bubble = renderChatBubble("assistant", "");
    text = event.content;
    renderMarkdown(bubble, text);
  }
  return [bubble, text];
}

// Backend diagnostics survive transport and session replay; text is rendered safely.
function formatFailure(failure, fallback) {
  if (globalThis.MyHarnessErrors) return globalThis.MyHarnessErrors.presentFailure(failure, fallback, MyHarnessI18n);
  if (!failure) return fallback;
  return t("Source:") + " " + failure.source + " — " + failure.component + "\n" +
    t("Reason:") + " " + failure.reason + "\n" + t("Next:") + " " + failure.recovery;
}
function responseError(data) {
  const error = new Error(data.error || t("Request failed."));
  error.failure = data.failure;
  return error;
}
function displayError(error) {
  return formatFailure(error.failure, t("The request could not be completed. Check the connection and try again.") + "\n\n" + t("Technical details:") + " " + error.message);
}

// A message sent while a turn runs waits here, in order, and is sent when that turn ends.
// Stop holds the queue back: the messages return to the message box instead of being sent.
const queuedMessages = [];
let turnRunning = false;
let stopRequested = false;

function showQueue() {
  queueNote.hidden = !queuedMessages.length;
  queueNote.textContent = tn("{count} message queued. It is sent when the current answer ends.",
    "{count} messages queued. They are sent one after another when the current answer ends.", queuedMessages.length);
}

// After Stop, queued messages go back into the message box, oldest first, so nothing is sent without the user.
function holdQueue() {
  input.value = [...queuedMessages.splice(0), input.value.trim()].filter(Boolean).join("\n\n");
  fitInput();
  showQueue();
}

// What was typed before, messages and commands alike, comes back with the arrow keys, like a shell history.
// It is a convenience of this browser only: the harness neither reads nor keeps it.
const inputHistory = (() => {
  try { const saved = JSON.parse(localStorage.getItem("inputHistory")); return Array.isArray(saved) ? saved.filter(item => typeof item === "string") : []; }
  catch { return []; }
})();
let historyIndex = -1;  // the entry shown in the box, or -1 while writing a new one
let historyDraft = "";
function rememberInput(text) {
  historyIndex = -1;
  if (inputHistory.at(-1) === text) return;
  inputHistory.push(text);
  if (inputHistory.length > 100) inputHistory.shift();
  try { localStorage.setItem("inputHistory", JSON.stringify(inputHistory)); } catch {}
}
// Up works from the start of the box, Down browses only an unedited entry; elsewhere the arrows move the cursor as usual.
function recallInput(e) {
  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || input.selectionStart !== input.selectionEnd) return;
  const browsing = historyIndex >= 0 && input.value === inputHistory[historyIndex];
  const atStart = input.selectionStart === 0, atEnd = input.selectionStart === input.value.length;
  let index;
  if (e.key === "ArrowUp") {
    if (!atStart && !(browsing && atEnd)) return;
    index = browsing ? historyIndex - 1 : inputHistory.length - 1;
    if (index < 0) return;
    if (!browsing) historyDraft = input.value;
  } else {
    if (!browsing || !(atStart || atEnd)) return;
    index = historyIndex + 1;
  }
  e.preventDefault();
  historyIndex = index < inputHistory.length ? index : -1;
  input.value = historyIndex < 0 ? historyDraft : inputHistory[historyIndex];
  input.setSelectionRange(input.value.length, input.value.length);
  fitInput();
}

async function sendMessage() {
  const text = input.value.trim();
  if (!text) return;
  rememberInput(text);

  input.value = "";
  fitInput();
  if (/^\/model(\s|$)/.test(text)) { await modelCommand(text); return; }
  if (/^\/clear$/.test(text)) { await clearCommand(); return; }
  if (turnRunning) { queuedMessages.push(text); showQueue(); return; }
  if (!(await confirmSetupChanges(text))) return;
  let next = text;
  while (next) {
    await runTurn(next);
    if (stopRequested) { holdQueue(); break; }
    next = queuedMessages.shift();
    showQueue();
  }
}

// "/model name" or "/model name:provider" changes the model from the chat, like the connection menu. It is not sent to the model;
// the backend chooses among the providers added in the menu, and the next message records the change.
async function modelCommand(text) {
  if (!window.MYHARNESS_FETCH) { addDivider(t("— /model works in the Web edition, where providers are added from the model badge. —")); return; }
  try {
    const result = await postJson("/model", { text });
    if (result.current) addDivider(t("— Model: {model}. Write /model name or /model name:provider to change it. —", { model: modelLabel(result.current.provider, result.current.model) }));
    else if (result.connected) {
      // The new state redraws the conversation, so the line goes after it.
      window.dispatchEvent(new CustomEvent("myharness:state", { detail: await (await backendFetch(api("/bootstrap"))).json() }));
      addDivider(t("— Model: {model} —", { model: modelLabel(result.connected.provider, result.connected.model) }));
    } else if (!result.candidates.length) addDivider(t("— No added provider lists a model named “{name}”. Add its provider from the model badge. —", { name: result.query }));
    else {
      const names = result.candidates.slice(0, 10).map(choice => choice.model + ":" + choice.provider).join(", ") + (result.candidates.length > 10 ? ", …" : "");
      addDivider(t("— Several models match “{name}”: {models}. Write more of the name, or add :provider. —", { name: result.query, models: names }));
    }
  } catch (error) { addDivider(displayError(error)); }
}

function currentChoices() {
  return { prompt: promptSelect.value, agent: agentSelect.value, tools: toolCheckboxes.filter(c => c.checked).map(c => c.value), toolsOn: toolsCheckbox.checked,
    memory: memoryCheckbox.checked, approval: askApprovalCheckbox.checked, goals: goalsCheckbox.checked, projectFile: projectFileCheckbox.checked };
}

// What the next message is sent with. The backend compares it with the previous message's setup.
function turnSettings() {
  return {
    session_id: session.id,
    use_memory: memoryCheckbox.checked,
    ask_approval: askApprovalCheckbox.checked,
    goals: goalsCheckbox.checked,
    project_file: projectFileCheckbox.checked,
    agent: agentSelect.value,
    prompt: promptSelect.value,
    tools: toolsCheckbox.checked ? toolCheckboxes.filter((c) => c.checked).map((c) => c.value) : [],
  };
}

// The model, system prompt, agent, tools, skills and budgets may change in the middle of a conversation.
// The backend lists what changed since the previous message; the user acknowledges it once, before sending.
const confirmSetup = document.getElementById("confirm-setup");
const setupList = document.getElementById("setup-changes");
function setupChangeLines(changes) {
  const name = value => value || t("none");
  const tokens = value => value === undefined ? t("default") : Number(value);  // i18n formats numbers for the interface language
  const lines = [];
  for (const change of changes) {
    if (change.what === "model") {
      lines.push(t("Model: {from} → {to}. The whole conversation is sent again to the new model: a model keeps no memory between requests, and the prompt cache starts empty.", { from: modelLabel(change.from.provider, change.from.model), to: modelLabel(change.to.provider, change.to.model) }));
      if (change.converted) lines.push(tn("{count} earlier answer is sent without the parts only the previous provider understands, such as its encrypted reasoning.", "{count} earlier answers are sent without the parts only the previous provider understands, such as their encrypted reasoning.", change.converted));
    } else if (change.what === "context") {
      if (change.from !== change.to) lines.push(t("Working context: {from} → {to} tokens.", { from: tokens(change.from), to: tokens(change.to) }));
      if (change.from_output !== change.to_output) lines.push(t("Maximum output: {from} → {to} tokens.", { from: tokens(change.from_output), to: tokens(change.to_output) }));
      if (change.effect === "trim") lines.push(t("The last request used {count} tokens, over 75% of the new working context: old tool output will be trimmed from memory.", { count: tokens(change.tokens) }));
      if (change.effect === "compact") lines.push(t("The last request used {count} tokens, over 90% of the new working context: the harness will try to compact the conversation into a summary.", { count: tokens(change.tokens) }));
    } else if (change.what === "prompt") lines.push(t("System prompt: {from} → {to}. Earlier answers followed the old instructions; contradictory instructions can confuse the model.", { from: name(change.from), to: name(change.to) }));
    else if (change.what === "agent") lines.push(t("Agent: {from} → {to}. The new agent's instructions replace the previous ones in the system message.", { from: name(change.from), to: name(change.to) }));
    else if (change.what === "tools") {
      if (change.off.length) lines.push(t("Tools turned off: {names}. The model no longer receives their definitions; earlier calls stay in memory.", { names: change.off.join(", ") }));
      if (change.on.length) lines.push(t("Tools turned on: {names}.", { names: change.on.join(", ") }));
    } else if (change.what === "project_file") lines.push(change.to ? t("Project file turned on: the project instructions (AGENTS.md) are sent again in the system message.") : t("Project file turned off: the project instructions (AGENTS.md) are no longer sent in the system message."));
    else if (change.what === "thinking") lines.push(tn("The thinking of {count} earlier answer is no longer sent: providers tie thinking to the model, system prompt and tools it was produced with.", "The thinking of {count} earlier answers is no longer sent: providers tie thinking to the model, system prompt and tools it was produced with.", change.replies));
    else lines.push(change.to ? t("Skills turned on: the skill list and the use_skill tool are sent again.") : t("Skills turned off: the skill list and the use_skill tool are no longer sent."));
  }
  return lines;
}
// The change applies to the message it was sent with, so its lines go just before that message.
function addSetupDivider(event, message) {
  for (const line of setupChangeLines(event.changes || [])) {
    addDivider("— " + line + " —");
    if (message) message.before(messagesEl.lastElementChild);
  }
}
async function confirmSetupChanges(text) {
  if (!memoryCheckbox.checked) return true;
  let changes = [];
  try { changes = (await postJson("/chat/preview", turnSettings())).changes; }
  catch { return true; }  // the message itself reports any backend problem
  if (!changes.length) return true;
  setupList.replaceChildren(...setupChangeLines(changes).map(line => { const item = document.createElement("li"); item.textContent = line; return item; }));
  confirmSetup.hidden = false;
  document.getElementById("setup-send").focus();
  const answer = await new Promise(resolve => {
    document.getElementById("setup-send").onclick = () => resolve(true);
    document.getElementById("setup-cancel").onclick = () => resolve(false);
  });
  confirmSetup.hidden = true;
  if (!answer) { input.value = text; fitInput(); input.focus(); }
  return answer;
}

async function runTurn(text) {
  turnRunning = true;
  stopRequested = false;
  setControlsDisabled(true);

  const userBubble = renderChatBubble("user", text);

  try {
    const resp = await backendFetch(api("/chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...turnSettings(), message: text }),
    });

    if (!resp.ok) throw responseError(await resp.json());
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let assistantDiv = null;  // created on the first text chunk, after any tool notes
    let replyText = "";
    let thinkingDiv = null;
    let thinkingText = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;

        const event = JSON.parse(line);
        if (event.skill_context) {
          activeSkillContext = event.skill_context;
          if (exploreView.value === "skills" && skillsExplorerData) {
            renderSkills(skillsExplorerData, activeSkillContext);
          }
        }

        if (event.type === "context") {
          handleContextEvent(event);
        } else if (event.type === "request") {
          printModelRequest(event, false);
          memoryEl.textContent = event.memory;
        } else if (event.type === "setup_changed") {
          addSetupDivider(event, userBubble);
        } else if (event.type === "skill") {
          addDivider(t("— skill loaded: {name} —", { name: event.name }));
        } else if (event.type === "thinking") {
          if (!thinkingDiv) thinkingDiv = renderChatBubble("thinking", "");
          thinkingText += event.content;
          thinkingDiv.textContent = thinkingText;
          messagesEl.scrollTop = messagesEl.scrollHeight;
        } else if (event.type === "chunk") {
          if (!event.content) continue;
          if (!assistantDiv) assistantDiv = renderChatBubble("assistant", "");
          replyText += event.content;
          renderMarkdown(assistantDiv, replyText);
          messagesEl.scrollTop = messagesEl.scrollHeight;
        } else if (event.type === "response") {
          [assistantDiv, replyText] = completeReply(event, assistantDiv, replyText);
          updateContextMeter(event.tokens_in, event.context_length);
          requestView.addResponse(event);
          printBlock(t("RECEIVED from model"), event.parts, "received");
          printBlock(t("TOKENS"), event.tokens);
          if (event.timing_text) printBlock(t("TIMING"), event.timing_text);
          memoryEl.textContent = event.memory;
        } else if (event.type === "turn_timing") {
          printBlock(t("TURN TIMELINE"), event.timeline_text);
        } else if (event.type === "tool") {
          printToolBlock(event);
          memoryEl.textContent = event.memory;
          addDivider(t("used tool {name}", { name: event.name }));
          renderPlan(event);
          // text after a tool run goes in new bubbles, below the tool note
          assistantDiv = null;
          replyText = "";
          thinkingDiv = null;
          thinkingText = "";
        } else if (event.type === "approval" && event.server !== undefined) {
          changeBox = renderChangeBox(t("MCP tool {tool} on server '{server}' wants to run with these arguments:", { tool: event.tool, server: event.server }),
                                      event.arguments, mcpHints(event.annotations));
          addApprovalButtons(changeBox, event.id);
        } else if (event.type === "mcp") {
          renderMcpEvent(event, true);
        } else if (event.type === "mcp_prompt") {
          addDivider(t("used MCP prompt {name} from {server}", { name: event.name, server: event.server }));
        } else if (event.type === "approval" && event.title !== undefined) {
          changeBox = renderChangeBox(event.title, event.detail);
          addApprovalButtons(changeBox, event.id);
        } else if (event.type === "action") {
          if (!changeBox) changeBox = renderChangeBox(event.title, event.detail);
          const failed = event.approved && event.result.startsWith("error:");
          setChangeStatus(changeBox, event.approved && !failed, event.result, failed ? event.result : denialLabel(event));
          changeBox = null;
          printActionBlock(event);
        } else if (event.type === "approval") {
          changeBox = event.command !== undefined
            ? renderChangeBox(t("run_command wants to run, in {folder}:", { folder: projectInput.value }),
                              "$ " + event.command)
            : renderChangeBox(t("{tool} wants to change {path}", { tool: event.name, path: event.path }), event.diff,
                              event.note);
          addApprovalButtons(changeBox, event.id);
        } else if (event.type === "command") {
          if (!changeBox) changeBox = renderChangeBox(t("run_command ran:"), "$ " + event.command);
          if (event.approved) {
            const out = document.createElement("pre");
            out.className = "command-output";
            out.textContent = event.output || t("(no output)");
            changeBox.querySelector(".change-actions").before(out);
          }
          setChangeStatus(changeBox, event.approved, event.status, denialLabel(event));
          changeBox = null;
          printCommandBlock(event);
        } else if (event.type === "change") {
          if (!changeBox) changeBox = renderChangeBox(event.path, event.diff, event.note);
          setChangeStatus(changeBox, event.approved, t("written"), denialLabel(event));
          changeBox = null;
          printChangeBlock(event);
        } else if (event.type === "guard") {
          renderGuardEvent(event);
          memoryEl.textContent = event.memory;
        } else if (event.type === "stopped") {
          printBlock(t("STOPPED"), formatFailure(event.failure, event.reason));
          addDivider(formatFailure(event.failure, event.reason));
          if (event.memory) memoryEl.textContent = event.memory;
        }
      }
    }

  } catch (error) {
    printBlock(t("STOPPED"), t("Chat request failed:") + "\n" + displayError(error));
    addDivider(t("Chat request failed:") + "\n" + displayError(error));
  } finally {
    turnRunning = false;
    setControlsDisabled(false);
    activeSkillContext = null;
    refreshExplorer();
    input.focus();
  }
}

let changeBox = null;  // the diff box of the file change being handled

const chatPane = document.getElementById("chat-pane");
const inspectorEl = document.getElementById("inspector");

// both apply a size in % (clamped) and return what they applied
function setChatWidth(percent) {
  percent = Math.min(80, Math.max(20, percent));
  chatPane.style.flexBasis = percent + "%";
  return percent;
}


// a draggable divider; its position is remembered in this browser
function setupDivider(handle, storageKey, apply, percentFromPointer) {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) apply(Number(saved));
  } catch {}
  let value = null;
  handle.addEventListener("pointerdown", (e) => {
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
  });
  handle.addEventListener("pointermove", (e) => {
    if (handle.hasPointerCapture(e.pointerId)) value = apply(percentFromPointer(e));
  });
  handle.addEventListener("pointerup", () => {
    handle.classList.remove("dragging");
    if (value === null) return;
    try { localStorage.setItem(storageKey, value); } catch {}
  });
}

setupDivider(document.getElementById("splitter"), "chatWidth", setChatWidth, (e) => {
  const panes = document.getElementById("panes").getBoundingClientRect();
  return 100 * (e.clientX - panes.left) / panes.width;
});

const exploreView = document.getElementById("explore-view");
const exploreEl = document.getElementById("explore");
const exploreNote = document.getElementById("explore-note");
const mcpReloadBtn = document.getElementById("mcp-reload");
mcpReloadBtn.addEventListener("click", reloadMcp);
const mcpConfigEditor = document.getElementById("mcp-config-editor");
const mcpConfigText = document.getElementById("mcp-config-text");
const mcpServerDetails = document.getElementById("mcp-server-details");
const mcpServerStatus = document.getElementById("mcp-server-status");
document.getElementById("mcp-config-save").addEventListener("click", async () => {
  const message = document.getElementById("mcp-config-message");
  try {
    const config = JSON.parse(mcpConfigText.value);
    const response = await backendFetch(api("/mcp/config"), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config }) });
    const data = await response.json();
    if (!response.ok) throw responseError(data);
    message.textContent = t("Saved and reconnected.");
    const boot = await backendFetch(api("/bootstrap")); initialize(await boot.json());
  } catch (error) { message.textContent = t("Save failed:") + " " + displayError(error); }
});
const mcpFindBtn = document.getElementById("mcp-find");
const registryDialog = document.getElementById("mcp-registry");
mcpFindBtn.addEventListener("click", () => { registryDialog.showModal(); if (!registryCursor) searchRegistry(false); });
document.getElementById("mcp-registry-form").addEventListener("submit", (event) => { event.preventDefault(); searchRegistry(false); });
document.getElementById("mcp-registry-source").addEventListener("change", () => searchRegistry(false));
document.getElementById("mcp-registry-close").addEventListener("click", () => registryDialog.close());
document.getElementById("mcp-registry-more").addEventListener("click", () => searchRegistry(true));

const EXPLORE_NOTES = {
  memory: t("The messages the harness keeps and re-sends with every request. The model keeps nothing itself. Tool calls and results are stored too; the system message is not. The model's thinking is kept only while a tool loop runs (Ollama) and is dropped when the turn ends."),
  system: t("The library prompt chosen at the top. It's the first part of the system message, at the very start of every request."),
  agent: t("The agent's instructions, added after the system prompt in the same system message. Its tools line presets the tool checkboxes."),
  project: t("AGENTS.md from the project folder root, added after the agent and before the skills. Read again for every model call: edits and project-folder changes apply immediately, even in the middle of a conversation. Only AGENTS.md is used."),
  mcp: t("MCP servers from the backend's configuration file. The harness connects to each, detects its protocol era (modern 2026-07-28 or a legacy initialize handshake), and turns what it reports into tools, instructions, resources and prompts. Use a prompt by typing /mcp__server__prompt followed by its arguments. The wire log shows the JSON-RPC messages."),
  tools: t("The checked tools, exactly as the harness sends them: a separate 'tools' field of the request, next to 'messages'. The model's template then turns them into text inside the system part; see 'final prompt'."),
  skills: t("Green = text present in the harness context: names/descriptions in the system message, instruction lines in retained messages or the active turn. Updates as skills load via use_skill, /name or read_file; clears when that text leaves memory. Ollama may truncate overflowing requests without reporting which text remains. Skills are skills/<name>/SKILL.md files, in myharness or in the project folder."),
  template: t("Comes with the model, from Ollama (/api/show). The template is the program that turns the system message, the tools and the conversation into the single text the model reads. The parameters are the model's default settings. The KV cache estimate shows how much memory the harness's working context reserves for this model."),
  final: t("The exact text the model reads for the next request: the system message, project instructions, tools and conversation, put together by the model's own template. Ollama builds it when asked, without generating an answer; other model services do not show theirs. Highlighted: special tokens and structural tags."),
};

function currentTools() {
  return toolsCheckbox.checked ? toolCheckboxes.filter((c) => c.checked).map((c) => c.value) : [];
}

function showHighlighted(text) {
  // special tokens like <|im_start|> and structural tags in color; everything else as text
  exploreEl.replaceChildren();
  const pattern = /<\|[a-z_]+\|>|<(?:start_of_turn|end_of_turn|bos)>|<\/?(?:tools|tool_call|tool_response|think)>|\/think/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    exploreEl.append(text.slice(last, match.index));
    const span = document.createElement("span");
    span.className = "token";
    span.textContent = match[0];
    exploreEl.append(span);
    last = match.index + match[0].length;
  }
  exploreEl.append(text.slice(last));
}

let activeSkillContext = null;
let skillsExplorerData = null;

function renderSkills(data, context) {
  exploreEl.replaceChildren();
  function append(text, loaded, title) {
    const span = document.createElement("span");
    span.textContent = text;
    if (loaded) span.className = "skill-loaded";
    if (title) span.title = title;
    exploreEl.append(span);
  }
  if (!data.skills.length) {
    exploreEl.textContent = data.skills_listed
      ? t("(no skills: add skills/<name>/SKILL.md files)")
      : t("(no skills sent: use_skill is unchecked)");
    exploreNote.textContent = EXPLORE_NOTES.skills;
    return;
  }
  const listCost = Math.round(data.skills_section.length / 4);
  const fullCost = Math.round(data.skills.reduce((n, s) => n + s.body.length, 0) / 4);
  exploreNote.textContent = EXPLORE_NOTES.skills + "  " + t("(list ~{list} tokens on every request; all full skills ~{full} tokens)", { list: listCost, full: fullCost });
  append(t("SENT ON EVERY REQUEST (in the system message)") + "\n\n");
  const firstEntry = data.skills_section.indexOf("\n- ");
  append(data.skills_section.slice(0, firstEntry),
    data.skills.some(s => context[s.name]?.listed));
  for (const s of data.skills) {
    append("\n- " + s.name + ": " + s.description, context[s.name]?.listed,
      t("Green when this name and description are in the system message."));
  }
  append("\n\n\n" + t("LOADED ONLY WHEN USED") + "\n");
  for (const s of data.skills) {
    const state = context[s.name] || {};
    append("\n" + "-".repeat(40) + "\n" + s.name + " (" + sourceLabel(s.source) + ")\n" +
      "-".repeat(40) + "\n", state.body_loaded,
      t("Green when all of these instructions are present in the harness context."));
    const loadedLines = new Set(state.loaded_lines || []);
    s.body.split("\n").forEach((line, i) => {
      append(line + "\n", state.body_loaded || loadedLines.has(i),
        t("Green when this instruction line is present in the harness context."));
    });
  }
}

function mcpText(mcp) {
  if (!mcp.supported) return t("MCP is unavailable:") + " " + mcp.reason;
  const lines = [t("Configuration:") + " " + mcp.source];
  if (mcp.error) lines.push(t("Configuration error:") + " " + formatFailure(undefined, mcp.error));
  if (!mcp.servers.length) lines.push("", t("(no MCP servers configured)"));
  for (const server of mcp.servers) lines.push("", ...mcpServerLines(server));
  return lines.join("\n");
}

function mcpServerLines(server) {
  const lines = ["== " + server.name + " — " + server.status + (server.transport ? " (" + server.transport + ")" : "")];
  if (server.error) lines.push(t("error:") + " " + formatFailure(undefined, server.error));
  if (server.era) lines.push(t("protocol:") + " " + server.protocol_version + " (" + server.era + ": " + (server.era === "modern" ? t("server/discover, metadata on every request") : t("initialize handshake")) + ")");
  if (server.server_info) lines.push(t("server:") + " " + JSON.stringify(server.server_info) + " " + t("(self-reported)"));
  if (server.instructions) lines.push(t("instructions (added to the system message when its tools are checked):"), "  " + server.instructions.replaceAll("\n", "\n  "));
  for (const tool of server.tools) lines.push(t("tool") + " " + tool.qualified + ": " + tool.description + (tool.annotations ? "  " + t("hints") + " " + JSON.stringify(tool.annotations) : ""));
  if (server.resources) lines.push(t("resources:") + " " + server.resources + " " + t("(read with list_mcp_resources / read_mcp_resource)"));
  for (const prompt of server.prompts) lines.push(t("prompt") + " /" + prompt.qualified + " " + prompt.arguments.map(arg => arg.required ? "<" + arg.name + ">" : "[" + arg.name + "]").join(" ") + (prompt.description ? ": " + prompt.description : ""));
  for (const warning of server.warnings) lines.push(t("warning:") + " " + warning);
  if (server.stderr.length) lines.push(t("stderr (last lines):"), ...server.stderr.map(line => "  " + line));
  if (server.log.length) lines.push(t("wire log:"), ...server.log.map(entry => "  " + entry.direction.padEnd(8) + " " + entry.text));
  return lines;
}

// The registry browser only displays backend results; registry text is never inserted as HTML.
let registryCursor = "";
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function renderRegistryOption(option) {
  const row = element("div", null, "registry-option");
  row.append(element("span", option.label));
  const output = element("pre"); output.hidden = true;
  if (option.preview) {
    const authLabel = element("label", t("Authorization header (optional)") + " ");
    const auth = element("input"); auth.type = "password"; auth.autocomplete = "off";
    auth.placeholder = "Bearer …";
    auth.title = authLabel.title = t("Full Authorization header sent only for this tool preview, for example Bearer <token>. Cleared after sending; it is not saved as server configuration.");
    authLabel.append(auth);
    row.append(authLabel);
    row.append(element("div", t("For servers requiring authentication, enter the full header value. Used for this preview only; cleared after sending. OAuth sign-in is unavailable."), "registry-note"));
    const preview = element("button", t("Preview tools"));
    preview.type = "button";
    preview.title = t("Connect once to {url}, list its tools, prompts and resources, then disconnect. No tool is called.", { url: option.preview.url });
    preview.addEventListener("click", async () => {
      preview.disabled = true; output.hidden = false; output.textContent = t("connecting…");
      try {
        const body = JSON.stringify({ ...option.preview, ...(auth.value.trim() ? { headers: { Authorization: auth.value.trim() } } : {}) });
        auth.value = "";
        const response = await backendFetch(api("/mcp/preview"), { method: "POST", headers: { "Content-Type": "application/json" }, body });
        const data = await response.json();
        if (!response.ok) throw responseError(data);
        output.textContent = mcpServerLines(data).join("\n");
      } catch (error) { output.textContent = t("Preview failed:") + " " + displayError(error); }
      finally { auth.value = ""; preview.disabled = false; }
    });
    row.append(preview);
  }
  const config = element("button", option.config ? t("Show configuration") : t("How to add"));
  config.type = "button";
  config.title = t("Show the generated server configuration and setup notes. For supported entries, edit the JSON and credentials before adding the server to the harness.");
  const copy = element("button", t("Copy")); copy.type = "button"; copy.hidden = true;
  copy.title = t("Copy the generated configuration snippet to the clipboard. Edits in the configuration field below are saved only with Add to harness.");
  const snippet = option.config ? JSON.stringify(option.config, null, 2) : "";
  config.addEventListener("click", () => {
    output.hidden = false;
    output.textContent = (snippet ? snippet + "\n\n" : "") + option.notes.map(note => "• " + note).join("\n");
    copy.hidden = !snippet;
  });
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(snippet); copy.textContent = t("Copied"); }
    catch { copy.textContent = t("Select the text to copy"); }
  });
  const editor = element("textarea"); editor.hidden = true; editor.value = snippet;
  editor.title = t("JSON entries to add to or replace in the harness MCP configuration. Replace placeholders with values or Node environment references such as ${TOKEN}. Same-named server entries are replaced; other servers are preserved.");
  editor.setAttribute("aria-label", t("MCP configuration to add")); editor.rows = 10;
  editor.style.width = "100%";
  const tokenLabel = element("label", t("Authorization header to save (optional)") + " "); tokenLabel.hidden = true;
  const token = element("input"); token.type = "password"; token.autocomplete = "off"; token.placeholder = "Bearer …";
  token.title = tokenLabel.title = t("Full Authorization header to apply to the entries being added, for example Bearer <token>. Node saves it in the MCP config file; browser headers remain in memory. The field clears after sending.");
  tokenLabel.append(token);
  const saveNote = element("div", t("Edit placeholders above or enter the full Authorization header below if needed. Node saves credentials in the MCP config file; the browser keeps headers in memory only. Adding a package starts its command."), "registry-note"); saveNote.hidden = true;
  const add = element("button", t("Add to harness")); add.type = "button"; add.hidden = true;
  add.title = t("Save this entry in the harness MCP configuration and reload servers. Package entries start their configured command.");
  config.addEventListener("click", () => { add.hidden = editor.hidden = tokenLabel.hidden = saveNote.hidden = !option.config; });
  add.addEventListener("click", async () => {
    add.disabled = true;
    try {
      const configuration = JSON.parse(editor.value);
      if (token.value.trim()) for (const server of Object.values(configuration.mcpServers)) server.headers = { ...server.headers, Authorization: token.value.trim() };
      const body = JSON.stringify(configuration);
      token.value = "";
      const response = await backendFetch(api("/mcp/add"), { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const data = await response.json();
      if (!response.ok) throw responseError(data);
      output.textContent = t("Saved to {source}", { source: data.source }) + "\n\n" + mcpText(data);
      const boot = await backendFetch(api("/bootstrap"));
      initialize(await boot.json());
      add.textContent = t("Added");
    } catch (error) { output.textContent = t("Could not add MCP server:") + " " + displayError(error); add.disabled = false; }
  });
  row.append(config, copy, output, editor, saveNote, tokenLabel, add);
  return row;
}
function renderRegistryServer(server) {
  const card = element("div", null, "registry-server");
  card.append(element("h3", server.title + (server.version ? " " + server.version : "") + (server.status !== "active" ? " (" + server.status + ")" : "")));
  card.append(element("div", server.name + (server.repository ? " · " + server.repository : server.website ? " · " + server.website : ""), "registry-name"));
  if (server.description) card.append(element("div", server.description));
  if (!server.options.length) card.append(element("div", t("No remote URL or package is listed."), "registry-option"));
  for (const option of server.options) card.append(renderRegistryOption(option));
  return card;
}
async function searchRegistry(more) {
  const results = document.getElementById("mcp-registry-results"), moreBtn = document.getElementById("mcp-registry-more");
  if (!more) { results.replaceChildren(element("div", t("searching…"))); registryCursor = ""; }
  moreBtn.hidden = true;
  const query = new URLSearchParams({ search: document.getElementById("mcp-registry-search").value.trim(), source: document.getElementById("mcp-registry-source").value });
  if (more && registryCursor) query.set("cursor", registryCursor);
  try {
    const response = await backendFetch(api("/mcp/registry?" + query));
    const data = await response.json();
    if (!response.ok) throw responseError(data);
    if (!more) results.replaceChildren();
    for (const server of data.servers) results.append(renderRegistryServer(server));
    if (!results.children.length) results.append(element("div", t("No servers found.")));
    registryCursor = data.nextCursor; moreBtn.hidden = !registryCursor;
  } catch (error) { results.replaceChildren(element("div", t("Registry search failed:") + " " + displayError(error))); }
}

async function reloadMcp() {
  mcpReloadBtn.disabled = true;
  try {
    const response = await backendFetch(api("/mcp/reload"), { method: "POST" });
    if (!response.ok) throw responseError(await response.json());
    const boot = await backendFetch(api("/bootstrap"));
    initialize(await boot.json());
  } catch (error) {
    exploreNote.textContent = t("Reload failed:") + " " + displayError(error);
  } finally { mcpReloadBtn.disabled = false; }
}

async function refreshExplorer() {
  if (!initialized) return;
  const view = exploreView.value;
  const showMemory = view === "memory";
  const showMcp = view === "mcp";
  inspectorEl.classList.toggle("mcp-view", showMcp);
  mcpConfigEditor.hidden = view !== "mcp";
  mcpServerDetails.hidden = !showMcp;
  mcpReloadBtn.hidden = mcpFindBtn.hidden = view !== "mcp";
  document.getElementById('tokenization').hidden = view !== 'tokens';
  document.getElementById('vocabulary').hidden = view !== 'vocabulary';
  document.getElementById('internals-pane').hidden = view !== 'log';
  document.getElementById('request-view').hidden = view !== 'request';
  if (view === 'request') { memoryEl.hidden = true; exploreEl.hidden = true; exploreNote.textContent = ''; return; }
  if (view === 'log') { memoryEl.hidden = true; exploreEl.hidden = true; exploreNote.textContent = ''; return; }
  if (view === 'vocabulary') {
    memoryEl.hidden = true; exploreEl.hidden = true;
    exploreNote.textContent = t('Every token the selected model can read or write, in ID order. Search for a word to see whether it is one token or several.');
    await vocabularyViewer.refresh(); return;
  }
  if (view === 'tokens') {
    memoryEl.hidden = true; exploreEl.hidden = true;
    exploreNote.textContent = t('Inspect the saved request for a specific model call. Source, coverage and limitations appear below.');
    await tokenViewer.refresh(session.id); return;
  }
  memoryEl.hidden = !showMemory;
  exploreEl.hidden = showMemory || showMcp;
  let note = EXPLORE_NOTES[view];
  if (showMemory) {
    exploreNote.textContent = note;
    return;
  }
  exploreNote.textContent = note;
  if (showMcp) {
    mcpServerStatus.textContent = t("Loading MCP server status…");
    document.getElementById("mcp-config-source").textContent = t("Loading configuration…");
    await Promise.all([
      (async () => {
        try {
          const response = await backendFetch(api("/mcp"));
          const status = await response.json();
          if (!response.ok) throw responseError(status);
          mcpServerStatus.textContent = mcpText(status);
        } catch (error) { mcpServerStatus.textContent = t("Could not read MCP server status:") + " " + displayError(error); }
      })(),
      (async () => {
        try {
          const response = await backendFetch(api("/mcp/config"));
          const configuration = await response.json();
          if (!response.ok) throw responseError(configuration);
          document.getElementById("mcp-config-source").textContent = t("Editable source:") + " " + configuration.source;
          mcpConfigText.value = JSON.stringify(configuration.config, null, 2);
          document.getElementById("mcp-config-save").disabled = !configuration.editable;
          document.getElementById("mcp-config-message").textContent = configuration.editable ? "" : t("This runtime does not support editing MCP configuration.");
        } catch (error) { document.getElementById("mcp-config-source").textContent = t("Could not read configuration:") + " " + displayError(error); }
      })(),
    ]);
    return;
  }
  let data;
  try {
    const resp = await backendFetch(api("/explore"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        use_memory: memoryCheckbox.checked,
        goals: goalsCheckbox.checked,
        project_file: projectFileCheckbox.checked,
        agent: agentSelect.value,
        prompt: promptSelect.value,
        tools: currentTools(),
        describe_model: view === "template",
        render_prompt: view === "final",
      }),
    });
    data = await resp.json();
    if (!resp.ok) throw responseError(data);
  } catch (error) {
    if (exploreView.value === view) {
      exploreEl.textContent = t("Could not load this explorer view.") + " " + displayError(error);
      exploreNote.textContent = note;
    }
    return;
  }
  if (exploreView.value !== view) return;  // the user switched views meanwhile
  const warnings = (data.warnings || []).map(reason => formatFailure(undefined, reason)).join(" ");
  note += " " + warnings;
  let text;
  if (view === "system") {
    text = data.prompt_name ? data.system_prompt : t("(no system prompt selected)");
  } else if (view === "agent") {
    text = data.agent
      ? t("agent:") + " " + data.agent_name + " (" + sourceLabel(data.agent.source) + ")\n" + t("tools:") + " " +
        (data.agent.tools.join(", ") || t("(none)")) + "\n\n" + data.agent.prompt
      : t("(no agent selected)");
  } else if (view === "project") {
    text = data.project_instructions
      ? data.project_instructions[0] + "\n\n" + data.project_instructions[1]
      : t("none: create AGENTS.md in the project folder");
    if (data.project_instructions && data.project_file === false) text = t("(Project file is switched off: this file is not sent to the model)") + "\n\n" + text;
  } else if (view === "tools") {
    text = data.tools === "[]" ? t("(no tools checked: the request has no 'tools' field)") : data.tools;
  } else if (view === "skills") {
    skillsExplorerData = data;
    renderSkills(data, activeSkillContext || data.skill_context);
    exploreNote.textContent += " " + warnings;
    return;
  } else if (view === "template") {
    text = t("TEMPLATE") + "\n\n" + data.template + "\n\n" + t("PARAMETERS") + "\n\n" + data.parameters +
      (data.kv_text ? "\n\n" + t("KV CACHE (estimate)") + "\n\n" + data.kv_text : "");
  } else {
    // Without a text, the harness gives the reason (final_reason) instead.
    text = data.final_reason ? formatFailure(undefined, data.final_reason) : data.final;
  }
  if (view !== "template" && view !== "skills" && !data.final_reason) {
    note += "  " + t("(~{count} tokens)", { count: Math.round(text.length / 4) });
  }
  exploreNote.textContent = note;
  if (view === "final" && !data.final_reason) showHighlighted(text);
  else exploreEl.textContent = text;
}

exploreView.addEventListener("change", refreshExplorer);
// Inspector tabs: a skin over the view select, so the chosen view lives in one place.
const inspectorTabs = [...document.querySelectorAll('#inspector [role="tab"]')];
function syncInspectorTabs() {
  for (const tab of inspectorTabs) {
    const on = tab.dataset.view === exploreView.value;
    tab.setAttribute("aria-selected", String(on)); tab.tabIndex = on ? 0 : -1;
  }
}
function chooseInspectorView(view) { exploreView.value = view; exploreView.dispatchEvent(new Event("change")); }
inspectorTabs.forEach((tab, i) => {
  tab.addEventListener("click", () => chooseInspectorView(tab.dataset.view));
  tab.addEventListener("keydown", (e) => {
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? inspectorTabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    const target = inspectorTabs[(next + inspectorTabs.length) % inspectorTabs.length];
    chooseInspectorView(target.dataset.view); target.focus();
  });
});
exploreView.addEventListener("change", syncInspectorTabs);
syncInspectorTabs();
// deferred, so it runs after the other change handlers (choosing an agent ticks its tools)
for (const el of [promptSelect, agentSelect, toolsCheckbox, memoryCheckbox, projectFileCheckbox, ...toolCheckboxes]) {
  el.addEventListener("change", () => setTimeout(refreshExplorer));
}

function renderMarkdown(div, text) {
  div.classList.add("markdown");
  div.innerHTML = DOMPurify.sanitize(marked.parse(text));
}

// MCP annotations come from the server; they describe the tool but are not verified.
function mcpHints(annotations) {
  if (!annotations || typeof annotations !== "object") return "";
  const hints = Object.entries(annotations).map(([key, value]) => key + "=" + JSON.stringify(value)).join(", ");
  return hints ? t("server hints, not verified by the harness:") + " " + hints : "";
}

function renderMcpEvent(event, live) {
  const label = event.server + "/" + event.tool;
  if (live) {
    if (!changeBox) changeBox = renderChangeBox(t("MCP tool {name}:", { name: label }), event.arguments);
    if (event.approved) {
      const out = document.createElement("pre");
      out.className = "command-output";
      out.textContent = event.result || t("(no content)");
      changeBox.querySelector(".change-actions").before(out);
    }
    setChangeStatus(changeBox, event.approved, event.is_error ? t("ran: the server reported an error") : t("ran"), denialLabel(event));
    changeBox = null;
  }
  const wire = event.request ? "\n\n" + t("JSON-RPC request:") + "\n" + JSON.stringify(event.request, null, 2) + "\n\n" + t("JSON-RPC response:") + "\n" + JSON.stringify(event.response, null, 2) : "";
  printBlock(event.approved ? t("MCP — {name} over {transport}, protocol {version}", { name: label, transport: event.transport, version: event.protocol_version }) : t("MCP — {name} ({outcome})", { name: label, outcome: denialLabel(event) }),
             t("arguments:") + " " + event.arguments + (event.approved ? "\n" + t("result:") + " " + toolResultText(event) + wire : ""));
}

function renderChangeBox(title, diff, note) {
  const box = document.createElement("div");
  box.className = "change";
  const titleEl = document.createElement("div");
  titleEl.className = "change-title";
  titleEl.textContent = title;
  if (note) {
    const noteEl = document.createElement("div");
    noteEl.className = "change-note";
    noteEl.textContent = t("Note: {note}.", { note });
    titleEl.appendChild(noteEl);
  }
  const pre = document.createElement("pre");
  for (const line of diff.split("\n")) {
    const span = document.createElement("span");
    if (line.startsWith("@@")) span.className = "diff-hunk";
    else if (line.startsWith("+") && !line.startsWith("+++")) span.className = "diff-add";
    else if (line.startsWith("-") && !line.startsWith("---")) span.className = "diff-del";
    span.textContent = line + "\n";
    pre.appendChild(span);
  }
  const actions = document.createElement("div");
  actions.className = "change-actions";
  box.append(titleEl, pre, actions);
  messagesEl.appendChild(box);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return box;
}

function addApprovalButtons(box, id) {
  showPane("chat");  // an approval waits in the chat: never leave it hidden behind the inspector
  const actions = box.querySelector(".change-actions");
  const deny = document.createElement("button");
  deny.title = t("Reject this proposed action. The harness sends the denial to the model without executing the effect.");
  deny.textContent = t("Deny");
  const approve = document.createElement("button");
  approve.title = t("Allow this proposed action once. Later effects still require their own approval.");
  approve.textContent = t("Approve");
  approve.className = "approve";
  for (const [button, approved] of [[deny, false], [approve, true]]) {
    button.addEventListener("click", () => {
      deny.disabled = approve.disabled = true;
      backendFetch(api("/approve"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, approved }),
      });
    });
  }
  actions.append(deny, approve);
}

// Why an action did not run: the backend reports how the approval ended; the UI only words it.
function denialLabel(event) {
  return event.outcome === "unavailable" ? (event.approval_timeout_ms === undefined ? t("no answer") : t("Not run: no approval within {duration}", { duration: globalThis.MyHarnessErrors ? globalThis.MyHarnessErrors.timeoutDuration(event.approval_timeout_ms, MyHarnessI18n) : tn("{count} second", "{count} seconds", event.approval_timeout_ms / 1000) })) : event.outcome === "cancelled" ? t("cancelled") : t("refused");
}

function setChangeStatus(box, approved, doneLabel, denial = t("refused")) {
  const actions = box.querySelector(".change-actions");
  const status = document.createElement("span");
  status.className = "change-status " + (approved ? "approved" : "refused");
  status.textContent = approved ? doneLabel : denial;
  actions.replaceChildren(status);
}

function setControlsDisabled(disabled) {
  for (const el of [input, sendBtn, resetBtn, compactBtn, clearBtn, memoryCheckbox, toolsCheckbox, goalsCheckbox,
                    askApprovalCheckbox, projectFileCheckbox, projectInput, setProjectBtn, browseBtn, mcpReloadBtn, contextSlider]) {
    el.disabled = disabled;
  }
  // While a turn runs, the message box and Send stay usable: Send then queues the message.
  if (turnRunning) input.disabled = sendBtn.disabled = false;
  compactBtn.disabled = disabled || !memoryCheckbox.checked;
  for (const c of toolCheckboxes) c.disabled = disabled || !toolsCheckbox.checked;
  syncToolGroups();
  agentSelect.disabled = promptSelect.disabled = disabled;
  // while a turn runs, Stop appears next to Send; when busy otherwise, Stop takes the place of Send
  sendBtn.hidden = disabled && !turnRunning;
  stopBtn.hidden = !disabled;
  stopBtn.disabled = false;
}

toolsCheckbox.addEventListener("change", () => {
  for (const c of toolCheckboxes) c.disabled = !toolsCheckbox.checked;
  syncToolGroups();
});

let agents = [];
let prompts = [];

function promptLabel(p) {
  return p.fits ? t("{name} (~{count} tokens)", { name: p.name, count: p.tokens }) : t("{name} (~{count} tokens) — too big for the context window", { name: p.name, count: p.tokens });
}
// The last entry of both lists, when the backend can keep the user's own system prompts and agents.
const ADD_OWN = "__add__";
let ownLibrary = false;
function fillPromptSelect() {
  const previous = promptSelect.value;
  promptSelect.replaceChildren(new Option(t("none"), ""));
  for (const p of prompts) {
    const option = new Option(promptLabel(p.source === "user" ? { ...p, name: p.name + " · " + t("yours") } : p), p.name);
    option.disabled = !p.fits;
    promptSelect.add(option);
  }
  if (session.snapshots?.prompt?.name && !prompts.some(p => p.name === session.snapshots.prompt.name)) {
    promptSelect.add(new Option(t("{name} (saved with this session)", { name: session.snapshots.prompt.name }), session.snapshots.prompt.name));
  }
  if (ownLibrary) promptSelect.add(new Option(t("Add your own…"), ADD_OWN));
  promptSelect.value = [...promptSelect.options].some(option => option.value === previous) ? previous : "";
}
fillPromptSelect();
if (session.snapshots?.agent?.name && !agents.some(a => a.name === session.snapshots.agent.name)) {
  agents.push({name: session.snapshots.agent.name, source: "saved session", tools: session.snapshots.agent.value?.tools || []});
}

function fillAgentSelect() {
  const previous = agentSelect.value;
  agentSelect.replaceChildren(new Option(t("none"), ""));
  for (const a of agents) {
    agentSelect.add(new Option(a.name + " (" + sourceLabel(a.source) + ")", a.name));
  }
  if (ownLibrary) agentSelect.add(new Option(t("Add your own…"), ADD_OWN));
  if (previous && !agents.some((a) => a.name === previous)) {
    addDivider(t("— agent {name} not in this project: agent set to none —", { name: previous }));
  } else {
    agentSelect.value = previous;
  }
}

agentSelect.addEventListener("change", () => {
  const agent = agents.find((a) => a.name === agentSelect.value);
  if (agent) {
    toolsCheckbox.checked = agent.tools.length > 0;
    for (const c of toolCheckboxes) {
      c.checked = agent.tools.includes(c.value);
      c.disabled = !toolsCheckbox.checked;
    }
    syncToolGroups();
  }
});

// The user's own system prompts and agents. The backend validates, stores and lists them (POST /library and
// /library/delete); this dialog only collects a name and a text, pasted or read from a file of this computer.
const ownDialog = document.getElementById("own-entry");
const ownName = document.getElementById("own-entry-name");
const ownText = document.getElementById("own-entry-text");
const ownError = document.getElementById("own-entry-error");
const ownFile = document.getElementById("own-entry-file");
let ownKind = "prompt";
const ownSelect = () => ownKind === "prompt" ? promptSelect : agentSelect;
// The backend's own reason (a name already used, an empty text…), as it gave it.
function showOwnError(error) { ownError.textContent = error ? error.message : ""; ownError.hidden = !error; }
function fillOwnList() {
  const names = (ownKind === "prompt" ? prompts : agents).filter(entry => entry.source === "user").map(entry => entry.name);
  document.getElementById("own-entry-yours").hidden = !names.length;
  document.getElementById("own-entry-list").replaceChildren(...names.map(name => {
    const item = document.createElement("li"), label = document.createElement("span"), remove = document.createElement("button");
    label.textContent = name; label.translate = false;
    remove.type = "button"; remove.textContent = t("Delete"); remove.dataset.name = name;
    remove.title = t("Remove it from the list. A session that was sent with it keeps its saved text.");
    remove.addEventListener("click", () => deleteOwn(name));
    item.append(label, remove);
    return item;
  }));
}
// The lists as the backend now has them. `selected`: the entry to select; the entry it replaces is deselected if it is gone.
function applyOwnLists(result, selected) {
  prompts = result.prompts; agents = result.agents;
  const select = ownSelect(), names = (ownKind === "prompt" ? prompts : agents).map(entry => entry.name);
  if (!names.includes(select.value)) select.value = "";
  fillPromptSelect(); fillAgentSelect();
  if (selected !== undefined && [...select.options].some(option => option.value === selected && !option.disabled)) select.value = selected;
  select.dispatchEvent(new Event("change"));
  fillOwnList();
}
function openOwnDialog(kind) {
  ownKind = kind;
  document.getElementById("own-entry-title").textContent = kind === "prompt" ? t("Add a system prompt of your own") : t("Add an agent of your own");
  document.getElementById("own-entry-note").textContent = kind === "prompt"
    ? t("It joins the System prompt list and is kept by this harness for later sessions. The text is sent as the base system instructions, exactly as written.")
    : t("It joins the Agent list and is kept by this harness for later sessions. The text is added to the system message after the system prompt. To suggest tools, start with a line such as “tools: read_file, search”, then a line “---”, then the instructions.");
  ownName.value = ""; ownText.value = ""; showOwnError();
  fillOwnList();
  ownDialog.showModal();
  ownName.focus();
}
async function deleteOwn(name) {
  if (!confirm(ownKind === "prompt" ? t("Delete your system prompt “{name}”?", { name }) : t("Delete your agent “{name}”?", { name }))) return;
  try { applyOwnLists(await postJson("/library/delete", { kind: ownKind, name })); showOwnError(); }
  catch (error) { showOwnError(error); }
}
for (const [select, kind] of [[promptSelect, "prompt"], [agentSelect, "agent"]]) {
  // Remembered before the list opens, so choosing "Add your own…" leaves the selection as it was.
  const remember = () => { if (select.value !== ADD_OWN) select.dataset.previous = select.value; };
  select.addEventListener("focus", remember); select.addEventListener("pointerdown", remember);
  select.addEventListener("change", event => {
    if (select.value !== ADD_OWN) return;
    event.stopImmediatePropagation();
    select.value = select.dataset.previous || "";
    openOwnDialog(kind);
  }, true);
}
document.getElementById("own-entry-load").addEventListener("click", () => ownFile.click());
ownFile.addEventListener("change", async () => {
  const file = ownFile.files[0]; ownFile.value = "";
  if (!file) return;
  ownText.value = await file.text();
  if (!ownName.value.trim()) ownName.value = file.name.replace(/\.[^.]+$/, "").slice(0, 60);
  showOwnError();
});
document.getElementById("own-entry-cancel").addEventListener("click", () => ownDialog.close());
document.getElementById("own-entry-form").addEventListener("submit", async event => {
  event.preventDefault();
  const name = ownName.value.trim();
  try { applyOwnLists(await postJson("/library", { kind: ownKind, name, text: ownText.value }), name); ownDialog.close(); }
  catch (error) { showOwnError(error); }
});

async function setProject() {
  const resp = await backendFetch(api("/project"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: projectInput.value }),
  });
  const result = await resp.json();
  if (!resp.ok) {
    projectError.textContent = formatFailure(result.failure, result.error);
    return;
  }
  projectError.textContent = "";
  const stateResponse = await backendFetch(api("/bootstrap"));
  if (!stateResponse.ok) {
    projectError.textContent = t("Project changed, but its state could not be refreshed. Refresh the page to reconnect.");
    return;
  }
  window.dispatchEvent(new CustomEvent("myharness:state", {detail: await stateResponse.json()}));
  addDivider(t("— project folder: {path} —", { path: result.path }));
}

const browseBtn = document.getElementById("browse");
const browserEl = document.getElementById("browser");
const browserPath = document.getElementById("browser-path");
const browserList = document.getElementById("browser-list");
let browsedPath = "";

function browserEntry(label, onClick, className = "") {
  const div = document.createElement("div");
  div.textContent = label;
  div.className = className;
  if (onClick) div.addEventListener("click", onClick);
  browserList.appendChild(div);
}

async function browse(path) {
  const resp = await backendFetch(api("/browse?path=" + encodeURIComponent(path)));
  const result = await resp.json();
  if (!resp.ok) {
    projectError.textContent = formatFailure(result.failure, result.error);
    return;
  }
  projectError.textContent = "";
  browsedPath = result.path;
  browserPath.textContent = result.path;
  browserList.replaceChildren();
  if (result.parent) browserEntry("..", () => browse(result.parent));
  for (const name of result.folders) {
    browserEntry(name + "/", () => browse(result.path.replace(/\/$/, "") + "/" + name));
  }
  if (!result.folders.length) browserEntry(t("(no sub-folders)"), null, "empty");
  browserEl.hidden = false;
}

browseBtn.addEventListener("click", async () => {
  // start from the folder in the field; fall back to the current project folder
  await browse(projectInput.value);
  if (browserEl.hidden) browse("");
});
document.getElementById("browser-cancel").addEventListener("click", () => {
  browserEl.hidden = true;
});
document.getElementById("browser-select").addEventListener("click", () => {
  browserEl.hidden = true;
  projectInput.value = browsedPath;
  setProject();
});

setProjectBtn.addEventListener("click", () => { void setProject(); });
projectInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") setProject();
});

function addDivider(text) {
  const divider = document.createElement("div");
  divider.className = "reset-divider";
  const label = t("Technical details:"), marker = "\n\n" + label + " ";
  const split = text.indexOf(marker);
  divider.textContent = split < 0 ? text : text.slice(0, split);
  if (split >= 0) {
    const details = document.createElement("details"), summary = document.createElement("summary"), diagnostic = document.createElement("pre");
    summary.textContent = label.replace(/\s*[:：]$/, "");
    diagnostic.textContent = text.slice(split + marker.length);
    details.append(summary, diagnostic); divider.append(details);
  }
  messagesEl.appendChild(divider);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

async function resetMemory(dividerText) {
  const resp = await backendFetch(api("/reset"), { method: "POST" });
  memoryEl.textContent = (await resp.json()).memory;
  updateContextMeter(null);
  addDivider(dividerText);
  setControlsDisabled(false);
  refreshExplorer();
}

// "/clear" empties the memory and the panels, as in a new session, but stays in this session: the saved session keeps
// what came before, and a reload shows the conversation from the last /clear on.
async function clearCommand() {
  try {
    const resp = await backendFetch(api("/reset"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clear: true }) });
    const data = await resp.json();
    if (!resp.ok) throw responseError(data);
    memoryEl.textContent = data.memory;
  } catch (error) { addDivider(displayError(error)); return; }
  updateContextMeter(null);
  messagesEl.replaceChildren();
  terminalEl.textContent = initialTerminal;
  requestView.reset();
  addDivider(t("— conversation cleared —"));
  setControlsDisabled(false);
  refreshExplorer();
  input.focus();
}
const CLEARED = "conversation cleared";

// "New conversation" opens a new session with the current choices; they are carried over the page's redraw or reload.
const CARRY = "myharness-carry-choices";
function startNewConversation() {
  sessionStorage.setItem(CARRY, JSON.stringify(currentChoices()));
  document.getElementById("new-session").click();
}

// Tool families are identified by their English name; only the label shown is translated.
function familyLabel(family) {
  if (family === "MCP resources:") return t("MCP resources:");
  if (family.startsWith("MCP ")) return family;
  const labels = { Files: t("Files"), Search: t("Search"), Git: t("Git"), Workflow: t("Workflow"), Agents: t("Agents"), Goals: t("Goals"), Other: t("Other") };
  return labels[family] || family;
}
function renderTools(tools) {
  const list = document.getElementById("tool-list");
  list.replaceChildren();
  const families = [
    ["Files", ["pwd", "list_files", "read_file", "write_file", "edit_file", "delete_file", "move_file"]],
    ["Search", ["find_files", "search", "web_search"]],
    ["Git", ["git_status", "git_diff", "git_log", "git_branch", "git_checkout", "git_commit"]],
    ["Workflow", ["run_command", "update_plan", "use_skill", "get_current_time"]],
    ["Agents", ["spawn_agent", "list_agents", "get_agent_result", "restart_agent", "interrupt_agent", "send_message", "wait_agent"]],
    ["Goals", ["get_orchestration", "configure_goal", "get_goal", "update_goal"]],
  ];
  const groups = new Map();
  for (const tool of tools) {
    if (!goalsEnabled && [...families[4][1], ...families[5][1]].includes(tool.name)) continue;
    const family = tool.source === "mcp" ? (tool.server ? "MCP " + tool.server + ":" : "MCP resources:")
      : families.find(([, names]) => names.includes(tool.name))?.[0] || "Other";
    if (!groups.has(family)) {
      const column = document.createElement("fieldset");
      column.className = "tool-family";
      const heading = document.createElement("legend");
      const groupBox = document.createElement("input");
      groupBox.type = "checkbox";
      groupBox.className = "tool-group-checkbox";
      groupBox.title = t("Turn every tool in '{group}' on or off at once. Each active tool's description is sent with every request, so fewer active tools means fewer input tokens.", { group: familyLabel(family) });
      groupBox.addEventListener("change", () => {
        for (const box of column.querySelectorAll(".tool-checkbox")) box.checked = groupBox.checked;
        syncToolGroups();
        saveSessionSettings();
        setTimeout(refreshExplorer);
      });
      const groupName = document.createElement("span");
      groupName.textContent = familyLabel(family);
      const groupLabel = document.createElement("label");
      groupLabel.append(groupBox, groupName);
      const cost = document.createElement("span");
      cost.className = "tool-group-cost";
      cost.title = t("Estimated context tokens added on every request: selected tools / all tools in this group. Uses about four characters per token. Excludes call arguments and results; model-specific framing is extra. Turning Tools off adds none.");
      heading.append(groupLabel);
      if (tool.source === "mcp") {
        heading.className = "mcp-group";
        heading.title = tool.server
          ? t("Tools reported by the MCP server '{server}'. The harness forwards calls to the server and asks for approval. See the MCP tab.", { server: tool.server })
          : t("Harness tools for reading MCP resources. Reads are not approved; the content enters the conversation.");
      }
      column.append(heading, cost); groups.set(family, column);
    }
    const label = document.createElement("label");
    label.className = "toggle tool";
    label.title = t("What the model is told: \"{description}\"", { description: tool.description }) + "\n\n" + t("When Tools is enabled and this tool is checked, its definition is added to the context on every request and costs ≈{count} tokens.", { count: tool.tokens }) + "\n" + t("Estimated context cost, using about four characters per token. Excludes call arguments and results; model-specific framing is extra.");
    if (tool.source === "mcp") label.title += "\n" + t("MCP tools are off in new sessions: tick them to offer them to the model.");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.title = label.title;
    checkbox.className = "tool-checkbox";
    checkbox.value = tool.name;
    checkbox.dataset.tokens = tool.tokens;
    checkbox.checked = true;
    checkbox.addEventListener("change", saveSessionSettings);
    checkbox.addEventListener("change", syncToolGroups);
    label.append(checkbox, " ");
    const name = document.createElement("span");
    name.className = "help";
    name.textContent = tool.name;
    label.append(name);
    groups.get(family).append(label);
  }
  for (const column of groups.values()) {
    const labels = [...column.querySelectorAll("label.tool")];
    // every group folds into a scrollable drop-down
    const menu = document.createElement("details");
    menu.className = "tool-menu";
    const summary = document.createElement("summary");
    summary.title = t("Show or hide this group's tools. The group checkbox above ticks or unticks all of them.");
    const items = document.createElement("div");
    items.className = "tool-menu-items";
    items.append(...labels);
    menu.append(summary, items);
    column.append(menu);
  }
  for (const [family] of families) if (groups.has(family)) list.append(groups.get(family));
  for (const [family, column] of groups) if (!families.some(([name]) => name === family)) list.append(column);
  toolCheckboxes = [...list.querySelectorAll(".tool-checkbox")];
  requestView.setToolTokens(new Map(toolCheckboxes.map(box => [box.value, Number(box.dataset.tokens)])));
  syncToolGroups();
}

// Group checkboxes and counts mirror the individual tool checkboxes (tri-state when partly ticked).
function syncToolGroups() {
  for (const column of document.querySelectorAll("#tool-list .tool-family")) {
    const boxes = [...column.querySelectorAll(".tool-checkbox")];
    const ticked = boxes.filter(box => box.checked).length;
    const groupBox = column.querySelector(".tool-group-checkbox");
    groupBox.checked = ticked === boxes.length;
    groupBox.indeterminate = ticked > 0 && ticked < boxes.length;
    groupBox.disabled = boxes.length > 0 && boxes[0].disabled;
    const totalTokens = boxes.reduce((sum, box) => sum + Number(box.dataset.tokens), 0);
    const selectedTokens = boxes.filter(box => toolsCheckbox.checked && box.checked).reduce((sum, box) => sum + Number(box.dataset.tokens), 0);
    column.querySelector(".tool-group-cost").textContent = t("≈{selected} / ≈{total} tokens", { selected: selectedTokens, total: totalTokens });
    const summary = column.querySelector("summary");
    if (summary) summary.textContent = tn("{count} of {total} tool active", "{count} of {total} tools active", boxes.length, { count: ticked, total: boxes.length });
  }
  updateActiveTools();
}
function updateActiveTools() {
  const boxes = [...document.querySelectorAll("#tool-list .tool-checkbox")];
  const active = boxes.filter(box => toolsCheckbox.checked && box.checked);
  const tokens = active.reduce((sum, box) => sum + Number(box.dataset.tokens), 0);
  document.getElementById("active-tools-count").textContent = t("{count} of {total} active", { count: active.length, total: boxes.length });
  document.getElementById("active-tools-tokens").textContent = t("≈{count} tokens sent with every request", { count: tokens });
}

const PROVIDER_NAMES = { ollama: "Ollama", openai: "OpenAI", anthropic: "Anthropic", gemini: "Gemini", openrouter: "OpenRouter", mistral: "Mistral", groq: "Groq", cerebras: "Cerebras" };
function modelLabel(provider, model) {
  return provider ? `${PROVIDER_NAMES[provider] || provider} · ${model}` : model;
}

function initialize(data) {
  contextLength = data.context_length;
  contextMaximum = data.context_maximum || null;
  buildContextSlider();
  document.getElementById("harness-version").textContent = data.version ? "v" + data.version : "";
  // The edition says where the harness runs: in this tab (Web edition) or as a program on this computer (Local edition).
  const edition = document.getElementById("harness-edition"), web = data.runtime === "browser";
  edition.textContent = web ? t("Web edition") : t("Local edition");
  edition.title = web
    ? t("The harness runs in this browser tab. Nothing is installed; files stay in browser storage or a folder you open, and commands cannot run.")
    : t("The harness runs on this computer. It uses your files, can run commands, and reads API keys from the environment.");
  // A redraw of the open session (after a model or context change) keeps the choices made since its last message:
  // they are only recorded when the next message is sent.
  // A new conversation carries the choices of the one it replaces.
  const carried = sessionStorage.getItem(CARRY); sessionStorage.removeItem(CARRY);
  const kept = initialized && session.id && data.session?.id === session.id ? currentChoices()
    : carried && data.session?.id !== session.id ? JSON.parse(carried) : null;
  session = data.session || {};
  orchestrationPanel.initialize(data);
  sessionEvents = session.events || [];
  agents = data.agents;
  prompts = data.prompts;
  ownLibrary = data.own_library === true;
  const locked = data.locked;
  projectInput.value = data.project;
  // The browser backend reports model_connected; the Node backend always has its configured model.
  const modelMissing = data.model_connected === false;
  // The same model ID can be served by several providers, so the chip names both.
  document.getElementById("model-name").textContent = modelMissing ? t("no model connected") : modelLabel(data.provider, data.model);
  document.getElementById("model-chip").classList.toggle("disconnected", modelMissing);
  initialTerminal = modelHeader(data.model, data.context_length);
  terminalEl.textContent = initialTerminal;
  requestView.reset();
  memoryEl.textContent = data.memory;
  renderTools(data.tools);
  fillSessionSelect(data.sessions, session.id);
  fillPromptSelect();
  if (session.snapshots?.agent?.name && !agents.some(a => a.name === session.snapshots.agent.name)) agents.push({name: session.snapshots.agent.name, source: "saved session", tools: session.snapshots.agent.value?.tools || []});
  fillAgentSelect();
  if (kept) { promptSelect.value = kept.prompt; agentSelect.value = kept.agent; }
  else if (typeof session.settings?.prompt === "string") { promptSelect.value = session.settings.prompt; agentSelect.value = session.settings.agent || ""; }
  else if (session.setup) {
    // Before the first message the backend's default prompt and agent are preselected; afterwards those of the last
    // message, where "none" is a choice and stays none.
    const chosen = locked || session.last_turn;
    promptSelect.value = chosen ? session.setup.prompt || "" : session.setup.prompt || data.default_prompt || "";
    agentSelect.value = chosen ? session.setup.agent || "" : session.setup.agent || data.default_agent || "";
  }
  for (const checkbox of toolCheckboxes) checkbox.checked = (kept?.tools || session.settings?.tools || toolCheckboxes.map(c => c.value)).includes(checkbox.value);
  // The Tools switch has its own state: turned off, the tools stay ticked behind it.
  toolsCheckbox.checked = kept ? kept.toolsOn : toolCheckboxes.some(c => c.checked);
  for (const checkbox of toolCheckboxes) checkbox.disabled = !toolsCheckbox.checked;
  syncToolGroups();
  askApprovalCheckbox.checked = kept ? kept.approval : session.settings?.ask_approval ?? true;
  memoryCheckbox.checked = kept ? kept.memory : session.settings?.use_memory ?? true;
  goalsCheckbox.checked = goalsEnabled && (kept ? kept.goals : session.settings?.goals !== false);
  projectFileCheckbox.checked = kept ? kept.projectFile !== false : session.settings?.project_file !== false;
  initialized = true;
  updateContextMeter(data.last_prompt_tokens || null);
  replaySession();
  setControlsDisabled(false);
  refreshExplorer();
}

loadRecordedSessions();
Promise.resolve(window.MYHARNESS_READY).then(() => {
  window.addEventListener("myharness:state", event => initialize(event.detail));
  return backendFetch(api("/bootstrap"));
}).then(response => response.ok ? response.json() : Promise.reject(new Error(t("Could not load backend state.")))).then(initialize).catch(error => {
  terminalEl.textContent = initialTerminal + "\n" + t("Backend unavailable:") + " " + displayError(error);
});

document.getElementById("show-thinking").addEventListener("change", (e) => {
  const hide = document.getElementById("hide-thinking");
  hide.checked = !e.target.checked; hide.dispatchEvent(new Event("change"));
});
document.getElementById("hide-thinking").addEventListener("change", (e) => {
  messagesEl.classList.toggle("hide-thinking", e.target.checked);
  try { localStorage.setItem("hideThinking", e.target.checked ? "1" : ""); } catch {}
});

for (const el of [memoryCheckbox, toolsCheckbox, goalsCheckbox, askApprovalCheckbox, projectFileCheckbox, ...toolCheckboxes]) {
  el.addEventListener("change", saveSessionSettings);
}
exploreView.addEventListener("change", () => {
  try { localStorage.setItem("exploreView", exploreView.value); } catch {}
});

// Load obeys the "Load sessions as" switch. Play step by step only displays a recording; Continue opens the session
// for a model. A recorded session is read from the page's own files; the backend decides what a step is and where
// a session can be continued (POST /sessions/replay and /sessions/continue).
const loadModeInputs = [...document.querySelectorAll('input[name="load-mode"]')];
const loadMode = () => loadModeInputs.find(radio => radio.checked).value;
try { const saved = localStorage.getItem("loadMode"); for (const radio of loadModeInputs) radio.checked = radio.value === (saved === "continue" ? "continue" : "play"); } catch {}
for (const radio of loadModeInputs) radio.addEventListener("change", () => { try { localStorage.setItem("loadMode", loadMode()); } catch {} });
async function postJson(path, body) {
  const response = await backendFetch(api(path), {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw responseError(result);
  return result;
}
async function recordedSource(value) {
  const response = await fetch("recorded/" + encodeURI(value.slice(RECORDED.length)));
  if (!response.ok) throw new Error(t("Could not load this session."));
  return { record: await response.json() };
}
async function loadSelectedSession() {
  const value = sessionSelect.value;
  if (!value) return;
  const recorded = value.startsWith(RECORDED), play = loadMode() === "play";
  if (!play && value === session.id) return;
  try {
    const source = recorded ? await recordedSource(value) : { id: value };
    if (play) await startPlay(source);
    else { await postJson("/sessions/continue", source); location.reload(); }
  } catch (error) {
    sessionStatus.textContent = displayError(error) || t("Could not load this session.");
    sessionSelect.value = session.id;
  }
}

// What a step is called in the player. The step types are the backend's event types.
const stepLabel = type => ({
  chat_user: t("your message"), request: t("request sent to the model"), response: t("the model's response"), tool: t("tool run by the harness"),
  command: t("command"), change: t("file change"), approval: t("approval"), action: t("action"), mcp: t("MCP tool call"), mcp_prompt: t("MCP prompt"),
  context: t("context change"), reset: t("memory reset"), guard: t("repeated tool call guard"), stopped: t("stop"), turn_timing: t("turn timeline"),
  project_instructions: t("project instructions refreshed"), chunk: t("the model's reply"), setup_changed: t("setup changed"),
})[type] || type;
const playerEl = document.getElementById("player"), inputRow = document.getElementById("input-row");
const playerSlider = document.getElementById("player-slider"), playerStatus = document.getElementById("player-status");
const playerPrev = document.getElementById("player-prev"), playerNext = document.getElementById("player-next"), playerContinue = document.getElementById("player-continue");
let player = null;
async function startPlay(source) {
  const { session: recording, steps } = await postJson("/sessions/replay", source);
  player = { source, recording, steps, position: -1, replayer: null };
  document.getElementById("player-title").textContent = t("Replay: {name}", { name: sessionName(recording.name) });
  playerSlider.max = String(steps.length);
  playerEl.hidden = false; inputRow.hidden = true; setSessionsOpen(false);
  showStep(0);
}
// Position n shows the first n steps. Going forward adds the next step; going back or jumping redraws from the start.
function showStep(position) {
  const { recording, steps } = player, header = modelHeader(recording.model, recording.context_length);
  if (!player.replayer || position < player.position) {
    messagesEl.replaceChildren(); terminalEl.textContent = header; requestView.reset(); memoryEl.textContent = "";
    player.replayer = createReplayer(); player.position = 0;
  }
  while (player.position < position) {
    const step = steps[player.position++];
    for (let index = step.first; index <= step.last; index++) player.replayer.feed(recording.events[index]);
  }
  player.replayer.flush();
  playerSlider.value = String(position);
  playerPrev.disabled = position === 0; playerNext.disabled = position === steps.length;
  const step = steps[position - 1], canContinue = step !== undefined && step.memory !== undefined;
  playerContinue.disabled = !canContinue;
  playerContinue.title = canContinue ? t("Open a new session that starts where this step ended, so you can keep going with a model.") : t("Continuing is offered at the end of a turn, where the model has given its answer.");
  playerStatus.textContent = step ? t("Step {step} of {total}: {what}", { step: position, total: steps.length, what: stepLabel(step.type) }) : tn("Before the first step. This recording has {count} step.", "Before the first step. This recording has {count} steps.", steps.length);
}
playerSlider.addEventListener("input", () => showStep(Number(playerSlider.value)));
playerPrev.addEventListener("click", () => showStep(player.position - 1));
playerNext.addEventListener("click", () => showStep(player.position + 1));
playerContinue.addEventListener("click", async () => {
  try { await postJson("/sessions/continue", { ...player.source, step: player.position - 1 }); location.reload(); }
  catch (error) { playerStatus.textContent = displayError(error); }
});
// Leaving the replay reloads the page, which restores the current session exactly as it was.
document.getElementById("player-exit").addEventListener("click", () => location.reload());
document.getElementById("load-session").addEventListener("click", loadSelectedSession);
document.getElementById("new-session").addEventListener("click", async () => {
  if (window.MYHARNESS_NEW_SESSION) { await window.MYHARNESS_NEW_SESSION(); return; }
  const response = await backendFetch(api("/sessions"), {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"});
  if (!response.ok) { const data = await response.json(); sessionStatus.textContent = formatFailure(data.failure, data.error); return; }
  location.reload();
});
// Rename and Delete go to the backend for the selected session; the answer carries the active session and the new list.
async function changeSelectedSession(route, options) {
  const response = await backendFetch(api("/sessions/" + encodeURIComponent(sessionSelect.value) + route), options);
  const result = await response.json();
  if (!response.ok) { sessionStatus.textContent = formatFailure(result.failure, result.error); return null; }
  return result;
}
document.getElementById("rename-session").addEventListener("click", async () => {
  const id = sessionSelect.value, current = savedSessions.find(item => item.id === id);
  const name = prompt(t("Session name:"), sessionName(current.name)); if (!name || !name.trim()) return;
  const result = await changeSelectedSession("/rename", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({name})});
  if (!result) return;
  session = result.session; fillSessionSelect(result.sessions, session.id); sessionSelect.value = id; sessionStatus.textContent = t("saved");
});
document.getElementById("delete-session").addEventListener("click", async () => {
  const id = sessionSelect.value, current = savedSessions.find(item => item.id === id);
  if (!confirm(t("Delete the session “{name}”? This cannot be undone.", { name: sessionName(current.name) }))) return;
  const result = await changeSelectedSession("", {method:"DELETE"});
  if (!result) return;
  // Deleting the open session makes the backend open another one: the page reloads to show it.
  if (id === session.id) { location.reload(); return; }
  fillSessionSelect(result.sessions, session.id); sessionStatus.textContent = t("deleted");
});
document.getElementById("export-session").addEventListener("click", async () => { if (window.MYHARNESS_EXPORT_SESSION) await window.MYHARNESS_EXPORT_SESSION(session.id); else location.href = api("/sessions/" + session.id + "/export"); });
document.getElementById("import-session-picker").addEventListener("click", () => document.getElementById("import-session").click());
document.getElementById("import-session").addEventListener("change", async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const response = await backendFetch(api("/sessions/import"), {method:"POST", headers:{"Content-Type":"application/json"}, body:await file.text()});
    const result = await response.json(); if (!response.ok) throw responseError(result);
    fillSessionSelect(result.sessions, session.id); sessionStatus.textContent = t("imported");
  } catch (error) { sessionStatus.textContent = displayError(error); }
  e.target.value = "";
});

// Hydrate the session only after all renderer and control helpers exist.
if (session.settings) {
  memoryCheckbox.checked = session.settings.use_memory !== false;
  goalsCheckbox.checked = goalsEnabled && session.settings.goals !== false;
  askApprovalCheckbox.checked = session.settings.ask_approval !== false;
  projectFileCheckbox.checked = session.settings.project_file !== false;
  for (const checkbox of toolCheckboxes) checkbox.checked = (session.settings.tools || []).includes(checkbox.value);
  toolsCheckbox.checked = toolCheckboxes.some(c => c.checked);
  syncToolGroups();
  try {
    const hideThinking = localStorage.getItem("hideThinking") === "1";
    document.getElementById("hide-thinking").checked = hideThinking;
    document.getElementById("show-thinking").checked = !hideThinking;
    messagesEl.classList.toggle("hide-thinking", hideThinking);
    exploreView.value = localStorage.getItem("exploreView") || "request"; syncInspectorTabs();
  } catch {}
  replaySession();
}

sendBtn.addEventListener("click", sendMessage);
stopBtn.addEventListener("click", () => {
  stopBtn.disabled = true;
  stopRequested = true;
  backendFetch(api("/stop"), { method: "POST" });
});
const confirmClear = document.getElementById("confirm-clear");
clearBtn.addEventListener("click", () => { confirmClear.hidden = false; document.getElementById("clear-cancel").focus(); });
document.getElementById("clear-cancel").addEventListener("click", () => { confirmClear.hidden = true; clearBtn.focus(); });
document.getElementById("clear-yes").addEventListener("click", () => { confirmClear.hidden = true; startNewConversation(); });
resetBtn.addEventListener("click", () => resetMemory(t("— memory reset —")));
memoryCheckbox.addEventListener("change", () => {
  compactBtn.disabled = !memoryCheckbox.checked;
  if (memoryCheckbox.checked) addDivider(t("— harness memory on —"));
  else resetMemory(t("— harness memory off: memory cleared —"));
});
function fitInput() {
  input.style.height = "auto";
  input.style.height = input.scrollHeight + 2 + "px";
}

input.addEventListener("input", fitInput);
input.addEventListener("keydown", (e) => {
  if (e.key === "ArrowUp" || e.key === "ArrowDown") { recallInput(e); return; }
  if (e.key !== "Enter") return;
  e.preventDefault();
  if (e.ctrlKey) {
    input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
    fitInput();
  } else {
    sendMessage();
  }
});

// Header menus: the sessions list and the settings drawer open next to their buttons and close with Escape.
const sessionsBtn = document.getElementById("sessions-btn");
const sessionsPanel = document.getElementById("sessions-panel");
const settingsBtn = document.getElementById("open-settings");
const settingsDrawer = document.getElementById("settings-drawer");
function placeSessionsPanel() {
  const r = sessionsBtn.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  sessionsPanel.style.top = Math.round(r.bottom + 6) + "px";
  if (vw < 760) { sessionsPanel.style.left = "16px"; sessionsPanel.style.right = "16px"; sessionsPanel.style.width = "auto"; }
  else { sessionsPanel.style.left = "auto"; sessionsPanel.style.width = ""; sessionsPanel.style.right = Math.max(16, Math.min(Math.round(vw - r.right), vw - Math.min(480, vw - 32) - 16)) + "px"; }
}
function setSessionsOpen(open) {
  if (open) placeSessionsPanel();
  sessionsPanel.hidden = !open; sessionsBtn.setAttribute("aria-expanded", String(open));
  if (open) document.getElementById("close-sessions").focus(); else sessionsBtn.focus();
}
function setSettingsOpen(open) {
  settingsDrawer.hidden = !open; settingsBtn.setAttribute("aria-expanded", String(open));
  if (open) document.getElementById("close-settings").focus(); else settingsBtn.focus();
}
sessionsBtn.addEventListener("click", () => setSessionsOpen(sessionsPanel.hidden));
document.getElementById("close-sessions").addEventListener("click", () => setSessionsOpen(false));
settingsBtn.addEventListener("click", () => setSettingsOpen(settingsDrawer.hidden));
document.getElementById("close-settings").addEventListener("click", () => setSettingsOpen(false));
window.addEventListener("resize", () => { if (!sessionsPanel.hidden) placeSessionsPanel(); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!sessionsPanel.hidden) setSessionsOpen(false);
  else if (!settingsDrawer.hidden) setSettingsOpen(false);
});
