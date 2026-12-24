// AATA V3 consolidated frontend core. Generated from the previous focused modules.


// ---- AATA_AI.js ----

const AATA_CONFIG = {
  endpoint: "http://127.0.0.1:8000",
  // Local models can be slow, and the backend stops them itself with a clear message. These
  // limits only catch a stuck backend, so they must stay above its own: MESSAGE_MAX_SECONDS
  // GRADE_TIMEOUT and QUESTIONS_TIMEOUT in AATA_Backend.py. Health waits up to 5s for Ollama to respond.
  requestTimeoutMs: 940000,
  gradeTimeoutMs: 195000,
  questionsTimeoutMs: 165000,
  healthTimeoutMs: 8000,
  retryCount: 1,
  historyLimitStored: 20,
  historyLimitSent: 8
};

// Longest timer worth honouring. Past this the request is a typo, not an intent.
const TIMER_MAX_SECONDS = 86400;

// Every timer phrasing funnels through here so the bounds check cannot be skipped by
// adding a new pattern. Returns null for durations that are zero, negative, absurd, or
// non-finite; the caller then falls through to normal routing and can ask what was meant.
function buildTimerRoute(seconds, title) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > TIMER_MAX_SECONDS) return null;
  return {
    handledLocally: true,
    type: "timer.start",
    label: "Will run locally: Timer",
    action: { kind: "timer_start", seconds, title }
  };
}

export const CAPABILITY_PROTECTED_TOOL_MODES = new Set([
  "weather", "web_search", "web_news", "web_stocks", "web_sports",
  "research", "browser_read"
]);

export function requiresCapabilityGrant(toolMode = "none") {
  return CAPABILITY_PROTECTED_TOOL_MODES.has(String(toolMode || "none").toLowerCase());
}

export function codeCapabilityScope(task = {}) {
  const files = Array.isArray(task.files) ? task.files : [];
  const language = String(task.language || "").toLowerCase().trim();
  const entry = String(task.entry || files[0]?.name || "").trim();
  const names = files.map(file => String(file?.name || "").trim()).sort().join(",");
  return `${language}|${entry}|${names}`;
}

function getSessionValue(key) {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function setSessionValue(key, value) {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(key, value);
  } catch {}
}

class AIEngine {
  constructor(config = AATA_CONFIG) {
    this.config = config;
    this.endpoint = config.endpoint;
    this.history = [];
    this.agentMode = getSessionValue("AATA_AgentMode") || "automatic";
    this.backendToken = getSessionValue("AATA_BackendToken") || "";
    this.backendTokenExpiresAt = Number(getSessionValue("AATA_BackendTokenExpiresAt") || 0);
    this.activeControllers = new Map();
  }

  setAgentMode(mode) {
    const allowed = new Set(["automatic", "sage_only", "vera_only", "peer_review"]);
    this.agentMode = allowed.has(mode) ? mode : "automatic";
    setSessionValue("AATA_AgentMode", this.agentMode);
    this.emit("agent-mode-change", { mode: this.agentMode });
  }

  getAgentMode() { return this.agentMode; }
  clearHistory() { this.history = []; }

  pushHistory(role, content) {
    const summarized = this.summarizeHistoryContent(role, content);
    if (!summarized) return;
    this.history.push({ role, content: summarized, ts: Date.now() });
    while (this.history.length > this.config.historyLimitStored) this.history.shift();
  }

  summarizeHistoryContent(role, content) {
    if (typeof content === "string") return content.slice(0, 1500);
    if (!content || typeof content !== "object") return "";
    if (role === "assistant") {
      if (typeof content.response === "string" && content.response.trim()) return semanticAssistantHistory(content.response);
      if (content.widget?.title || content.widget?.type) return `[Widget: ${content.widget.title || content.widget.type}]`;
      if (content.secondary_widget?.title || content.secondary_widget?.type) return `[Widget: ${content.secondary_widget.title || content.secondary_widget.type}]`;
      return "[Structured assistant output]";
    }
    return JSON.stringify(content).slice(0, 1500);
  }

  getRecentHistory(limit = this.config.historyLimitSent) { return this.history.slice(-limit); }

  // For an answer the page did not show. What the student never saw must not steer the next answer.
  forgetLastExchange() {
    if (this.history.at(-1)?.role === "assistant" && this.history.at(-2)?.role === "user") this.history.splice(-2);
  }

  cancelActiveRequest(requestKey = "message") {
    if (requestKey === "message" && this.activeMessage) {
      const { requestId } = this.activeMessage;
      this.activeMessage.stopped = true;
      this.activeMessage = null;
      // Closing the page's side is not enough: without this the AI keeps writing, and the next question waits for it.
      this.fetchJsonWithTimeout(`${this.endpoint}/message/stop`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request_id: requestId })
      }, this.config.healthTimeoutMs).catch(() => {});
    }
    const controller = this.activeControllers.get(requestKey);
    if (controller) {
      controller.abort();
      this.activeControllers.delete(requestKey);
      if (requestKey === "message") this.emit("task-cancelled", {});
    }
  }

  async sendMessage(input, options = {}) {
    this.cancelActiveRequest("message");
    const history = this.getRecentHistory();
    const toolMode = options.toolMode || "none";
    const mode = options.agentMode || this.agentMode;
    const routeMetadata = { ...(options.routeMetadata || {}) };
    if (routeMetadata.contractVersion !== ROUTE_CONTRACT_VERSION || routeMetadata.authority !== ROUTE_AUTHORITY) {
      throw new Error("A valid frontend route contract is required before contacting the model backend.");
    }
    if (routeMetadata.handledLocally === true || !routeMetadata.routeTarget) {
      throw new Error("Local or incomplete routes cannot be sent to the model backend.");
    }
    const ticValidation = validateTICContract(routeMetadata);
    if (!ticValidation.ok) {
      throw new Error(`The route execution contract is invalid: ${ticValidation.errors.join(", ")}.`);
    }
    const requestId = String(options.requestId || routeMetadata.executionId || uid("request"));
    if (!routeMetadata.executionId) routeMetadata.executionId = requestId;
    const active = this.activeMessage = { requestId, stopped: false };
    this.emit("task-start", { input, mode, toolMode });
    const payload = {
      request_id: requestId,
      input,
      mode,
      history,
      tool_mode: toolMode,
      sci_context: options.sciContext || null,
      route: routeMetadata,
      context_flags: options.contextFlags || routeMetadata.contextFlags || null,
      context_journal: options.contextJournal || null,
      capability_grant: options.capabilityGrant || null
    };
    try {
      const data = await this.fetchJsonWithRetry(`${this.endpoint}/message`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), requestKey: "message", isStopped: () => active.stopped
      }, this.config.requestTimeoutMs, this.config.retryCount);
      if (active.stopped) throw new Error("Stopped.");
      // An error or an answer that was held back is not part of the conversation.
      if (data?.ok !== false && data?.verification_report?.passed !== false) {
        this.pushHistory("user", input);
        this.pushHistory("assistant", data);
      }
      this.emit("task-complete", { result: data });
      return data;
    } catch (error) {
      const message = active.stopped ? "Stopped." : this.cleanError(error);
      this.emit("task-error", { message });
      throw Object.assign(new Error(message), { stopped: active.stopped });
    } finally {
      if (this.activeMessage === active) this.activeMessage = null;
    }
  }

  async runCode(codeTask) {
    return await this.fetchJsonWithRetry(`${this.endpoint}/run-code`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(codeTask), requestKey: "code"
    }, this.config.requestTimeoutMs, 0);
  }

  async gradeStudyAnswer(gradeTask) {
    return await this.fetchJsonWithRetry(`${this.endpoint}/study/grade`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(gradeTask),
      requestKey: "study-grade"
    }, this.config.gradeTimeoutMs, 0);
  }

  // Quiz questions from the student's notes. Each one comes back with the place its answer is in.
  async writeStudyQuestions(request) {
    return await this.fetchJsonWithRetry(`${this.endpoint}/study/questions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request)
    }, this.config.questionsTimeoutMs, 0);
  }

  async requestCapabilityGrant({ toolMode, executionId, query = "", consentSource = "user_submit" } = {}) {
    const data = await this.fetchJsonWithRetry(`${this.endpoint}/capability-grants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tool_mode: String(toolMode || "none"),
        execution_id: String(executionId || ""),
        query: String(query || ""),
        user_confirmed: true,
        consent_source: String(consentSource || "user_submit")
      })
    }, 10000, 0);
    if (!data?.ok || !data.grant_token) throw new Error("AATA could not obtain a scoped capability grant.");
    return data;
  }

  async getAgentStatus() { return await this.fetchJsonWithTimeout(`${this.endpoint}/agent-status`, {}, this.config.healthTimeoutMs); }
  async getHealth() {
    const data = await this.fetchJsonWithTimeout(`${this.endpoint}/health`, { skipAuth: true }, this.config.healthTimeoutMs);
    this.setBackendToken(data.session_token || "", data.session_token_expires_at);
    return data;
  }
  async getStats() { return await this.fetchJsonWithTimeout(`${this.endpoint}/stats`, {}, this.config.healthTimeoutMs); }
  // Router check: ask the backend router to route the same input from the
  // same state and compare. Shadow only — the caller never waits on it and never acts on it.
  async routeShadow(input, state, jsRoute) {
    return await this.fetchJsonWithTimeout(`${this.endpoint}/route`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: String(input || ""), state: state || {}, js_route: jsRoute || null })
    }, this.config.healthTimeoutMs);
  }

  setBackendToken(token, expiresAt = 0) {
    if (!token) return;
    this.backendToken = token;
    this.backendTokenExpiresAt = Number(expiresAt || 0);
    setSessionValue("AATA_BackendToken", token);
    setSessionValue("AATA_BackendTokenExpiresAt", String(this.backendTokenExpiresAt || ""));
  }

  clearBackendToken() {
    this.backendToken = "";
    this.backendTokenExpiresAt = 0;
    setSessionValue("AATA_BackendToken", "");
    setSessionValue("AATA_BackendTokenExpiresAt", "");
  }

  async refreshBackendToken() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.healthTimeoutMs);
    try {
      const response = await fetch(`${this.endpoint}/health`, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      const data = await response.json();
      this.setBackendToken(data.session_token || "", data.session_token_expires_at);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async ensureBackendToken() {
    const safelyUnexpired = !this.backendTokenExpiresAt || Date.now() + 5000 < this.backendTokenExpiresAt;
    if (this.backendToken && safelyUnexpired) return this.backendToken;
    this.clearBackendToken();
    await this.refreshBackendToken();
    return this.backendToken;
  }

  async fetchWithBackendAuth(url, options = {}) {
    const method = String(options.method || "GET").toUpperCase();
    const skipAuth = options.skipAuth === true;
    const cleanOptions = { ...options };
    delete cleanOptions.skipAuth;
    const headers = { ...(cleanOptions.headers || {}) };
    const isProtectedWrite = !skipAuth && !["GET", "HEAD", "OPTIONS"].includes(method);
    if (isProtectedWrite) {
      const token = await this.ensureBackendToken();
      if (token) headers["X-AATA-Token"] = token;
    }
    let response = await fetch(url, { ...cleanOptions, headers });
    if (response.status === 401 && isProtectedWrite) {
      this.clearBackendToken();
      const token = await this.ensureBackendToken();
      if (token) headers["X-AATA-Token"] = token;
      response = await fetch(url, { ...cleanOptions, headers });
    }
    return response;
  }

  async fetchJsonWithRetry(url, options = {}, timeoutMs, retryCount) {
    let lastError = null;
    for (let attempt = 0; attempt <= retryCount; attempt++) {
      try { return await this.fetchJsonWithTimeout(url, options, timeoutMs); }
      catch (error) {
        lastError = error;
        if (error.name === "AbortError") throw error;
        if (error.retryable === false) break;
        if (attempt < retryCount) await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        if (options.isStopped?.()) break;
      }
    }
    throw lastError;
  }

  async fetchJsonWithTimeout(url, options = {}, timeoutMs = 30000) {
    const controller = new AbortController();
    const requestKey = String(options.requestKey || "");
    const cleanOptions = { ...options };
    delete cleanOptions.requestKey;
    delete cleanOptions.isStopped;
    if (requestKey) {
      this.activeControllers.get(requestKey)?.abort();
      this.activeControllers.set(requestKey, controller);
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchWithBackendAuth(url, { ...cleanOptions, signal: controller.signal });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`);
        error.status = response.status;
        error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw error;
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
      if (requestKey && this.activeControllers.get(requestKey) === controller) this.activeControllers.delete(requestKey);
    }
  }

  cleanError(error) {
    if (error.name === "AbortError") return "Request timed out or was cancelled.";
    if (String(error.message || "").includes("Failed to fetch")) return "Backend is not reachable. Check FastAPI on port 8000.";
    return error.message || "Unknown request error.";
  }

  emit(event, detail = {}) {
    if (typeof window === "undefined" || typeof CustomEvent === "undefined") return;
    window.dispatchEvent(new CustomEvent(`aata:${event}`, { detail }));
  }
}

function semanticAssistantHistory(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  const stripped = value
    // AATA's own note to the student. The AI would copy it into its next answer.
    .replace(/\.? The AI wrote this from the (?:page|articles?)\b[^\n]*$|^The AI wrote this from the page you linked\.[^\n]*$/gm, "")
    .replace(/^(Outcome|Priorities|Plan|Deadlines|Next 25 Minutes|Risks|Core Concepts|Explanation|Active Recall|Quiz|Practice Plan|Weak Spots|Summary|Concepts|Likely Test Points|Tasks|Findings|Fix Plan|Verification)\s*:\s*/gim, "")
    .replace(/^[ \t]*[-*]\s+/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  const firstLines = stripped.split(/\n/).map(x => x.trim()).filter(Boolean).slice(0, 12).join("\n");
  return firstLines.slice(0, 1200);
}

// The backend has the same rules (claimed_actions). Tests/fixtures/claim_sentences.json holds both to the same
// answers. A claim needs AATA as the one who acted: "Glucose is stored" and "a graph is created" are school answers.
const NEAR = String.raw`(?:[^.!?\n]|\.(?=\w)){0,90}?`; // stays inside one sentence
const SOON = String.raw`(?:\s+(?:has|have|now|just|already|also|successfully))*\s+`;
const ACTOR = String.raw`(?:\b(?:i|i've|aata(?: v-?\d+)?)${SOON}|\bwe(?:'ve)?${SOON}(?=(?:[^.!?\n]|\.(?=\w)){0,120}?\b(?:your|for you)\b))`;
const CLAIM_PATTERNS = [
  ["external", String.raw`${ACTOR}(?:navigated to|browsed|fetched|loaded|searched|looked up|pulled up)\b${NEAR}\b(?:web|online|internet|wikipedia|youtube|videos?|sites?|websites?|sources?|results?|news|weather|scores?|prices?|pages?)\b`],
  ["external", String.raw`${ACTOR}(?:found|checked|opened)\b${NEAR}\b(?:web|online|internet|wikipedia|youtube|videos?|sites?|websites?|news|weather|scores?|web ?pages?)\b`],
  ["external", String.raw`\b(?:i'm|i am|aata(?: v-?\d+)? is)\s+(?:now\s+|currently\s+)?(?:searching|looking up|pulling up|opening|finding|checking)\b`],
  ["task", String.raw`${ACTOR}(?:added|created|saved|scheduled|completed|marked|deleted)\b${NEAR}\b(?:tasks?(?!\s+force)|to-?dos?|reminders?|assignments?|your (?:list|calendar|schedule|agenda))\b`],
  ["task", String.raw`${ACTOR}(?:added|completed|marked)\s+it\b(?!\s+(?:to|on|from) (?:both|each|the (?:other|left|right|equation)))`],
  ["task", String.raw`\bi(?:'ll| will)\s+(?:now\s+|also\s+)?(?:add|save|set|put|create|schedule|mark|start)\b${NEAR}\b(?:your (?:list|calendar|memory|tasks?|to-?do)|(?:reminder|timer|task|event|alarm)s?\b[^.!?\n]{0,40}\bfor you)\b`],
  ["change", String.raw`\bi(?:'ll| will|'ve| have|'m| am)\s+(?:now\s+|just\s+|also\s+)?(?:e-?mail(?:ed|ing)?|sen[dt]|sending|text(?:ed|ing)?|messag(?:e|ed|ing)|call(?:ed|ing)?)\b${NEAR}\b(?:for you|your (?:teacher|coach|mom|mother|dad|father|parents?|friends?|boss|counsell?or|professor|class|group|school|message|email|letter))\b`],
  ["task", String.raw`\bi(?:'ll| will)\s+remind you\b(?!\s+(?:that|of|how|why)\b)`],
  ["task", String.raw`^\W*(?:(?:ok|okay|sure|done|got it|great|all set)[.!,]*\s+)*i(?:'ll| will)\s+(?:set|start|add)\s+(?:a|an|the|your)\s+(?:[\w-]+\s+){0,3}(?:timer|reminder|alarm|focus session)\b`],
  ["task", String.raw`^\W*(?:(?:ok|okay|sure|done|got it|great|all set)[.!,]*\s+)*(?:(?:the|your|a|new)\s+)*(?:task|reminder|event|timer|memory|focus session)s?\s+(?:(?:has been|have been|is|was|now)\s+)*(?:added|saved|created|set|started|scheduled)\b(?=\W*$|[.!:,]|\s+(?:for|to your|successfully|in aata)\b)`],
  ["task", String.raw`^\W*(?:(?:ok|okay|sure|done|got it|great|all set)[.!,]*\s+)*(?:added|saved|created|started|scheduled)\b${NEAR}\b(?:your (?:tasks?|reminders?|calendar|to-?do|timer|memory|list)|(?:a|the) (?:new )?(?:task|reminder|timer)(?!\s+force))\b`],
  ["task when told", String.raw`\b(?:the|your)\s+[^.!?\n]{1,60}?\s(?:(?:is|are) now (?:due|scheduled|set|moved)|(?:has|have) been (?:moved|rescheduled|changed|pushed|extended|postponed|updated))\b[^.!?\n]{0,20}?\b(?:on|for|to|until|by|at) (?:(?:this |next |the )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|next week|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\d{1,2}(?::\d\d)? ?(?:am|pm)\b|\d{1,2}\/\d|the \d{1,2}(?:st|nd|rd|th)\b)`],
  ["task", String.raw`\b(?:added|saved) to your (?:calendar|schedule|(?:to-?do |task )?list|tasks)\b|(?:\b(?:is|are)|'s) now (?:on|in) your (?:calendar|schedule|(?:to-?do |task )?list|tasks)\b|\bon your (?:calendar|schedule|(?:to-?do |task )?list) now\b`],
  ["task", String.raw`\ball (?:of )?your (?:tasks|events|reminders|to-?dos|assignments) (?:are|have been|were) (?:now |all )?(?:gone|deleted|cleared|removed|completed|done|marked)\b`],
  ["task", String.raw`\byour (?:[\w-]+ ){0,3}?(?:alarm|timer|reminder|focus session)s? (?:is|are|has been|have been) (?:now )?(?:set|started|running)\b`],
  ["task", String.raw`${ACTOR}marked\b${NEAR}\b(?:done|complete|completed|finished)\b`],
  ["file", String.raw`${ACTOR}(?:uploaded|opened|read|processed|analy[sz]ed|parsed|extracted)\b${NEAR}\b(?:files?|pdf|documents?|notes?)\b`],
  ["timer/focus", String.raw`${ACTOR}(?:started|set|created|paused|resumed|cancell?ed)\b${NEAR}\b(?:timers?|pomodoro|alarm|focus (?:session|block|mode|timer))\b`],
  ["memory", String.raw`${ACTOR}(?:saved|stored|remembered|added)\b${NEAR}\b(?:memory|memories|preferences?|for (?:later|next time))\b`],
  ["memory", String.raw`\bi(?:'ll| will)\s+remember\b(?!\s+to\b)`],
  ["graph", String.raw`${ACTOR}(?:opened|plotted|graphed|rendered|created)\b${NEAR}\b(?:graph|plot|curve)\b`],
  ["study", String.raw`${ACTOR}(?:taught|quizzed)\b${NEAR}\b(?:you|me|from|on|about|this|that|file|pdf|topic|concept)\b`],
  ["study", String.raw`${ACTOR}tested\b${NEAR}\byou(?:r)?\b`],
  ["study", String.raw`${ACTOR}opened\b${NEAR}\b(?:study plan|quiz|teaching panel|lesson|active recall|weak topics?|practice plan)\b`],
  ["study plan", String.raw`${ACTOR}(?:made|created|built|prepared|generated)\b${NEAR}\b(?:study plan|quiz|teaching panel|lesson|active recall|weak topics?|practice plan)\b`],
  ["study", String.raw`${ACTOR}(?:reviewed|analy[sz]ed)\b${NEAR}\b(?:weak topics?|study progress|quiz answers?)\b`],
  ["code", String.raw`${ACTOR}(?:ran|compiled|debugged|executed)\b${NEAR}\b(?:code|script|program|bug|error)\b`],
  ["code fix", String.raw`${ACTOR}fixed\b${NEAR}\b(?:code|script|program|bug|error)\b`]
].map(([label, pattern]) => [label, new RegExp(pattern)]);
const WRITING_REQUEST = new RegExp(String.raw`^\W*(?:(?:please|can you|could you|will you|help me|hey|ok|now)[, ]+)*(?:write|compose|draft|translate|rewrite|reword|rephrase|paraphrase|proofread|make up|tell me a (?:story|joke)|use .{1,60} in a sentence|(?:give|show) me (?:an? |some |\w+ )?(?:example|sentence|story|poem|dialogue)s?)\b`);

// What an answer says AATA did. The caller knows what was really done.
export function claimedActions(responseText, asked = "") {
  let text = String(responseText || "").toLowerCase().replace(/\u2019/g, "'");
  const showsCode = text.includes("```");
  text = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/"[^"\n]{1,300}"|\u201c[^\u201d\n]{1,300}\u201d/g, '""'); // somebody else's words
  const givesIt = text.split("\n").filter(line => line.trim()).length >= 4 || text.length >= 400;
  // In a story or a translation "I" is somebody else, unless it speaks to the student.
  if (WRITING_REQUEST.test(String(asked || "").toLowerCase().replace(/\u2019/g, "'"))) {
    text = text.split(/(?<=[.!?\n])\s+/).filter(part => /\b(?:your|for you)\b/.test(part)).join(" ");
  }
  // "The essay is now due on Monday" answers a question. After "the essay got moved to monday" it is a claim.
  const isQuestion = /\?\s*$|^\W*(?:what|when|which|who|where|why|how|is|are|was|were|do|does|did)\b/i.test(String(asked || ""));
  // "I made a quiz for you:" with the quiz under it, and "I fixed the error" with the code, are true.
  return CLAIM_PATTERNS
    .filter(([label, pattern]) => !(label === "task when told" && isQuestion) && !(label === "study plan" && givesIt) && !(label === "code fix" && showsCode) && pattern.test(text))
    .map(([label]) => label.split(" ")[0]);
}

export function validateActionClaim(responseText, route = {}, result = {}) {
  if (!String(responseText || "").trim()) return { ok: true };
  const widgets = [result.widget, result.secondary_widget].filter(Boolean);
  const evidenceWidgets = Array.isArray(result.action_evidence?.widgetTypes) ? result.action_evidence.widgetTypes : [];
  const widgetTypes = new Set([...widgets.map(widget => String(widget.type || "")), ...evidenceWidgets.map(String)]);
  const actionVerified = result.action_evidence?.success === true;
  const actionKind = actionVerified ? String(result.action_evidence?.actionKind || "") : "";
  const toolProof = result.action_evidence?.toolProof || result._toolProof || {};
  const hasToolEvidence = Boolean(toolProof?.provider || toolProof?.providerClass);
  const hasTaskEvidence = widgetTypes.has("task_added") || /^(?:tasks?_(add|done|delete|clear|reopen|rename|priority)|plans_add|calendar_)/.test(actionKind);
  const hasFileEvidence = ["file_workspace", "file_teach", "file_quiz", "file_mastery"].some(type => widgetTypes.has(type)) || /^file_/.test(actionKind);
  const hasTimerEvidence = ["timer", "pomodoro", "focus", "focus_started"].some(type => widgetTypes.has(type)) || /^(timer_|focus_|pomodoro_)/.test(actionKind);
  const hasMemoryEvidence = widgetTypes.has("memory_saved") || /^(memory_create|memory_note|memory_delete|memory_archive)/.test(actionKind);
  const hasGraphEvidence = widgetTypes.has("graph_widget") || actionKind === "graph_open";
  const hasStudyEvidence =
    ["study_result", "file_teach", "file_quiz", "study_route", "file_mastery", "code_review", "result", "preview"].some(type => widgetTypes.has(type)) ||
    /^(file_teach|file_quiz|file_plan|file_perfection_selector|study_)/.test(actionKind);
  const hasCodeEvidence = ["result", "preview"].some(type => widgetTypes.has(type)) || /^(code_run|code_execute)/.test(actionKind);
  const proven = {
    external: hasToolEvidence, change: hasTaskEvidence || hasMemoryEvidence, task: hasTaskEvidence || hasTimerEvidence || hasMemoryEvidence, file: hasFileEvidence, "timer/focus": hasTimerEvidence,
    memory: hasMemoryEvidence, graph: hasGraphEvidence, study: hasStudyEvidence, code: hasCodeEvidence
  };
  const failed = claimedActions(responseText, route?.originalInput || route?.userInput || "").find(label => !proven[label]);
  if (failed) {
    return {
      ok: false,
      code: "ACTION_NOT_EXECUTED",
      message: `The model claimed a ${failed} action happened, but AATA did not produce validated action evidence.`
    };
  }
  return { ok: true };
}

export function buildStudyResultWidget(route = {}, response = "") {
  const category = route?.intent?.category || route?.category || route?.type || "";
  if (!String(category).startsWith("study.")) return null;
  const subtype = route?.intent?.subtype || String(route?.type || "study").replace(/^study\./, "") || "study";
  const topic = route?.intent?.params?.topic || route?.cleanedInput || route?.intent?.params?.query || "";
  return {
    type: "study_result",
    title: subtype === "quiz" ? "Study Quiz" : subtype === "plan" ? "Study Plan" : "Study Output",
    preferred_zone: "right",
    content: {
      subtype,
      topic,
      response: String(response || ""),
      routeTarget: route?.routeTarget || "WIDGET_RENDER"
    }
  };
}

export const AATA_AI = new AIEngine();
export default AATA_AI;


// ---- AATA_Storage.js ----

export const AATA_ENDPOINT = "http://127.0.0.1:8000";

const DATA_KEYS = {
  memory: "AATA_Memory_v2",
  calendar: "AATA_Calendar_v2",
  tasks: "AATA_Tasks_v2",
  sessions: "AATA_Sessions_v2",
  settings: "AATA_Settings_v2",
  study: "AATA_StudyCache_v1",
  si: "AATA_SI_BackendOwned_v1",
  widgets: "AATA_Widgets_v2",
  ui: "AATA_UI_v2"
};

const ENDPOINTS = {
  calendar: "/calendar",
  tasks: "/tasks",
  sessions: "/sessions",
  settings: "/settings",
  study: "/study",
  si: "/si"
};

const BACKEND_ONLY_DATA = new Set(["study", "si"]);

export function uid(prefix = "id") {
  if (crypto?.randomUUID) return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function todayLocal() {
  return dateKey(new Date());
}

export function dateKey(date) {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseDateKey(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export function safeJsonParse(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

export function safeStorageSet(key, value) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.warn("[AATA] local storage write failed", key, error?.message || error);
    return false;
  }
}

// A browser can refuse to hand out its storage at all, not only refuse to write to it.
function safeStorageGet(key) {
  try { return typeof localStorage !== "undefined" ? localStorage.getItem(key) || "" : ""; } catch { return ""; }
}

// The last chat, in this browser only. Every tab keeps its own copy for a reload, so two open tabs never mix.
// The newest chat of all tabs is the one that a new tab can go on with. Only text is kept: no cards, no buttons.
const CHAT_KEY = "AATA_LastChat_v1", CHAT_CHARS = 200000, CHAT_MESSAGE_CHARS = 20000;
const shortText = (value, limit = 200) => typeof value === "string" ? value.slice(0, limit) : "";

// Anything that is not what AATA itself writes is left out, so damaged data can never stop the page.
function cleanChat(chat) {
  if (!chat || typeof chat !== "object" || chat.version !== 1 || !Array.isArray(chat.log)) return null;
  const log = chat.log.filter(item => ["user", "assistant", "system"].includes(item?.role) && typeof item.text === "string" && item.text).slice(-100).map(({ role, text, ts, look }) => ({
    role, text, ts:Number(ts) || 0,
    ...(role === "assistant" && look && typeof look === "object" ? { look:{
      agent:["SAGE", "VERA"].includes(look.agent) ? look.agent : "AATA", who:shortText(look.who), second:look.second === true, from:shortText(look.from, 400),
      ...(look.brief === true ? { brief:true } : {}), ...(shortText(look.title) ? { title:shortText(look.title) } : {}), ...(look.writing === true ? { writing:true } : {})
    } } : {})
  }));
  if (!log.length) return null;
  const history = (Array.isArray(chat.history) ? chat.history : []).filter(item => ["user", "assistant"].includes(item?.role) && typeof item.content === "string" && item.content)
    .slice(-AATA_CONFIG.historyLimitStored).map(({ role, content, ts }) => ({ role, content:content.slice(0, 1500), ts:Number(ts) || 0 }));
  const route = chat.route && typeof chat.route === "object" && shortText(chat.route.query, 4000) ? {
    query:shortText(chat.route.query, 4000), ...Object.fromEntries(["category", "routeTarget", "type", "label", "domain", "conversationId"].map(key => [key, shortText(chat.route[key])])),
    sequence:Number(chat.route.sequence) || 0, createdAt:Number(chat.route.createdAt) || 0
  } : null;
  return { version:1, id:shortText(chat.id) || uid("conversation"), turn:Math.max(0, Math.floor(Number(chat.turn)) || 0), log, history, route, cut:chat.cut === true, waiting:chat.waiting === true, home:chat.home === true, top:Math.max(0, Number(chat.top) || 0) };
}

export function loadChat(fromThisTab = false) {
  return cleanChat(safeJsonParse((fromThisTab ? getSessionValue(CHAT_KEY) : safeStorageGet(CHAT_KEY)) || "", null));
}

export function storeChat(chat, thisTabOnly = false) {
  // The newest messages matter most, so the oldest go first when there is too much.
  const fit = limit => {
    const log = []; let left = limit;
    for (const item of [...chat.log].reverse()) {
      const text = item.text.length > CHAT_MESSAGE_CHARS ? `${item.text.slice(0, CHAT_MESSAGE_CHARS)}\n\n(The rest of this message was too long to keep.)` : item.text;
      if ((left -= text.length) < 0 && log.length) break;
      log.unshift({ ...item, text });
    }
    return JSON.stringify({ ...chat, version:1, log, cut:Boolean(chat.cut) || log.length < chat.log.length });
  };
  const text = fit(CHAT_CHARS);
  setSessionValue(CHAT_KEY, text);
  // A full browser gets the last few messages instead. If even those do not fit, the chat still works.
  return thisTabOnly || safeStorageSet(CHAT_KEY, text) || safeStorageSet(CHAT_KEY, fit(8000));
}

// Clear chat. The kept chat goes even when it came from another tab: on a shared computer nothing may stay behind.
// A tab that is still open has its own copy and keeps its chat on the page.
export function forgetChat() {
  try { sessionStorage.removeItem(CHAT_KEY); } catch { /* Nothing is kept there. */ }
  try { localStorage.removeItem(CHAT_KEY); } catch { /* Nothing is kept there. */ }
}
export const isChatKey = key => key === CHAT_KEY;

// Tells other open tabs that the tasks or the calendar were saved. It holds no data, only that something changed.
const PLAN_KEY = "AATA_PlanSaved_v1";
export const isPlanKey = key => key === PLAN_KEY;

const UNSYNCED_WRITES_KEY = "AATA_UnsyncedWrites_v1";

export class AATAStorage {
  constructor(endpoint = AATA_ENDPOINT) {
    this.endpoint = endpoint;
    this.online = false;
    this.saveChains = new Map();
    this.planSaves = 0;
  }

  // What is saved now, or null when AATA is off or this tab still has something of its own to save.
  async latest(kind) {
    if (this.saveChains.has(kind)) await this.saveChains.get(kind).catch(() => undefined);
    if (this.getPendingWrite(kind)) return null;
    try {
      const res = await fetch(`${this.endpoint}${ENDPOINTS[kind]}`, { method: "GET", cache: "no-store" });
      return res.ok ? await res.json() : null;
    } catch { return null; }
  }

  getLocal(kind, fallback) {
    if (BACKEND_ONLY_DATA.has(kind)) return fallback;
    return safeJsonParse(safeStorageGet(DATA_KEYS[kind]), fallback);
  }

  setLocal(kind, data) {
    if (BACKEND_ONLY_DATA.has(kind)) return true;
    safeStorageSet(DATA_KEYS[kind], JSON.stringify(data));
    return true;
  }

  getPendingWrites() {
    return safeJsonParse(safeStorageGet(UNSYNCED_WRITES_KEY), {});
  }

  getPendingWrite(kind) {
    const pending = this.getPendingWrites()[kind];
    return pending && typeof pending === "object" ? pending : null;
  }

  markPendingWrite(kind, data) {
    if (BACKEND_ONLY_DATA.has(kind)) return { data, queuedAt: Date.now(), writeId: uid("write"), volatile: true };
    const pending = this.getPendingWrites();
    pending[kind] = { data, queuedAt: Date.now(), writeId: uid("write") };
    safeStorageSet(UNSYNCED_WRITES_KEY, JSON.stringify(pending));
    return pending[kind];
  }

  clearPendingWrite(kind, writeId = null) {
    const pending = this.getPendingWrites();
    if (!pending[kind] || (writeId && pending[kind].writeId !== writeId)) return false;
    delete pending[kind];
    safeStorageSet(UNSYNCED_WRITES_KEY, JSON.stringify(pending));
    return true;
  }

  async pushPendingWrite(kind, pending) {
    const endpoint = ENDPOINTS[kind];
    if (!endpoint || !pending?.data) return false;
    const res = await AATA_AI.fetchWithBackendAuth(`${this.endpoint}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: pending.data })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    this.clearPendingWrite(kind, pending.writeId);
    return true;
  }

  async load(kind, fallback) {
    const local = this.getLocal(kind, fallback);
    const endpoint = ENDPOINTS[kind];
    if (!endpoint) return local;
    const pending = BACKEND_ONLY_DATA.has(kind) ? null : this.getPendingWrite(kind);
    if (pending) {
      try {
        await this.pushPendingWrite(kind, pending);
        this.online = true;
        this.setLocal(kind, pending.data);
        return pending.data;
      } catch {
        this.online = false;
        return pending.data ?? local;
      }
    }
    try {
      const res = await fetch(`${this.endpoint}${endpoint}`, { method: "GET" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this.online = true;
      this.setLocal(kind, data);
      return data;
    } catch {
      this.online = false;
      return local;
    }
  }

  async save(kind, data) {
    const plan = kind === "tasks" || kind === "calendar";
    if (plan) this.planSaves += 1;
    const snapshot = typeof structuredClone === "function" ? structuredClone(data) : safeJsonParse(JSON.stringify(data), data);
    this.setLocal(kind, snapshot);
    const operation = async () => {
      const endpoint = ENDPOINTS[kind];
      if (!endpoint) return { status: "local" };
      const pending = this.markPendingWrite(kind, snapshot);
      try {
        await this.pushPendingWrite(kind, pending);
        this.online = true;
        if (plan) safeStorageSet(PLAN_KEY, uid(kind));
        return { status: "saved", data:snapshot };
      } catch (error) {
        this.online = false;
        if (BACKEND_ONLY_DATA.has(kind)) return { status: "failed", error: `${String(kind).toUpperCase()}_BACKEND_UNAVAILABLE` };
        return { status: "local_unsynced", writeId: pending.writeId, error: error.message };
      }
    };
    const previous = this.saveChains.get(kind) || Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.saveChains.set(kind, current);
    try {
      return await current;
    } finally {
      if (this.saveChains.get(kind) === current) this.saveChains.delete(kind);
    }
  }

  // Memory is a file the student can also change outside AATA, so it is never saved as one block
  // from an old copy. The page asks for one change at a time, and keeps only a small copy to read
  // when AATA is not running.
  async loadMemory() {
    try {
      const pending = this.getPendingWrite("memory");  // Saved by an older version while AATA was off.
      if (Array.isArray(pending?.data?.nodes)) {
        const moved = await this.postMemory("import", { nodes: pending.data.nodes, notes: [] });
        if (moved.status === "saved") this.clearPendingWrite("memory", pending.writeId);
      }
      const res = await fetch(`${this.endpoint}/memory`, { method: "GET", cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this.setLocal("memory", { version: 3, nodes: (data.nodes || []).slice(0, 300) });
      return data;
    } catch {
      return { ...this.getLocal("memory", { nodes: [] }), offline: true };
    }
  }

  async postMemory(path, body) {
    try {
      const res = await AATA_AI.fetchWithBackendAuth(`${this.endpoint}/memory/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch {
      return { status: "failed", message: "AATA is not running, so nothing was saved. Start AATA and try again." };
    }
  }

  getUI() {
    return this.getLocal("ui", { nodePositions: {}, selectedLayout: "default" });
  }

  setUI(ui) {
    this.setLocal("ui", ui);
  }

  getWidgets() {
    return this.getLocal("widgets", []);
  }

  setWidgets(widgets) {
    this.setLocal("widgets", widgets);
  }
}

export class IdempotencyLedger {
  constructor(limit = 200) {
    this.limit = Math.max(20, Number(limit || 200));
    this.entries = new Map();
  }

  async run(key, operation) {
    if (!key) return await operation();
    const existing = this.entries.get(key);
    if (existing?.status === "pending") return await existing.promise;
    if (existing?.status === "complete") return existing.value;
    const promise = Promise.resolve().then(operation);
    this.entries.set(key, { status: "pending", promise, createdAt: Date.now() });
    try {
      const value = await promise;
      this.entries.set(key, { status: "complete", value, createdAt: Date.now() });
      this.trim();
      return value;
    } catch (error) {
      this.entries.delete(key);
      throw error;
    }
  }

  trim() {
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest);
    }
  }
}


// ---- AATA_SCI.js ----

const SCI_DEBUG = false;
const SCI_COOLDOWNS_MINUTES = { focus:60, study:120, memory_review:240, checkin:360, file_process:30, task:15, planning:180, standby:10 };
const SCI_MAX_PER_DAY = { focus:6, study:4, memory_review:3, checkin:2, file_process:8, task:20, planning:3, standby:50 };

export const SCI_TRIGGERS = {
  USER_COMMAND: "USER_COMMAND",
  STANDBY_TICK: "STANDBY_TICK",
  CHECKIN_DUE: "CHECKIN_DUE",
  FOCUS_END: "FOCUS_END",
  FILE_UPLOADED: "FILE_UPLOADED",
  BOOT: "BOOT"
};

export function emptySCIState() {
  return {
    version: 4,
    goals: [],
    currentFocus: null,
    tasks: [],
    weakTopics: [],
    learningAttempts: [],
    resumeState: null,
    focusHistory: [],
    activeFiles: [],
    calendarEvents: [],
    memoryBank: [],
    checkIns: [],
    recentRecommendations: [],
    feedbackHistory: [],
    outcomeHistory: [],
    routePerformance: {},
    snoozedUntil: {},
    widgetContext: null,
    recentActionEvidence: null,
    lastSCIDecision: null,
    standbyActive: false,
    lastInteractionAt: Date.now(),
    lastHydratedAt: nowIso()
  };
}

export function normalizeSCIState(value = {}) {
  const base = emptySCIState();
  const data = value && typeof value === "object" ? value : {};
  return {
    ...base,
    ...data,
    goals: Array.isArray(data.goals) ? data.goals : [],
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    weakTopics: Array.isArray(data.weakTopics) ? data.weakTopics : [],
    learningAttempts: Array.isArray(data.learningAttempts) ? data.learningAttempts.slice(-500) : [],
    resumeState: data.resumeState && typeof data.resumeState === "object" ? data.resumeState : null,
    focusHistory: Array.isArray(data.focusHistory) ? data.focusHistory : [],
    activeFiles: Array.isArray(data.activeFiles) ? data.activeFiles : [],
    calendarEvents: Array.isArray(data.calendarEvents) ? data.calendarEvents : [],
    memoryBank: Array.isArray(data.memoryBank) ? data.memoryBank : [],
    checkIns: Array.isArray(data.checkIns) ? data.checkIns : [],
    recentRecommendations: Array.isArray(data.recentRecommendations) ? data.recentRecommendations.slice(-80) : [],
    feedbackHistory: Array.isArray(data.feedbackHistory) ? data.feedbackHistory.slice(-200) : [],
    outcomeHistory: Array.isArray(data.outcomeHistory) ? data.outcomeHistory.slice(-300) : [],
    routePerformance: data.routePerformance && typeof data.routePerformance === "object" ? data.routePerformance : {},
    snoozedUntil: data.snoozedUntil && typeof data.snoozedUntil === "object" ? data.snoozedUntil : {},
    widgetContext: data.widgetContext && typeof data.widgetContext === "object" ? data.widgetContext : null,
    recentActionEvidence: data.recentActionEvidence && typeof data.recentActionEvidence === "object" ? data.recentActionEvidence : null,
    currentFocus: data.currentFocus || null,
    standbyActive: Boolean(data.standbyActive),
    lastInteractionAt: Number(data.lastInteractionAt || Date.now()),
    lastHydratedAt: data.lastHydratedAt || nowIso()
  };
}

/**
 * Turn a scheduled check-in into a specific, answerable question with clickable options.
 *
 * The old prompt was always "How is the current goal going?" -- open-ended, unanchored, and
 * impossible to answer in one tap. A check-in should name the thing it is asking about and
 * offer the small set of answers that actually change what AATA does next.
 */
export function buildCheckInPrompt(checkIn = {}, state = emptySCIState()) {
  const s = normalizeSCIState(state);
  const custom = String(checkIn?.prompt || "").trim();
  const subject =
    String(checkIn?.subject || "").trim() ||
    String(checkIn?.taskName || "").trim() ||
    String(s.currentFocus?.goal || s.currentFocus?.title || "").trim() ||
    String(highestReturnTask(s.tasks, task => task?.status === "active")?.title || "").trim();

  if (custom) {
    return { prompt: custom, subject, reason: "A scheduled check-in is overdue.", options: CHECKIN_PROGRESS_OPTIONS };
  }
  if (s.currentFocus && subject) {
    return {
      prompt: `You are in a focus block on ${subject}. Where is it?`,
      subject,
      reason: `Focus session on ${subject} has an overdue check-in.`,
      options: [
        { label: "On track", value: "on_track" },
        { label: "Stuck", value: "stuck" },
        { label: "Switch task", value: "switch" },
        { label: "End session", value: "end" },
      ],
    };
  }
  if (subject) {
    return {
      prompt: `Last time you were working on ${subject}. Did that move?`,
      subject,
      reason: `${subject} has an overdue check-in.`,
      options: CHECKIN_PROGRESS_OPTIONS,
    };
  }
  return {
    prompt: "No active task is set. What should the next block go to?",
    subject: "",
    reason: "A scheduled check-in is overdue and no task is active.",
    options: [
      { label: "Pick a task", value: "pick_task" },
      { label: "Review due topics", value: "review" },
      { label: "Nothing right now", value: "dismiss" },
    ],
  };
}

const CHECKIN_PROGRESS_OPTIONS = [
  { label: "Done", value: "done" },
  { label: "Partly", value: "partial" },
  { label: "Not yet", value: "blocked" },
  { label: "Drop it", value: "drop" },
];

export function computeNextAction(state = emptySCIState(), trigger = SCI_TRIGGERS.BOOT, routeResult = null) {
  const s = normalizeSCIState(state);
  if (routeResult) {
    return decision({
      action: routeToSCIAction(routeResult),
      reason: routeReason(routeResult),
      confidence: clamp(Number(routeResult.intent?.confidence ?? routeResult.confidence ?? 0.74), 0, 1),
      requiresPermission: routeRequiresPermission(routeResult),
      payload: { trigger, route: compactRoute(routeResult), sciContext: buildSCIContextFromState(s) }
    });
  }

  const urgent = highestReturnTask(s.tasks, taskWithinHours(24));
  if (urgent && !s.currentFocus) {
    return decision({
      action: "FOCUS_SESSION",
      reason: `Deadline pressure: ${urgent.title} ${taskDeadlineLabel(urgent)}.`,
      confidence: 0.88,
      requiresPermission: false,
      payload: { taskId: urgent.id, taskName: urgent.title, durationMinutes: Number(urgent.estimatedMinutes || 25) }
    });
  }

  const weak = highestReturnWeakTopic(s.weakTopics);
  if (weak && !s.currentFocus) {
    return decision({
      action: "STUDY_MODE",
      reason: `Review ${weak.topic || weak.title}; recall strength is below target.`,
      confidence: 0.78,
      requiresPermission: false,
      payload: { topic: weak.topic || weak.title, mode: "active_recall" }
    });
  }

  const candidates = s.memoryBank.filter(item => item?.status === "pending" || item?.approved === false);
  if (candidates.length > 3) {
    return decision({
      action: "MEMORY_CARD",
      reason: `${candidates.length} memory candidates need review before anything is stored.`,
      confidence: 0.76,
      requiresPermission: true,
      payload: { candidates: candidates.slice(0, 5) }
    });
  }

  const overdueCheckIn = s.checkIns.find(item => isCheckInOverdue(item));
  if (overdueCheckIn) {
    const checkIn = buildCheckInPrompt(overdueCheckIn, s);
    return decision({
      action: "CHECKIN_CARD",
      reason: checkIn.reason,
      confidence: 0.72,
      requiresPermission: false,
      payload: { checkInId: overdueCheckIn.id, prompt: checkIn.prompt, options: checkIn.options, subject: checkIn.subject }
    });
  }

  const unprocessedFile = s.activeFiles.find(file => file && !file.tasksGenerated);
  if (unprocessedFile) {
    return decision({
      action: "FILE_WORKSPACE",
      reason: `${unprocessedFile.fileName || "The active file"} has not been turned into tasks yet.`,
      confidence: 0.7,
      requiresPermission: false,
      payload: { fileId: unprocessedFile.fileId || unprocessedFile.id, fileName: unprocessedFile.fileName }
    });
  }

  const idleMs = Date.now() - Number(s.lastInteractionAt || Date.now());
  if (!s.currentFocus && idleMs > 20 * 60 * 1000) {
    return decision({
      action: "STANDBY_MODE",
      reason: "No active focus session and AATA has been idle for over 20 minutes.",
      confidence: 0.66,
      requiresPermission: false,
      payload: {}
    });
  }

  const nextTask = highestReturnTask(s.tasks, task => task?.status === "active") || s.tasks.find(t => t?.status === "active");
  return decision({
    action: nextTask ? "PLANNING_CARD" : "STANDBY_MODE",
    reason: nextTask ? `Next best action: ${nextTask.title}.` : "No urgent local action is queued.",
    confidence: nextTask ? 0.62 : 0.55,
    requiresPermission: false,
    payload: nextTask ? { taskId: nextTask.id, taskName: nextTask.title } : {}
  });
}

export function applySCIRecommendationPolicy(candidate = {}, state = emptySCIState(), trigger = SCI_TRIGGERS.STANDBY_TICK, now = Date.now()) {
  if (!candidate || trigger === SCI_TRIGGERS.USER_COMMAND) return { ...candidate, suppressed: false, interruption: "silent" };
  const type = sciRecommendationType(candidate.action);
  const targetId = candidate.payload?.taskId || candidate.payload?.fileId || candidate.payload?.checkInId || candidate.payload?.topic || type;
  const signature = `${type}:${targetId}`;
  const cooldownMinutes = SCI_COOLDOWNS_MINUTES[type] ?? 60;
  const recent = (state.recentRecommendations || []).filter(item => item?.signature === signature).sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))[0];
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
  const shownToday = (state.recentRecommendations || []).filter(item => item?.type === type && Number(item.timestamp || 0) >= startOfDay.getTime()).length;
  const snoozedUntil = Number(state.snoozedUntil?.[type] || 0);
  const feedback = (state.feedbackHistory || []).filter(item => item?.recommendationType === type);
  const accepted = feedback.filter(item => item.action === "accept").length;
  const dismissed = feedback.filter(item => item.action === "dismiss").length;
  const feedbackAdjustment = feedback.length ? ((accepted - dismissed) / feedback.length) * 8 : 0;
  const score = clamp(Math.round((Number(candidate.confidence || 0.5) * 100 + feedbackAdjustment) * 10) / 10, 0, 100);
  const cooldownActive = recent && now - Number(recent.timestamp || 0) < cooldownMinutes * 60000;
  const suppressed = Boolean(state.currentFocus) || cooldownActive || shownToday >= (SCI_MAX_PER_DAY[type] ?? 5) || snoozedUntil > now;
  const interruption = suppressed ? "silent" : score >= 90 ? "immediate" : score >= 70 ? "gentle" : score >= 50 ? "passive" : "silent";
  return {
    ...candidate,
    recommendationId: candidate.recommendationId || uid("sci_rec"),
    recommendationType: type,
    targetId,
    signature,
    score,
    cooldownMinutes,
    shownToday,
    suppressed: suppressed || interruption === "silent",
    suppressionReason: state.currentFocus ? "active_focus" : cooldownActive ? "cooldown" : shownToday >= (SCI_MAX_PER_DAY[type] ?? 5) ? "daily_limit" : snoozedUntil > now ? "snoozed" : interruption === "silent" ? "low_score" : "",
    interruption
  };
}

export class AATASCI {
  constructor(app) {
    this.app = app;
    this.state = emptySCIState();
    this._lastPersisted = "";
  }

  hydrate() {
    this.state = emptySCIState();
    return this.state;
  }

  hydrateDurable(value = {}) {
    this.state = normalizeSCIState(value);
    this._lastPersisted = JSON.stringify(this.durableSnapshot());
    return this.state;
  }

  durableSnapshot() {
    return {
      version: this.state.version,
      checkIns: this.state.checkIns,
      recentRecommendations: this.state.recentRecommendations,
      feedbackHistory: this.state.feedbackHistory,
      outcomeHistory: this.state.outcomeHistory,
      routePerformance: this.state.routePerformance,
      snoozedUntil: this.state.snoozedUntil,
      lastSCIDecision: this.state.lastSCIDecision,
      lastInteractionAt: this.state.lastInteractionAt
    };
  }

  persist() {
    const compact = this.durableSnapshot();
    const serialized = JSON.stringify(compact);
    if (serialized === this._lastPersisted) return true;
    this._lastPersisted = serialized;
    this.app?.queueSIState?.(compact);
    return true;
  }

  syncFromApp(trigger = SCI_TRIGGERS.USER_COMMAND) {
    const app = this.app;
    if (!app) return this.state;
    const sessions = app.sessions?.focusSessions || [];
    const widgetContext = app.widgets?.getContextSnapshot?.() || null;
    const activeTimer = widgetContext?.activeTimers?.[0] || null;
    const activeFocus = sessions.find(s => s?.status === "active") || (activeTimer ? {
      id: activeTimer.id,
      title: activeTimer.title || "Active focus timer",
      goal: activeTimer.title || "Focus",
      startedAt: activeTimer.startedAt || null,
      status: activeTimer.paused ? "paused" : "active",
      source: "widget"
    } : null);
    this.state = normalizeSCIState({
      ...this.state,
      currentFocus: activeFocus,
      tasks: normalizeSCITasks(app.tasks?.tasks || []),
      focusHistory: sessions,
      calendarEvents: app.calendar?.data?.events || [],
      memoryBank: [...(app.memoryCandidates || []), ...(app.memory?.data?.nodes || [])],
      goals: extractGoals(app),
      widgetContext,
      recentActionEvidence: app.lastActionEvidence || null,
      standbyActive: Boolean(app.standby?.active),
      lastHydratedAt: nowIso(),
      lastInteractionAt: trigger === SCI_TRIGGERS.STANDBY_TICK ? this.state.lastInteractionAt : Date.now()
    });
    this.persist();
    return this.state;
  }

  decide(trigger = SCI_TRIGGERS.BOOT, routeResult = null) {
    const state = this.syncFromApp(trigger);
    const candidate = computeNextAction(state, trigger, routeResult);
    const result = routeResult ? candidate : applySCIRecommendationPolicy(candidate, state, trigger);
    if (!routeResult && !result.suppressed) {
      this.state.recentRecommendations = [...(this.state.recentRecommendations || []), {
        id: result.recommendationId,
        type: result.recommendationType,
        targetId: result.targetId,
        signature: result.signature,
        score: result.score,
        interruption: result.interruption,
        timestamp: Date.now()
      }].slice(-80);
    }
    this.state.lastSCIDecision = result;
    this.persist();
    debugSCI("decision", result);
    return result;
  }

  snapshot() {
    return buildSCIContextFromState(this.syncFromApp(SCI_TRIGGERS.STANDBY_TICK));
  }

  recordFeedback(recommendationId, action, options = {}) {
    if (!recommendationId || !["accept", "dismiss", "snooze", "never"].includes(action)) return false;
    const recommendation = (this.state.recentRecommendations || []).find(item => item.id === recommendationId) || this.state.lastSCIDecision || {};
    const type = recommendation.type || recommendation.recommendationType || "planning";
    this.state.feedbackHistory = [...(this.state.feedbackHistory || []), {
      recommendationId,
      recommendationType: type,
      targetId: recommendation.targetId || null,
      action,
      timestamp: Date.now()
    }].slice(-200);
    if (action === "snooze") {
      this.state.snoozedUntil[type] = Date.now() + Math.max(5, Number(options.snoozeMinutes || 60)) * 60000;
    }
    if (action === "never") this.state.snoozedUntil[type] = Number.MAX_SAFE_INTEGER;
    this.persist();
    return true;
  }

  recordOutcome(route = {}, evidence = {}) {
    const metadata = route?.routeMetadata || route || {};
    const actionKind = evidence.actionKind || route?.action?.kind || metadata.action || "model_response";
    const routeTarget = route?.routeTarget || metadata.routeTarget || "UNKNOWN";
    const intent = route?.intent?.category || metadata.intent || metadata.category || "unknown";
    const signature = `${routeTarget}:${intent}:${actionKind}`;
    const success = evidence.success !== false;
    const prior = this.state.routePerformance?.[signature] || { attempts:0, successes:0, failures:0, successRate:0 };
    const attempts = Number(prior.attempts || 0) + 1;
    const successes = Number(prior.successes || 0) + (success ? 1 : 0);
    const failures = Number(prior.failures || 0) + (success ? 0 : 1);
    this.state.routePerformance = {
      ...(this.state.routePerformance || {}),
      [signature]: {
        attempts,
        successes,
        failures,
        successRate: Math.round(successes / attempts * 1000) / 1000,
        lastError: success ? "" : String(evidence.error || "unknown_failure").slice(0, 240),
        lastUpdatedAt: Date.now()
      }
    };
    this.state.outcomeHistory = [...(this.state.outcomeHistory || []), {
      id: uid("si_outcome"),
      signature,
      routeTarget,
      intent,
      actionKind,
      success,
      error: success ? "" : String(evidence.error || "unknown_failure").slice(0, 240),
      confidence: Number(route?.confidence ?? metadata.confidence ?? 0),
      timestamp: Date.now()
    }].slice(-300);
    this.persist();
    return this.state.routePerformance[signature];
  }
}

function sciRecommendationType(action = "") {
  return ({ FOCUS_SESSION:"focus", STUDY_MODE:"study", MEMORY_CARD:"memory_review", CHECKIN_CARD:"checkin", FILE_WORKSPACE:"file_process", PLANNING_CARD:"planning", TASK_ACTION:"task", STANDBY_MODE:"standby" })[action] || "planning";
}

function normalizeSCITasks(tasks = []) {
  return tasks.map(task => ({
    id: task.id,
    title: task.title,
    goalId: task.goalId || null,
    topic: task.topic || (task.tags || [])[0] || null,
    fileId: task.fileId || null,
    deadline: task.deadline || task.dueDate || null,
    priority: normalizeTaskPriority(task.priority),
    status: task.status || "active",
    estimatedMinutes: Number(task.estimatedMinutes || task.durationMinutes || 25),
    completedAt: task.completedAt || null,
    sciGenerated: Boolean(task.sciGenerated),
    dueDate: task.dueDate || task.deadline || null,
    dueTime: task.dueTime || null,
    source: task.source || "USER",
    intelligenceScore: computeTaskScore(task)
  }));
}

function extractGoals(app) {
  const goals = [];
  for (const task of app.tasks?.tasks || []) {
    if (task.goalId && !goals.find(g => g.id === task.goalId)) goals.push({ id: task.goalId, name: task.goalName || task.goalId, source: "task" });
  }
  for (const node of app.memory?.data?.nodes || []) {
    if (node.type === "goal") goals.push({ id: node.id, name: node.title, source: "memory" });
  }
  return goals.slice(0, 12);
}

function buildSCIContextFromState(state) {
  const activeTasks = (state.tasks || []).filter(t => t.status === "active");
  const nextTask = highestReturnTask(activeTasks, () => true);
  const urgentDeadline = highestReturnTask(activeTasks, taskWithinHours(24));
  const weakTopic = highestReturnWeakTopic(state.weakTopics || []);
  const activeFile = (state.activeFiles || []).find(f => f?.fileName || f?.id) || null;
  const currentGoal = state.goals?.find(goal => nextTask?.goalId && goal.id === nextTask.goalId) || state.goals?.[0] || null;
  return {
    currentGoal: currentGoal?.name || null,
    currentFocus: state.currentFocus ? { title: state.currentFocus.title, goal: state.currentFocus.goal, startedAt: state.currentFocus.startedAt } : null,
    nextTask: nextTask ? { id: nextTask.id, title: nextTask.title, deadline: nextTask.deadline || nextTask.dueDate, priority: nextTask.priority } : null,
    urgentDeadline: urgentDeadline ? { id: urgentDeadline.id, title: urgentDeadline.title, deadline: urgentDeadline.deadline || urgentDeadline.dueDate } : null,
    weakTopic: weakTopic ? { topic: weakTopic.topic || weakTopic.title, score: weakTopic.score ?? weakTopic.recallScore ?? null } : null,
    activeFile: activeFile ? {
      fileId: activeFile.fileId || activeFile.id,
      fileName: activeFile.fileName,
      summary: activeFile.summary || "",
      concepts: (activeFile.concepts || []).slice(0, 8),
      deadlines: (activeFile.deadlines || []).slice(0, 5),
      likelyTestPoints: (activeFile.likelyTestPoints || []).slice(0, 6),
      textPreview: String(activeFile.textPreview || "").slice(0, 3500),
      extractionStatus: activeFile.extractionStatus || "ready",
      notRead: activeFile.notRead || ""
    } : null,
    activeTaskCount: activeTasks.length,
    memoryCandidateCount: (state.memoryBank || []).filter(m => m?.status === "pending" || m?.approved === false).length,
    widgetContext: state.widgetContext || null,
    recentActionEvidence: state.recentActionEvidence || null,
    standbyActive: Boolean(state.standbyActive),
    lastDecision: state.lastSCIDecision ? { action: state.lastSCIDecision.action, reason: state.lastSCIDecision.reason } : null
  };
}

function decision({ action, reason, confidence, requiresPermission, payload }) {
  return { action, reason, confidence: clamp(Number(confidence || 0), 0, 1), requiresPermission: Boolean(requiresPermission), payload: payload || {}, createdAt: nowIso() };
}

function routeToSCIAction(route = {}) {
  const kind = route.action?.kind || "";
  if (kind === "lockin_plan" || route.type === "study.lockin") return "STUDY_MODE";
  if (kind === "sci_next_action" || route.type?.startsWith("sci.")) return "PLANNING_CARD";
  if (kind.startsWith("timer") || route.type?.startsWith("timer.")) return "FOCUS_SESSION";
  if (kind.startsWith("focus") || route.type?.startsWith("focus.") || route.type?.startsWith("pomodoro.")) return "FOCUS_SESSION";
  if (kind.startsWith("task") || route.type?.startsWith("task")) return "TASK_ACTION";
  if (kind.startsWith("calendar")) return "LOCAL_ACTION";
  if (kind.startsWith("memory")) return "MEMORY_CANDIDATE";
  if (route.type === "clarification.required") return "CLARIFICATION";
  if (route.type === "live_data.required") return "WEB_REQUEST";
  if (route.type === "web.weather") return "WEATHER_REQUEST";
  if (route.type?.startsWith("study.")) return "STUDY_MODE";
  if (route.type?.includes("research") || route.agentMode === "vera_only") return "VERA_RESPONSE";
  if (!route.handledLocally) return "SAGE_RESPONSE";
  return "LOCAL_ACTION";
}

function routeReason(route = {}) {
  const label = route.label || route.type || "Route selected";
  if (route.action?.kind === "web_required") return "Live data is required, so AATA must ask before using web access.";
  if (route.type === "clarification.required") return "The input can mean multiple things, so AATA needs a quick clarification.";
  if (route.handledLocally) return `${label}; this can run locally without a model call.`;
  if (route.agentMode === "vera_only") return `${label}; VERA is better for deep reasoning, planning, or study work.`;
  return `${label}; SAGE is enough for a fast useful answer.`;
}

function routeRequiresPermission(route = {}) {
  const kind = route.action?.kind || "";
  return new Set([
    "calendar_add", "calendar_recurrence", "calendar_move", "calendar_cancel",
    "memory_create", "memory_delete", "memory_archive",
    "task_delete", "tasks_clear_completed", "tasks_clear_all",
    "clear_all"
  ]).has(kind);
}

function compactRoute(route = {}) {
  return {
    type: route.type || "",
    label: route.label || "",
    handledLocally: Boolean(route.handledLocally),
    actionKind: route.action?.kind || null,
    agentMode: route.agentMode || null,
    toolMode: route.toolMode || null,
    intent: route.intent ? { category: route.intent.category, subtype: route.intent.subtype, confidence: route.intent.confidence } : null
  };
}

function taskWithinHours(hours) {
  return task => {
    const dueAt = taskDueTimestamp(task);
    if (dueAt === null || task.status !== "active") return false;
    return dueAt <= Date.now() + hours * 60 * 60 * 1000;
  };
}

function highestReturnTask(tasks = [], predicate = () => true) {
  return [...tasks]
    .filter(predicate)
    .sort((a, b) => taskScore(b) - taskScore(a) || (taskDueTimestamp(a) ?? Infinity) - (taskDueTimestamp(b) ?? Infinity) || String(a?.title || "").localeCompare(String(b?.title || "")))[0] || null;
}

function highestReturnWeakTopic(topics = []) {
  const now = Date.now();
  return [...topics]
    .filter(topic => Number(topic?.score ?? topic?.recallScore ?? 1) < 0.72 || Number(topic?.nextReviewAt || Infinity) <= now)
    .sort((a, b) =>
      Number(a.nextReviewAt || Infinity) - Number(b.nextReviewAt || Infinity) ||
      Number(a.score ?? a.recallScore ?? 1) - Number(b.score ?? b.recallScore ?? 1)
    )[0] || null;
}

export function computeTaskScore(task) {
  const dueAt = taskDueTimestamp(task);
  const hoursUntilDue = dueAt === null ? Infinity : (dueAt - Date.now()) / 3600000;
  const dueBoost = hoursUntilDue <= 0 ? 12 : hoursUntilDue <= 24 ? 10 : hoursUntilDue <= 72 ? 7 : hoursUntilDue <= 168 ? 4 : hoursUntilDue <= 336 ? 2 : 0;
  const rawMinutes = Number(task?.estimatedMinutes || task?.durationMinutes || 25);
  const minutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : 25;
  const quickWin = minutes <= 20 ? 2 : minutes <= 45 ? 1 : 0;
  const updatedAt = task?.updatedAt ? new Date(task.updatedAt).getTime() : NaN;
  const staleBoost = Number.isFinite(updatedAt) ? Math.min(2, Math.max(0, (Date.now() - updatedAt) / 86400000) * 0.2) : 0;
  return Math.round((normalizeTaskPriority(task?.priority) * 10 + dueBoost + quickWin + staleBoost + (task?.sciGenerated ? -1 : 0)) * 10) / 10;
}
function taskScore(task) { return computeTaskScore(task); }

function taskDueTimestamp(task = {}) {
  const raw = task?.deadline || task?.dueDate;
  if (!raw) return null;
  const value = String(raw).trim();
  const hasTime = /T\d{1,2}:\d{2}/.test(value);
  const time = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(String(task?.dueTime || "")) ? String(task.dueTime) : "23:59";
  const parsed = new Date(hasTime ? value : `${value}T${time}`).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function taskDeadlineLabel(task = {}) {
  const dueAt = taskDueTimestamp(task);
  if (dueAt === null) return "needs deadline review";
  return dueAt < Date.now() ? "is overdue" : "is due within 24 hours";
}

function normalizeTaskPriority(priority) {
  if (typeof priority === "number") return clamp(priority, 1, 5);
  return ({ low: 2, medium: 3, high: 4, urgent: 5 })[String(priority || "").toLowerCase()] || 3;
}

function isCheckInOverdue(item) {
  const due = item?.dueAt || item?.scheduledAt;
  if (!due || item?.completedAt) return false;
  return new Date(due).getTime() <= Date.now();
}

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function debugSCI(label, value) { if (SCI_DEBUG) console.debug("[SCI]", label, value); }


// ---- AATA_Router.js ----

const NUMBER_WORDS = {
  zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10,
  eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19,
  twenty:20, thirty:30, forty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90
};

export const V3_ROUTE_CATEGORIES = [
  "local.timer", "local.task.add", "local.task.list", "local.task.complete", "local.task.delete",
  "local.calendar.open", "local.focus.start", "local.focus.pause", "local.focus.resume",
  "local.focus.cancel", "local.standby", "local.globe", "query.simple", "query.location", "query.deep", "study.explain",
  "study.quiz", "study.recall", "study.plan", "study.review", "study.lockin",
  "study.file_teach", "study.file_quiz", "study.file_query", "study.file_plan", "study.file_perfection", "file.workspace",
  "sci.next_action", "sci.plan", "web.weather", "web.news",
  "web.search", "web.factual", "web.research", "web.stocks", "web.sports", "system.status", "system.memory",
  "system.settings", "ambiguous"
];

export const ROUTE_CONTRACT_VERSION = 1;
export const ROUTE_AUTHORITY = "frontend";

export const V3_STUDY_HOOKS = [
  "StudyRouter", "ActiveRecallWidget", "StudyPlanWidget", "UploadReviewWidget"
];

// Controls AATA does not have, refused before a model can claim to have done them.
// Whole-request matches only: "change speakers for the assembly to friday" is a calendar move and
// "continue my paper on the rhodes scholar" is study work, so neither may be refused.
// Same list as UNSUPPORTED_CONTROL_RULES in aata_router.py, which the backend check also uses.
const UNSUPPORTED_CONTROL_RULES = [
  [/^(?:(?:please|can you|could you|would you|now)\s+)*(?:resume|unpause|start|stop|continue|shuffle|next|previous|turn on|turn off|put on)\s+(?:(?:the|my|playing|focus|study|song|track|playlist|music|on|in|from|with)\s+)*(?:spotify|music)(?:\s+(?:app|(?:focus |study )?playlist|music|song|playback))*(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$/, "media app control"],
  [/^(?:(?:please|can you|could you|would you|now)\s+)*(?:switch|change|set|route|connect|disconnect|move|put|use|play|output|send)\s+(?:(?:the|my|mac|sound|audio|music|output|device|it|this|over|back|to|from|with|on|onto|in|into|through|via|airpods(?: pro| max)?|headphones|earbuds|speakers?|alexa)\s+)*(?:airpods(?: pro| max)?|headphones|earbuds|speakers?|alexa)(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$/, "audio output switching"],
  [/^(?:(?:please|can you|could you|would you|now)\s+)*(?:switch (?:(?:the|my|mac)\s+)*(?:audio|sound)|(?:switch|change|set|route|move)\s+(?:(?:the|my|mac)\s+)*(?:(?:audio|sound)\s+(?:output|device)|output device|audio output device|sound output device)(?:\s+to\s+(?:(?:the|my)\s+)?(?:mac|macbook|laptop|computer|monitor|display|tv))?)(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$/, "audio output switching"],
  [/^(?:(?:please|can you|could you|would you|now)\s+)*(?:(?:open|open up|launch|start|go to|switch to)|continue\s+(?:(?:this|it|that|the|my|chat|conversation|session|quiz|lesson)\s+)*(?:in|on|with)|(?:send|share|forward|push|move|transfer|export|hand)\s+(?:(?!(?:me|us|on|about|for|from)\s)\S+\s+){0,8}(?:to|with|into))\s+scholar(?:\s+app)?(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$/, "opening or sending to another app"],
];

// AATA has no access to the user's screen or browser tabs, so these are refused before a model can
// pretend to have read one. Whole-request matches only, and the words in between are limited: "help me
// install an ad blocker in my browser" and "do i need a new screen" are normal questions.
// The same pieces and rules are in aata_router.py, which the backend check also uses.
const BROWSER_CONTROL_LABEL = "reading or controlling your browser";
const BROWSER_CONTROL_MESSAGE = "AATA cannot see your screen or read, fill in or control your browser tabs, so nothing was done. Paste the text here, upload it as a PDF, or type \"read\" and a public web link.";
const BROWSER_ASK = String.raw`^(?:(?:please|can you|could you|would you|will you|do you|now|i want you to|i need you to)\s+)*`;
const BROWSER_END = String.raw`(?:\s+(?:please|now|right now|again|for me))*[\s.!?]*$`;
const BROWSER_WORD = String.raw`(?:(?!(?:how|why|what|about|off|clean|cleaning|fix|fixing|make|create|write|install|add|put|find|set|learn|use)\s)\S+\s+)`;
const BROWSER_KIND = String.raw`(?:(?:browser|chrome|safari|firefox|web|active|selected|current|open)\s+)`;
const BROWSER_IM_ON = String.raw`\s+(?:that\s+)?(?:(?:i['’]?m|i am)\s+(?:on|in|looking at|viewing|reading)|i\s+have\s+open)`;
const BROWSER_SCREEN = String.raw`(?:(?:my|this)\s+${BROWSER_KIND}*(?:tabs?|browser|screen)|the\s+${BROWSER_KIND}+(?:tabs?|screen)|(?:my|this|the)\s+(?:(?:active|selected|current|open)\s+)*(?:browser|chrome|safari|firefox)\s+(?:page|window)|(?:the|this)\s+(?:tabs?|screen|window)${BROWSER_IM_ON})`;
const BROWSER_ON_SCREEN = String.raw`(?:on|in|from|at)\s+(?:${BROWSER_SCREEN}|the\s+(?:tab|screen))`;
const BROWSER_CONTENT = String.raw`(?:questions?|problems?|pages?|text|forms?|quiz|quizzes|tests?|homework|assignments?|worksheets?|articles?|essays?|emails?|messages?|documents?|docs?|papers?|passages?|contents?|everything|words|code|equations?|website|site|it|this|that|these)`;
const BROWSER_LOOK = String.raw`(?:observe|watch|read|see|look at|look through|check|view|solve|answer|work through|show work for|help(?: me)?(?: with)?|summarize|summarise|explain|review|analyze|inspect|grade|fill(?: in| out)?|complete|submit)`;
const BROWSER_GOOGLE = String.raw`(?:google\s+(?:docs?|documents?|forms?)|browser\s+forms?)`;
const BROWSER_PAGE = String.raw`(?:this\s+(?:web\s?)?(?:page|site)|(?:the|my)\s+(?:active|selected|current|open)\s+(?:web\s?)?page|the\s+(?:web\s?)?(?:page|site)${BROWSER_IM_ON})`;
const BROWSER_CONTROL_RULES = [
  // reading the screen or a tab
  String.raw`${BROWSER_ASK}${BROWSER_LOOK}\s+(?:(?:all|everything|anything)\s+)?(?:(?:of|on|in|from|at)\s+)?${BROWSER_SCREEN}${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:${BROWSER_LOOK}|translate|finish|do(?=\s+(?:the|this|these|my|all)\s))\s+${BROWSER_WORD}{0,8}?${BROWSER_CONTENT}\s+${BROWSER_WORD}{0,2}?${BROWSER_ON_SCREEN}${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:(?:tell me|show me|describe|read|explain|summarize|summarise|see)\s+)?what(?:['’]?s|\s+is|\s+are|\s+do you see)\s+(?:(?:currently|open|showing|shown|displayed|written|up)\s+)*${BROWSER_ON_SCREEN}${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:tell me\s+)?(?:what|which)\s+${BROWSER_KIND}*(?:(?:tabs?|website|site|web\s?page)\s+am i\s+(?:on|in|looking at|viewing)|tabs?\s+(?:do i have|are|is)\s+open)${BROWSER_END}`,
  // using the browser
  String.raw`${BROWSER_ASK}(?:(?:open|close|switch(?: to)?|click|scroll|control|take over|refresh|reload)\s+(?:(?!(?:how|why|what|about)\s)\S+\s+){0,4}?|use\s+)(?:my|this)\s+${BROWSER_KIND}*(?:tabs?|browser)${BROWSER_END}`,
  // Google Docs and Forms
  String.raw`${BROWSER_ASK}(?:open|read|look at|look over|check|review|analyze|edit|improve|critique|proofread|grade|inspect|fill(?: in| out)?|complete|submit|do|answer|write in|summarize|summarise|explain|help(?: me)?(?: with)?)\s+${BROWSER_WORD}{0,4}?(?:my|this|that|the)\s+${BROWSER_GOOGLE}${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:read|look at|look over|check|review|analyze|edit|improve|critique|proofread|grade|inspect|summarize|summarise)\s+(?:my|this|that|the)\s+${BROWSER_WORD}{1,8}?(?:in|on|from)\s+(?:(?:my|this|the|a)\s+)?${BROWSER_GOOGLE}${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:open(?: up)?\s+(?:(?:a|new)\s+)*|(?:fill(?: in| out)?|submit|answer)\s+a\s+)${BROWSER_GOOGLE}${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:type|paste|insert|enter|write)\s+(?:\S+\s+){1,6}?(?:in|into|to|on|onto)\s+(?:my|this|the)\s+${BROWSER_KIND}*(?:${BROWSER_GOOGLE}|tab|browser|(?:web|online)\s+form)${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:fill(?: in| out)?|submit)\s+(?:this|the|my)\s+(?:(?:web|online)\s+)?form${BROWSER_END}`,
  // the removed study screen
  String.raw`${BROWSER_ASK}(?:(?:open(?: up)?|show(?: me)?|start|launch|use|display|pull up|bring up|go to|switch to|i need|close|hide|exit|leave|connect(?: to)?|turn on|turn off)\s+(?:(?:the|a|an|my|aata)\s+)*)?(?:study workspace|browser study|screen solver|tab observer|paper solver|(?:kimi\s+)?webbridge)(?:,?\s+(?:and|then)\s.+)?${BROWSER_END}`,
  String.raw`${BROWSER_ASK}(?:open(?: up)?|start|launch|use|close|connect(?: to)?|turn on|turn off)\s+kimi(?:,?\s+(?:and|then)\s.+)?${BROWSER_END}`,
].map(source => new RegExp(source));
// "This page" can also mean a page of an open file, so this one applies only when none is open.
const BROWSER_PAGE_RULE = new RegExp(String.raw`${BROWSER_ASK}(?:(?:observe|watch|read|solve|answer|work through|show work for|help(?: me)?(?: with)?|summarize|summarise|explain|fill(?: in| out)?|complete|submit|do(?=\s+(?:the|this|these|my|all)\s))\s+(?:(?!(?:how|why|what|about)\s)\S+\s+){0,10}?${BROWSER_PAGE}|(?:tell me\s+)?what(?:(?:['’]?s|\s+is|\s+are)\s+(?:on\s+)?${BROWSER_PAGE}(?:\s+about)?|\s+does\s+${BROWSER_PAGE}\s+(?:say|mean)))${BROWSER_END}`);
// After AATA has read a pasted link, "this page" and "that page" mean that link.
const READ_PAGE_FOLLOW_UP_RULE = new RegExp(String.raw`${BROWSER_ASK}(?:read|summarize|summarise|explain|quiz me (?:on|from|about)|teach me (?:from|about)|tell me about|what (?:does|did|is|was|else does))\s+(?:(?!(?:how|why|what|about)\s)\S+\s+){0,6}?(?:this|that|the)\s+(?:web\s?)?(?:page|site|article|link)(?:\s+(?:say|says|mean|about))?(?:\s+about\s+.{1,80})?${BROWSER_END}`);

// How students talk about their work. aata_router.py has the same rules under the same names.
const WORK_LIST = /^(?:(?:finish|complete|do|write|read|email|e-mail|call|text|submit|turn in|hand in|print|pack|buy|return|sign|clean|bring|send|revise|proofread|edit|memori[sz]e|register|apply|pay|pick up|drop off|fill out|fill in|watch|reply to|respond to|sign up|charge|wash|fold|feed|walk|mail|order|renew|update|prepare|practi[cs]e)\b|[^,;\n\r]{0,60}\b(?:(?:homework|hw|essays?|worksheets?|labs?|projects?|reports?|readings?|packets?|assignments?|presentations?|chapters?|problem sets?|flashcards|outlines?|drafts?|chores?|papers?)|(?:laundry|dishes|groceries|quiz|test|exam|questions?|problems?|pages?|notes|book|math|science|english|history|chem(?:istry)?|bio(?:logy)?|physics|spanish|french|algebra|geometry|calc(?:ulus)?))\b)/i;
const NOT_A_WORK_LIST = /^(?:done|finished|due|too|not|so|very|really|always|never|about|hard|easy|boring)\b|\b(?:than|because|but|can (?:you|we|i)|help me|how|why|what)\b/i;
const NOT_WORK_TO_DO = /\b(?:complete|finish|do|write) (?:the|this|a) (?:square|sentence|equation|pattern|sequence|reaction|table of values|phrase|analogy|quote|lyrics?)\b|[=^]|\d\s*[+*]\s*\d|\b\d*[a-z]\s*[+*]\s*\d|\b\d*[a-z]\s+-\s+\d/i;
const ASKS_FOR_HELP = /\b(?:help|how|why|explain|teach|show me|tell me|you|but|if|because|sure|sense|better|faster|less|more)\b|[?]/i;
const ALL_TASKS = /^(?:please )?(?:delete|remove|clear|erase|wipe|get rid of) (?:all(?: of)?(?: (?:my|the))?|my|the|everything (?:on|from|in) (?:my|the)) (?:open |current |remaining )?(?:tasks|to-?dos|to-?do list|task list|list)$/;
const UNDO_LAST = /^(?:please |oops |wait )*undo(?: (?:that|it|this|(?:the |my )?last(?: (?:one|thing|change|action))?))?(?: please)?$|^(?:put|bring|change) (?:it|that) back$/;
const LEFT_TO_DO = /^what (?:tasks|homework|work|assignments|to-?dos) (?:do i|have i) (?:still )?(?:have|got|need)(?: left)?(?: to (?:do|finish))?(?: left)?$|^what (?:else )?do i (?:still )?(?:have|need) (?:left|left to (?:do|finish)|to (?:do|finish))$|^what(?:'s| is) (?:left |still )?(?:on|left on) my (?:list|to-?do list|task list)$|^do i (?:still )?have (?:any )?(?:more )?(?:homework|tasks|work|assignments)(?: left| to do| left to do)?$|^what (?:have i not|haven'?t i) (?:done|finished)(?: yet)?$|^how many tasks do i (?:still )?have(?: left)?$/;
const DUE_ON = /^(?:(?:show|list|see) )?(?:me )?(?:my |the )?(?:tasks|to-?dos|homework|assignments)(?: (?:for|due|due on|on))? (today|tonight|tomorrow|this week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))$|^(?:what|which) (?:tasks|homework|assignments) (?:do i have|are|is)(?: (?:for|due|due on|on))? (today|tonight|tomorrow|this week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))$|^do i have (?:any )?(?:tasks|homework|assignments)(?: (?:for|due|due on|on))? (today|tonight|tomorrow|this week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))$/;
const SHIFT_DATE = /^(?:push|move|shift|bump|postpone|delay|reschedule)\s+(?:back\s+)?(.{2,80}?)\s+(?:(back|forward|up|ahead|out)\s+)?(?:by\s+)?(a|an|1?\d?\d)\s+(day|week)s?(?:\s+(later|earlier|sooner|back|forward|ahead))?$/;
const UNKNOWN_WORK = /^(?:please )?(?:delete|remove|get rid of) (?:the |my )?((?:\S+ ){0,4}(?:homework|hw|essays?|worksheets?|labs?|projects?|reports?|readings?|packets?|assignments?|presentations?|chapters?|problem sets?|flashcards|outlines?|drafts?|chores?|papers?)(?: \S+)?)$/i;
const NOT_ABOUT_TASKS = /\b(?:tasks?|to-?dos?|about|from|in|of|on|word|words|sentence|sentences|paragraph|paragraphs|comma|line|lines|title|heading|this|that|these|those|file|files|folder|document|documents|pdf|chat|memory|widget|card|title)\b/i;
const TEST_DAY = /^(?:(?:so|ok|okay|and|also|oh|ugh|omg) )*(?:i (?:think|guess) )?(?:(?:i|we)(?:['\u2019]ve| have)?(?: got| also have| also)?|there(?:['\u2019]s| is)) (?:a |an |another |my |our |the |this |some )?((?:.{1,60} )?(?:quiz|quizzes|midterms?|finals?)(?! (?:question|thing|draft|project|version|answer)).*)$/i;
const TEST_IS = /^(?:my|our|the) ((?:.{1,60} )?(?:quiz|midterm|final|finals|exam|test)) (?:is|are) (?:now )?(?:on )?(.+)$/i;
const WORK_VERB = String.raw`(?:finish|complete|do|write|read|email|e-mail|call|text|submit|turn in|hand in|print|pack|buy|return|sign|clean|bring|send|revise|proofread|edit|memori[sz]e|register|apply|pay|pick up|drop off|fill out|fill in|watch|reply to|respond to|sign up|charge|wash|fold|feed|walk|mail|order|renew|update|prepare|practi[cs]e)`;
const I_HAVE_TO = String.raw`^(?:and |ok(?:ay)? |so |also )?(?:i|we)(?:'ve| have)?\s+(?:still |also |just )?(?:need to|have to|got to|gotta|must)\s+`;

// ---- Reading how students really type ------------------------------------------------------
// Short forms and common slips, read as the full word. A fixed list: AATA never guesses a spelling.
// Only used to read what was meant. aata_router.py has the same lists and rules under the same names.
const DAY_NAMES = { mon:"monday", tue:"tuesday", tues:"tuesday", wed:"wednesday", weds:"wednesday", thu:"thursday", thur:"thursday", thurs:"thursday", fri:"friday", sat:"saturday", sun:"sunday" };
const WEEKDAY = String.raw`(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)`;
const MONTH_WORD = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)`;
const COUNT = String.raw`(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3})`;
const PLAIN_WORDS = [
  ["\u2019", "'"],
  [String.raw`\b(?:tmrw|tmr|tmrrw|tmmrw|tmw|2moro|2mrw|2morrow|tomorow|tommorow|tommorrow|tomorrw|tomrrow|tomoro|tomorro)\b`, "tomorrow"],
  [String.raw`\b(?:2day|tdy|todya|tday)\b`, "today"], [String.raw`\b(?:2nite|2night|tonite|tnite)\b`, "tonight"],
  [String.raw`\b(?:munday|mondya|monady)\b`, "monday"], [String.raw`\b(?:tusday|teusday|tuesady|tuseday)\b`, "tuesday"], [String.raw`\b(?:wensday|wednsday|wendsday|wedensday|wednessday|wednesay)\b`, "wednesday"],
  [String.raw`\b(?:thrusday|thurday|thursdy|thurdsay|thirsday)\b`, "thursday"], [String.raw`\b(?:firday|fridy|frday|fryday)\b`, "friday"], [String.raw`\b(?:saterday|satuday|saturdy)\b`, "saturday"], [String.raw`\b(?:sundy|sunady)\b`, "sunday"],
  [String.raw`\bnxt\b`, "next"], [String.raw`\b(?:hmwrk|hmwk|hwk|homwork|homewrk|homeowrk|hoemwork|homewok|homewrok|hoomework|homeworkk|homwrok|homeowork)\b`, "homework"], [String.raw`\bmth\b`, "math"], [String.raw`\b(?:tst|tets|tset)\b`, "test"], [String.raw`\b(?:quizz|qiuz|quzi|qiz|quiiz)\b`, "quiz"],
  [String.raw`\b(?:esay|essya|esssay|eassy|eassay|essasy|easay)\b`, "essay"], [String.raw`\b(?:wrksheet|workseet|worksheeet|worksheat|workshet|worsheet|worskheet|wroksheet|worksehet)\b`, "worksheet"], [String.raw`\b(?:assigment|asignment|assignmet|assignemnt|assignmnt|assingment|assignement|asssignment)\b`, "assignment"], [String.raw`\b(?:projct|porject|proejct|projetc|prject|projcet)\b`, "project"], [String.raw`\b(?:reprot|reoprt|repotr|reprt|rpeort)\b`, "report"],
  // "Repot the plant" is right as it is. After "lab" or "book" it is a report.
  [String.raw`(?:(?<=\blab )|(?<=\bbook )|(?<=\bscience )|(?<=\bhistory )|(?<=\bprogress ))repot\b`, "report"],
  [String.raw`\b(?:scince|sceince|sciene|scienc|sicence|sciecne|scinece|sience)\b`, "science"], [String.raw`\b(?:hisotry|histroy|histry|hsitory|hitsory|histoy|hisory)\b`, "history"], [String.raw`\b(?:spansh|spanihs|spainsh|spansih|spnaish)\b`, "spanish"], [String.raw`\b(?:chemsitry|chemisty|chemestry|chemitsry|chemisrty|chemistery)\b`, "chemistry"],
  [String.raw`\b(?:biolgy|bilogy|boilogy|biologoy)\b`, "biology"], [String.raw`\b(?:algerba|algbra|alegbra|aglebra|algabra)\b`, "algebra"], [String.raw`\b(?:geomtry|geometery|goemetry|gemoetry)\b`, "geometry"], [String.raw`\b(?:phsyics|physcis|phyiscs|pysics)\b`, "physics"], [String.raw`\b(?:calclus|caluclus|calculsu)\b`, "calculus"], [String.raw`\b(?:englsih|enlgish|engish|englih)\b`, "english"], [String.raw`\b(?:presentaion|presntation|persentation|presentatoin)\b`, "presentation"], [String.raw`\b(?:chpater|chaptr|chatper)\b`, "chapter"],
  [String.raw`\b(?:remeber|rember|rmember)\b`, "remember"], [String.raw`\b(?:remnd|remid|reming)\b(?= me\b)`, "remind"],
  [String.raw`\bim\b`, "i'm"], [String.raw`\bive\b`, "i've"], [String.raw`\bdidnt\b`, "didn't"], [String.raw`\bhavent\b`, "haven't"], [String.raw`\bdont\b`, "don't"], [String.raw`\bwhats\b`, "what's"], [String.raw`\bwhens\b`, "when's"]
];
const SHORT_DAY_ALWAYS = String.raw`\b(tues|tue|weds|thurs|thur|thu|fri)\b\.?`;
const SHORT_DAY_AFTER = String.raw`\b(by|on|due|du|next|this|until|till|til|before|after|to|last|every|and|or)\s+(mon|wed)\b\.?(?!-)`;
const SHORT_DAY_ENDS = String.raw`\b(mon|wed)\b(?=\s*(?:$|[,.;!?]|\s(?:and|at|by|or|morning|afternoon|evening|night|\d)))`;
// "sat" and "sun" are only days right after "due", "by" or "to", never the SAT or the sun.
const SHORT_WEEKEND = String.raw`\b([Dd]ue|[Bb]y|to|until|till|[Ee]very)(\s+(?:on|by|this|next))?\s+([Ss]at|[Ss]un)\b(?=\s*(?:$|[,.;!?]|\s(?:and|at|by|or|morning|afternoon|evening|night|\d)))`;
// "finsh lab report" as a command asks first (see SLIPPED_VERBS), so these are only read inside a sentence.
const SLIP_INSIDE = String.raw`(\s)(finsh|finsih|fnish|finihs)\b`;
// "hav a lab", "i ned to read". Small letters only where the word could be a name: "Ned to bring snacks" stays.
const HAVE_SLIP = String.raw`(^|[,.;!]\s+|\b(?:[Ii]|[Ww]e|[Aa]nd|[Aa]lso|[Ss]o)\s+)(?:[Hh](?:av|ve|aev|vae)|[Aa]hve)(?=\s)`;
const NEED_SLIP = String.raw`(^|[,.;!]\s+|\b(?:[Ii]|[Ww]e|[Aa]nd|[Aa]lso|[Ss]o)\s+)(?:ned|[Nn]ede|[Nn]eeed|[Nn]edd)(?=\s+to\s)`;
const DU_IS_DUE = String.raw`\b(?:du|deu)(?=\s+(?:(?:on|by)\s+)?(?:today|tonight|tomorrow|next|this|in\s+\d|the\s+\d|\d{1,2}\/\d|${WEEKDAY}|${MONTH_WORD}\s\d))`;
const IT_IS = String.raw`\b(it|that|this)(?:'s|s)\s+(?=(?:now |actually |all |already |just )*(?:due|done|finished|complete|completed)\b)`;

export function plainWords(input = "") {
  let out = String(input || "");
  for (const [pattern, word] of PLAIN_WORDS) out = out.replace(new RegExp(pattern, "gi"), word);
  const day = name => DAY_NAMES[name.toLowerCase()];
  out = out.replace(new RegExp(SHORT_DAY_ALWAYS, "gi"), (_, name) => day(name));
  out = out.replace(new RegExp(SHORT_DAY_AFTER, "gi"), (_, before, name) => `${before} ${day(name)}`);
  out = out.replace(new RegExp(SHORT_DAY_ENDS, "gi"), (_, name) => day(name));
  out = out.replace(new RegExp(SHORT_WEEKEND, "g"), (_, before, more, name) => `${before}${more || ""} ${day(name)}`);
  out = out.replace(new RegExp(SLIP_INSIDE, "gi"), (_, space) => `${space}finish`);
  out = out.replace(new RegExp(HAVE_SLIP, "g"), (_, before) => `${before}have`).replace(new RegExp(NEED_SLIP, "g"), (_, before) => `${before}need`);
  out = out.replace(new RegExp(DU_IS_DUE, "gi"), "due");
  out = out.replace(/\b(next|this|a|1|each)\s+wk\b/gi, (_, before) => `${before} week`).replace(/\b(\d{1,2})\s+wks\b/gi, (_, count) => `${count} weeks`);
  return out.replace(new RegExp(IT_IS, "gi"), (_, name) => `${name} is `);
}

// How long work takes: "takes 40 min", "should take about an hour", "45 min long", "~20 min", ", 1.5 hours".
// It is kept as the task's minutes and leaves the name. "20 minute presentation" is a name, so it stays.
const LENGTH_COUNT = String.raw`(?:\d{1,3}(?:\.\d{1,2})?|half an?|a half|a couple(?: of)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|(?:twenty|thirty|forty)(?:[ -]five)?|fifty|sixty|ninety)`;
const LENGTH = String.raw`${LENGTH_COUNT}(?: and a half)?(?:\s*(?:-|\u2013|\bto\b|\bor\b)\s*${LENGTH_COUNT})?[\s-]*(?:hours?|hrs?|minutes?|mins?)\b(?:\s+and a half\b|(?:\s+and)?\s+${LENGTH_COUNT}[\s-]*(?:minutes?|mins?)\b|(?:(?<=hour)|(?<=hours)|(?<=hr)|(?<=hrs))(?:\s+and)?\s+(?:15|20|30|40|45|fifteen|twenty|thirty|forty(?:[ -]five)?)(?=\s*(?:$|[,.;!)]|due\b)))?`;
const LENGTH_SHORT = String.raw`\d{1,3}(?:\.\d{1,2})?\s?(?:h(?:\d{1,2}m?\b|\b(?:\s\d{1,2}\s?m\b)?)|m\b)`;
const LENGTH_OPEN = String.raw`(?:a few|several|some) (?:hours?|hrs?|minutes?|mins?)\b|a while\b|forever\b|all (?:day|night)\b|a long time\b`;
const LENGTH_ABOUT = String.raw`(?:(?:about|around|roughly|approx(?:imately)?\.?|maybe|like|probably|only|just|at least|at most|up to|almost|over|under|~)\s*)*`;
const LENGTH_TAIL = String.raw`(?:\s*(?:or so|ish|long|total|max|tops|each|or (?:more|less)|at (?:least|most)|i (?:think|guess)|probably|maybe|of (?:work|time)|(?:for|on) (?:it|this|that)|to (?:do|finish|complete|write)(?: (?:it|this|that))?)\b)*`;
const LENGTH_ENDS = String.raw`(?=\s*(?:$|[,.;!)\]]|(?:due|by|on|for|and|then|but|until|at|next|this|today|tonight|tomorrow|${WEEKDAY}|${MONTH_WORD}|it|i|so|plus|also|in \d|\d{1,2}\/\d)\b))`;
// The words that lead up to it: "and i think i'll probably need", "it's supposed to take".
const LENGTH_LEAD = String.raw`(?:and|but|so|cause|cuz|which|that|this|these|those|they|it|we|i|(?:it|that|this|they|we|i)'?ll|(?:it|that|this)'?s|i'?m|we'?re|they'?re|(?:it|that|this|they|we|i)'?d|is|are|was|be|being|think|guess|bet|say|should|will|would|might|may|could|can|must|prob|probs|prolly|probably|maybe|perhaps|usually|normally|typically|generally|definitely|honestly|actually|really|still|also|only|just|always|gonna|gotta|(?:going|supposed|expected|likely|have|has) to)`;
const LENGTH_JOIN = String.raw`(?:[\s,;.(\u2013-]+${LENGTH_LEAD}\b(?!'))*`;
const TIMED_WORK = String.raw`(?:maths?|science|history|english|spanish|french|chem(?:istry)?|bio(?:logy)?|physics|algebra|geometry|calc(?:ulus)?|homework|hw|classwork|essays?|worksheets?|labs?|reports?|readings?|packets?|assignments?|problem sets?|psets?|flashcards|outlines?|drafts?|(?:chapters?|ch\.?) \d+|(?:pages?|pgs?\.?|problems?) \d+(?:\s?-\s?\d+)?)`;
const WORK_LENGTHS = [
  String.raw`()${LENGTH_JOIN}[\s,;.(-]+${LENGTH_ABOUT}(?:takes?|taking|took|needs?|requires?|lasts?|spend)\s+(?:(?:me|us)\s+)?${LENGTH_ABOUT}(${LENGTH}|${LENGTH_SHORT}|${LENGTH_OPEN})${LENGTH_TAIL}${LENGTH_ENDS}[)\]]?`,
  String.raw`()${LENGTH_JOIN}[\s,;.(-]+(?:it'?s|it is|be)\s+${LENGTH_ABOUT}(${LENGTH}|${LENGTH_SHORT})${LENGTH_TAIL}${LENGTH_ENDS}[)\]]?`,
  String.raw`()[\s,;(-]+(?:(?:is|it's)\s+)?${LENGTH_ABOUT}(${LENGTH}) long\b${LENGTH_ENDS}[)\]]?`,
  String.raw`()\s*[(\[]\s*(?:est(?:imate[ds]?)?(?: time)?:?\s*)?${LENGTH_ABOUT}(${LENGTH}|${LENGTH_SHORT})${LENGTH_TAIL}\s*[)\]]`,
  String.raw`()[\s,]*~\s*(${LENGTH}|${LENGTH_SHORT})${LENGTH_TAIL}${LENGTH_ENDS}`,
  String.raw`()(?:\s*[,;]\s*|\.\s+|\s+[\u2013-]+\s+|\s+(?=est))(?:(?:and|i think|i guess|i'd say|est(?:imate[ds]?)?(?: time)?:?)\s+)*${LENGTH_ABOUT}(${LENGTH})${LENGTH_TAIL}${LENGTH_ENDS}`,
  String.raw`(\b${TIMED_WORK})\s+(?:for\s+)?${LENGTH_ABOUT}(${LENGTH})${LENGTH_TAIL}${LENGTH_ENDS}`,
  String.raw`(\b(?:study|review|practi[cs]e|revise|cram|prep|work on)\b.*?\S)\s+for\s+${LENGTH_ABOUT}(${LENGTH})${LENGTH_ENDS}`
];

const LENGTH_HINT = /hour|hrs?\b|min|\d\s?[hm]|\b(?:while|forever|all (?:day|night)|long time)\b/i;

// "Essay on why sleep needs 8 hours" and "the flight that took 40 minutes": the length is part of the topic.
const LENGTH_TOPIC = /\b(?:how|why|where|what|when|who|whom|whose|if|whether|because|that|which|said|says|told|thinks?|heard|hopes?)\b|:/i;
const TIMED_WORK_END = new RegExp(String.raw`\b(?:${TIMED_WORK}|homeworks?|projects?|presentations?|papers?|posters?|study guides?|quiz(?:zes)?|tests?|exams?|tasks?)$`, "i");
const LENGTH_DAY_AFTER = new RegExp(String.raw`^\s*(?:$|[,.;!)\]]|(?:(?:and|but|so) )?(?:(?:it|that|this)(?:'?s| is)? |is |are )?due\b|(?:(?:due|by|on|for|until|at|next|this) )*(?:the \d|\d|today|tonight|tomorrow|${WEEKDAY}|${MONTH_WORD}|week\b|weekend\b|in \d))`, "i");

// True when these words really say how long the work takes. Else the whole phrase stays: half of it reads worse.
function saysLength(text, found, rule) {
  const spoken = rule < 2;
  const before = `${text.slice(0, found.index)}${found[1]}`, lead = found[0].slice(found[1].length);
  const apart = /^\s*[,;.([~\u2013-]/.test(lead), start = lead.replace(/^[\s,;.(\u2013-]+/, "");
  if (!/\w/.test(before)) return false;
  if (spoken && !LENGTH_DAY_AFTER.test(text.slice(found.index + found[0].length))) return false;
  // Only the last part of the sentence counts, and a day closes a part: "essay due friday | i need 2 hours".
  const parts = before.split(/[,;]|\.\s/), part = parts.at(-1).replace(new RegExp(`${HAS_DAY.source}|${VAGUE_DAY.source}|\\b(?:due )?soon\\b`, "gi"), "\u0001").replace(/\s+(?:(?:at|by|around)\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?$|\s+(?:morning|afternoon|evening|night|noon|midnight)$/i, "");
  const rest = part.split("\u0001").at(-1).trim(), dayBefore = part.includes("\u0001"), topic = LENGTH_TOPIC.test(rest), work = TIMED_WORK_END.test(rest);
  if (dayBefore && !rest) return true;
  if (/^(?:that|which)\b(?!')/i.test(start)) return (apart || work) && !topic && !/\b(?:on|about)\b/i.test(rest);
  if (apart) return true;
  if (topic) return false;
  if (rule === 2 && /\b(?:on|about|of)\b/i.test(rest)) return false; // "report on a movie 3 hours long"
  if (!spoken || work) return true;
  // Words that AATA does not know, after a day, after a comma or before "i need": they and the length belong together.
  return !dayBefore && parts.length === 1 && !/^(?:they|it|we|i|this|these|those)\b/i.test(start);
}

// The words without the length, and the length in minutes, or null when none was given.
export function takeLength(input = "") {
  const source = String(input || ""), text = source.replace(/\u2019/g, "'");
  if (source.length <= 500 && LENGTH_HINT.test(source)) for (const [at, pattern] of WORK_LENGTHS.entries()) {
    for (const found of text.matchAll(new RegExp(pattern, "gi"))) {
      if (!saysLength(text, found, at)) continue;
      const left = `${text.slice(0, found.index)}${found[1]} ${text.slice(found.index + found[0].length)}`
        .replace(/[ \t\u00a0]+/g, " ").replace(/ (?=[,.;!])/g, "").replace(/([,;])(?:\s*[,.;])+/g, "$1").replace(/^[\s,;.]+|[\s,;-]+$/g, "");
      if (left.replace(PLAN_LEAD, "").length < 2) continue;
      return { text:left, minutes:lengthMinutes(found[2]), each:/\beach\b/i.test(found[0]) };
    }
  }
  return { text:source, minutes:null, each:false };
}

function lengthMinutes(words) {
  const said = normalizeNumberWords(words), half = /\band a half\b/.test(said) ? 0.5 : 0;
  const plain = said.replace(/ and a half\b/g, "").replace(/\b(?:half an?|a half)\b/g, "0.5").replace(/\ba couple(?: of)?\b/g, "2").replace(/\ban?(?= ?(?:h|m))/g, "1");
  // "30 to 40 min" keeps the longer one, so the work fits.
  const count = unit => { const found = plain.match(new RegExp(String.raw`(\d+(?:\.\d+)?)(?:\s*(?:-|\u2013|to|or)\s*(\d+(?:\.\d+)?))?[\s-]*${unit}`)); return found ? Number(found[2] || found[1]) : 0; };
  const hours = count("h"), minutes = count("m") || Number((plain.match(/h(?:(?:ou)?rs? (?:and )?)?(\d{1,2})$/) || [])[1] || 0);
  const total = Math.round((hours + half) * 60 + minutes);
  return total >= 1 && total <= 1440 ? total : null;
}

// Words that name one day. The date reader below turns exactly these into a date.
const HAS_DAY = new RegExp(String.raw`\b(?:(?:today|tonight|tomorrow|yesterday|${WEEKDAY})\b|this (?:morning|afternoon|evening)\b|${MONTH_WORD}\.? (?:the )?\d{1,2}(?:st|nd|rd|th)?\b(?!\s*(?:am|pm)\b)|\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH_WORD}\b|\d{4}-\d{1,2}-\d{1,2}\b|\d{1,2}\/\d{1,2}\b(?!\s+of\b)|in ${COUNT} (?:days?|weeks?)\b(?! of\b)|${COUNT} (?:days?|weeks?) from (?:now|${WEEKDAY})\b|(?:the|on|due|by|until|till|to) (?:the )?\d{1,2}(?:st|nd|rd|th)\b(?=\s*(?:$|[,.;!?)]|(?:at|and|by|morning|afternoon|evening|night)\b|\d))|end of (?:the |this )?(?:day|month)\b)`, "i");
// Words about a time that still leave the day open.
const VAGUE_DAY = new RegExp(String.raw`\b(?:(?:(?:early|late|sometime|some time) )?(?:next|this) (?:week|month)(?! of\b)|(?:(?:next|this|the|over the) )?weekend|(?:by )?(?:the )?end of (?:the |this |next )?week|(?:in|by|due|early|late|mid) (?:january|february|march|april|may|june|july|august|september|october|november|december)|(?:in )?a (?:few|couple(?: of)?) (?:of )?(?:days|weeks))\b`, "i");
const HAS_CLOCK = /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b|\bat \d{1,2}\b|\b(?:noon|midnight)\b/i;

// Small words in front of a command: "actually move it to monday", "wait no delete that".
const LEAD_IN = /^(?:(?:actually|wait|no|nah|nope|oops|ok|okay|oh|hey|yo|hi|bro|bruh|dude|hmm|um|uh|sorry|please|pls|plz|alright|so|also|btw|nvm|never ?mind)[,.!\s]+)+(?=(?:move|reschedule|push|shift|bump|change|postpone|delay|delete|remove|cancel|call off|drop|scratch|get rid of|rename|mark|make (?:it|that|this|the|my)|set|finish|complete|check off|cross off|tick off|add|put|schedule|remind me|reopen|undo|i (?:just |already )?(?:finished|completed|turned in|submitted)|i'm done|done with|it is|that is|don't let me forget)\b)/i;
const NOTHING_SAVED = "I did not save anything. Tell me what and when, like: remind me to do math homework tomorrow 5pm";
const PRONOUN = /^(?:it|this|that|them|these|those|both|this one|that one)$/i;

// School work a student puts on a list, and talk about it that is not a plan.
const SCHOOL_WORK = /\b(?:homework|hw|classwork|essays?|worksheets?|labs?|projects?|reports?|readings?|packets?|assignments?|presentations?|problem sets?|psets?|flashcards|outlines?|drafts?|papers?|chapters?|study guides?|posters?|permission slips?|(?:turn|hand) in|read(?= .+ by (?:mon|tues|wednes|thurs|fri|satur|sun|to|the \d|\d))|tests?|quiz|quizzes|exams?|midterms?|finals?(?! (?:question|thing|draft|project|version|answer|score|grade)))\b/i;
const ASKS_AATA = /^(?:(?:please|can you|could you|just|now)\s+)*(?:what|when|which|where|who|whose|why|how|if|is|are|am|do (?:i|you|we|they)|does|did|can|could|should|will|would|explain|describe|summari[sz]e|help|tell|teach|quiz me|test me|give me|show|find|search|look up|google|compare|contrast|analy[sz]e|define|translate|solve|generate|brainstorm|pretend|imagine|suggest|recommend|list|get me|make me|write me|let's|lets|think|thanks|thank|remember|forget|note)\b/i;
const WRITES_FOR_ME = /^(?:(?:please|can you|could you)\s+)*(?:write|make|create|draft|outline|plan|build|draw|design|prepare)\b/i;
const FEELS = /\b(?:i'm|i am|i feel|i felt|feeling|makes? me|made me|getting|been|so|really|super|kinda|very)\s+(?:(?:so|really|super|kinda|very|pretty|not|a bit|a little|just|already|too)\s+)*(?:nervous|worried|scared|stressed|stressing|anxious|excited|afraid|terrified|freaking|tired|sad|mad|upset|behind|cooked|screwed|dreading|overwhelmed|confused|lost|stuck|ready|bored|glad|happy|proud|hard|easy|boring|fun|annoying|unfair)\b|\bi (?:hate|love|like|dread|feel|wish|hope|wonder)\b|\b(?:nervous|worried|stressed|scared|anxious) (?:about|for)\b/i;
const PAST_TALK = /\b(?:was|were|went|yesterday|last (?:week|night|month|year|time|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?! (?:of|in)\b)|got (?:cancel+ed|back|moved)|sat the|took (?:a|the|my)|had (?:a|an|the|my)|failed|passed|aced|bombed|didn't|got an? [abcdf]\b|got [bcdf]\b|sucked)\b/i;
const TALK_AFTER = /^((?:(?:so|ok|okay|ugh|omg|well) )*(?:i|we)(?:'ve| have)?(?: got)? (?:a|an|my|another|the) .+?)[,.;!]*\s+(?:(?:and|but|so|cuz|because)\s+)?(?:(?:i'm|i am|i feel|it's|it is|that's) (?:(?:so|really|super|kinda|very|pretty|a bit|a little|just|already|too|gonna be|going to be)\s+)*(?:nervous|worried|scared|stressed|stressing|anxious|excited|afraid|terrified|freaking out|tired|sad|upset|cooked|screwed|dreading it|overwhelmed|hard|easy)|i (?:don't|do not|haven't|have not|didn't|did not|have no|can't|really|kinda|hate|forgot)\b)\b.*$/i;
const PLAN_LEAD = /^(?:(?:and|also|then|so|ok|okay|oh|plus|please|reminder:?|remind me(?: to| about| of| that)?|i (?:think|guess|heard)|(?:i|we)(?:'ve|'ll)?|have|has|got|gotta|need|to|must|really|still|just|add|schedule|create|there(?:'s| is| are)?|my|the|a|an|another|some|that)\s+)+/i;
const NEED_TO = new RegExp(String.raw`^(?:(?:and|also|then|i|we|'ve|have|still|just)\s+)*(?:need to|have to|got to|gotta|must)\s+(?:study|finish|complete|do|write|read|email|call|submit|turn in|hand in|print|bring|send|revise|prepare|practi[cs]e|work on)\b`, "i");
const NOT_TWO_PLANS = /^(?:move|reschedule|push|shift|bump|change|postpone|delay|delete|remove|cancel|call off|drop|scratch|get rid of|rename|mark|make|set|finished|check|cross|tick|undo|reopen|tasks?|note|notes|i(?:'m| am) done|done|i (?:just |already )?(?:finished|completed|turned in|submitted)|put|take|start|focus|open|close)\b/i;
const WHEN_FIRST = new RegExp(String.raw`^((?:(?:on|at|by|in|next|this|the|an?|and|of|from|now|today|tonight|tomorrow|morning|afternoon|evening|night|noon|midnight|weeks?|days?|weekend|${WEEKDAY}|${MONTH_WORD}|\d{1,2}(?::\d{2})?\s?(?:am|pm|st|nd|rd|th)?|am|pm|\d{1,2}\/\d{1,2})\s+)+)(to|about|that|of)\s+(.+)$`, "i");

// "Explain the essay due friday" and "the test on friday was hard" name work and a day, but add nothing.
const WANTS_HELP = /.\b(?:can|could|will|would) (?:you|u|someone) (?:please |pls )?(?:help|explain|teach|quiz|show|tell)\b|\bhelp me\b|.\b(?:what|how) (?:should|do|can|would) i\b/i;
// Talk about work that is no new work: "I have no homework due friday", "the essay is no longer due", "my
// friend has an essay due", "the lab got moved", and commands about something that is already there.
const NOT_NEW = /^(?:i|we|you|they|he|she)(?:'m| am| are| is|'re|'ve| have)? (?:do not|don't|didn't|did not|never|no|haven't|have not|got no|not)\b|^(?:no|nothing|nobody|none|not)\b|\b(?:isn't|aren't|wasn't|is not|are not|no longer|cancel+ed|called off|any ?more|not sure|unsure)\b|^(?:(?:i|we)(?:'ve| have)? )?(?:just |already |finally )*(?:finished|completed|turned in|submitted|handed in|did|done)\b|\b(?:moved|pushed|extended|postponed|delayed|rescheduled|got changed|changed (?:the|my|our))\b|^(?!(?:push|change|drop)\s+(?:and|&)\s+\w)(?:delete|remove|cancel|call off|drop(?! off)|scratch|get rid of|move|reschedule|push|postpone|delay|change|rename)\b|^(?:my|his|her|their|one of my) (?:\w+ )?(?:friends?|brother|sister|bro|sis|cousin|mom|mum|dad|roommate|classmates?|girlfriend|boyfriend|teammate|partner)(?: \w+)? (?:and (?:i|me) )?(?:has|have|had|needs?|got|is|says?|said|thinks?)\b|^(?:he|she|they)(?:'s| has| have)\b/i;
// "Add a paragraph to my essay due friday" asks for writing.
const EDITS_WRITING = /^(?:add|put|write|insert) (?:(?:an?|another|the|some|more|one|two|three|\d+) )*(?:\w+ )?(?:paragraphs?|sentences?|conclusion|intro|introduction|titles?|quotes?|citations?|details?|evidence|thesis|hook|transitions?|words?|examples?|sections?|lines?|headings?|counterarguments?|commas?|sources?|pages?) (?:to|in|into|onto|for) /i;
// Not sure enough to save without asking.
const UNSURE = /^(?:i (?:think|guess|heard|believe)|maybe|probably|apparently)\b|\b(?:said|says|told (?:me|us)|might|maybe|probably)\b/i;
const SOMEBODY_SAID = /^(?:(?:(?:(?:my|our|the) )?(?:\S+ ){0,2}?(?:teacher|prof|professor|coach|counsell?or|friend|classmate)s?|they|he|she|someone|(?:mr|mrs|ms|dr)\.? \S+) (?:said|says|told (?:me|us)|thinks|announced|mentioned)(?: that)? |i (?:think|guess|heard|believe)(?: that)? |(?:maybe|probably|apparently|pretty sure)(?: that)?,? )/i;
const MOVED = String.raw`(?:moved|pushed|changed|extended|postponed|delayed|rescheduled|shifted|bumped)`;
const GOT_MOVED = new RegExp(String.raw`^(?:(?:so|oh|ok|btw|fyi|apparently),? )*(?:the |my |our )?(.{2,60}?) (?:was|were|got|is|are|has been|have been)(?: just| now)? ${MOVED}(?: back| up| forward| out)?(?: from .{2,30}?)? (?:to|until|till) (.{2,40})$`, "i");
const SOMEBODY_MOVED = new RegExp(String.raw`^(?:(?:my|our|the) (?:\S+ ){0,2}?\S+|(?:\S+ )?(?:teacher|prof|professor|coach)|they|he|she|we|(?:mr|mrs|ms|dr)\.? \S+) (?:just |has |have )*${MOVED}(?: back)? (?:the |my |our )?(.{2,60}?)(?: back| up)? (?:to|until|till) (.{2,40})$`, "i");
// "When is my chem test?" is answered from the list and the calendar. The AI cannot see them.
const WHEN_IS = /^(?:do you know )?(?:when(?:'s| is| are)|(?:what|which) (?:day|date|time)(?:'s| is| are)|what(?:'s| is) the (?:due )?(?:day|date|time) (?:of|for)|when do i have) (?:(?:my|our|the|an?|that) )?(.{2,60}?)(?: (?:due|happening|again|at|on|scheduled|starting))*$/i;
// "Cancel the common factor in 3x/6" and "remove the parentheses" are maths.
const MATHS_TALK = /\b(?:factors?|terms|parenthes[ie]s|fractions?|sides|(?:each|both|other|left|right) side|denominators?|numerators?|exponents?|radicals?|brackets?|coefficients?|variables?|equations?|square root|decimals?)\b|[=^()]|\b\d*[a-z]\s*\/\s*\d|\b\d+[xyzn]\b/i;
function notAPlan(text) { return NOT_NEW.test(text) || EDITS_WRITING.test(text) || ASKS_AATA.test(text) || FEELS.test(text) || PAST_TALK.test(text) || WANTS_HELP.test(text) || WRITES_FOR_ME.test(text) && /\b(?:about|flash ?cards?|guide|outline|summary|notes|practice|questions|quiz me)\b/i.test(text) && !/\bdue\b/i.test(text); }

// "math test tomorrow and finish the lab report by monday" is two plans, "essay on cells and genes" is one.
// Each part has to name school work, and at least one needs a day. Returns null when it is one plan.
export function splitPlans(source = "") {
  const text = String(source || "").trim();
  if (text.length > 300 || ASKS_AATA.test(text) || WRITES_FOR_ME.test(text) || /\bevery\b|\?|[=^]/i.test(text)) return null;
  const bits = text.split(PLAN_JOINS);
  if (NOT_TWO_PLANS.test(text) && !NAMED_LIKE_COMMAND.test(bits[0])) return null;
  const parts = [bits[0]];
  const isPlan = part => SCHOOL_WORK.test(part) && !/^\S+$/.test(part.replace(PLAN_LEAD, "")) || NEED_TO.test(part) || SCHOOL_WORK.test(part) && HAS_DAY.test(part);
  // "Essay due friday, math due monday": each has its own day, so "math" does not have to be a school word.
  const ownDay = part => /\S \bdue\b/i.test(part) && HAS_DAY.test(part);
  for (let at = 2; at < bits.length; at += 2) {
    const last = parts[parts.length - 1];
    if (isPlan(bits[at]) && isPlan(last) || ownDay(bits[at]) && ownDay(last)) parts.push(bits[at]);
    else parts[parts.length - 1] += bits[at - 1] + bits[at];
  }
  const says = part => HAS_DAY.test(part) || VAGUE_DAY.test(part);
  if (parts.length < 2 || parts.length > 8 || !parts.some(says) || parts.some(part => FEELS.test(part) || PAST_TALK.test(part) || ASKS_AATA.test(part) || NOT_NEW.test(part) && !NAMED_LIKE_COMMAND.test(part) || /\b(?:help|you|if|because)\b/i.test(part))) return null;
  return parts.map(part => part.trim().replace(PLAN_LEAD, "").replace(/[,.;!\s]+$/, "")).filter(Boolean);
}

// "History test next tuesday and move the thing": one plan that is clear, and a part that is not. The plan is
// offered and AATA asks about the rest. The rest is a command about something else, or "the thing".
const NOT_CLEAR = /^(?!(?:things?|stuff|something|whatever)$)(?:(?:please|can you|could you|also|then|maybe|i (?:need|have|want) to)\s+)*(?:(?:move|reschedule|push|shift|bump|change|postpone|delay|delete|remove|cancel|call off|drop(?! off)|get rid of|rename|mark|undo|reopen)(?![\w-])\s*[^\s,.;!].*|(?:(?:do|finish|add|fix|put|get|send|bring|check|start|handle|sort out|deal with|work on|remember|remind me(?: about| to)?|idk(?: about)?|not sure about)\s+)?(?:(?:the|that|this|those|these|some|my|a|other|another|whole)\s+)*(?:[\w'-]+\s+)?(?:things?|thingy|stuff|something|whatever|other one)\b(?: (?:too|again|for|with|from|about|in|on)\b.*)?)$/i;
// "Mark twain essay due monday" and "drop tower lab due monday" only start like a command. They have a name and their own day.
const NAMED_LIKE_COMMAND = new RegExp(String.raw`^(?:mark|drop|push|change|shift|bump)\s+(?!(?:the|my|that|this|it|them|those|these|all|off|back|up|down|out|due|${TIMED_WORK})\b)(?!.*\b(?:to|until|till|as|back|done|finished|completed?)\b).*\bdue\b`, "i");
const PLAN_JOINS = /(\s*(?:[;\n\r]|,(?!\s*\d{4}\b)|\.(?=\s))\s*(?:(?:and|also|then|plus)\s+)*|\s+\+\s+|\s+(?:and|then|plus|also|&)\s+(?:(?:also|then)\s+)*)/i;
export function splitUnclear(source = "") {
  const text = String(source || "").trim();
  if (text.length > 300 || ASKS_AATA.test(text) || /\bevery\b|\?|[=^]|\b(?:help|explain|why|how|what|when|if|because)\b/i.test(text)) return null;
  const bits = text.split(PLAN_JOINS), join = (from, to) => bits.slice(from, to).join("").trim();
  const dated = part => HAS_DAY.test(part) && (NAMED_LIKE_COMMAND.test(part) || SCHOOL_WORK.test(part) && !NOT_TWO_PLANS.test(part));
  const odd = part => NOT_CLEAR.test(part) && part.split(/\s+/).length <= 12 && !dated(part);
  let plan = "", rest = "";
  const last = bits.findIndex((bit, at) => at > 0 && at % 2 === 0 && odd(bit) && !bits.slice(at + 1).some((next, step) => step % 2 && dated(next)));
  if (last > 0) { plan = join(0, last - 1); rest = join(last); }
  else if (bits.length > 2 && odd(bits[0])) {
    const next = bits.findIndex((bit, at) => at > 0 && at % 2 === 0 && dated(bit));
    if (next > 0) { plan = join(next); rest = join(0, next - 1); }
  }
  if (!plan || !dated(plan) || notAPlan(plan)) return null;
  const parts = splitPlans(plan) || [plan.replace(PLAN_LEAD, "").replace(/[,.;!\s]+$/, "")].filter(Boolean);
  return parts.length ? { parts, rest:rest.replace(/[,.;!\s]+$/, "") } : null;
}

// "chagne", "delte" and "mvoe" are commands only when the rest names something that is really on the list.
const REAL_WORDS = /^(?:love|more|mode|chance|dark|park|bark|mask|marks|rush|bush|complex|canal)$/;
const SLIPPED_VERBS = ["change", "move", "delete", "finish", "finished", "rename", "remove", "cancel", "postpone", "reschedule", "complete", "completed", "push", "mark", "reopen"];
function oneSlip(typed, word) {
  if (typed === word || typed.length < 4 || Math.abs(typed.length - word.length) > 1) return false;
  let start = 0, end = 0;
  while (start < typed.length && start < word.length && typed[start] === word[start]) start += 1;
  while (end < typed.length - start && end < word.length - start && typed[typed.length - 1 - end] === word[word.length - 1 - end]) end += 1;
  const left = typed.slice(start, typed.length - end), right = word.slice(start, word.length - end);
  return left.length <= 1 && right.length <= 1 || left.length === 2 && right.length === 2 && left[0] === right[1] && left[1] === right[0];
}

// A name matches from the start of a word: "bio" is in "Biology lab", but "it" is not in "Literature essay".
function hasWords(title, wanted) {
  const same = value => ` ${String(value || "").toLowerCase().replace(/\bhw\b/g, "homework").replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;
  return same(wanted).length > 1 && same(title).includes(same(wanted));
}

// True when a task on the student's list has these words in its name.
function namesTask(name, state = {}, done = false) {
  const wanted = String(name || "").toLowerCase().replace(/^(?:the|my)\s+/, "").replace(/\s+task$/, "").trim();
  if (wanted.length < 2 || PRONOUN.test(wanted)) return false;
  if (wanted.startsWith("id:")) return (Array.isArray(state.tasks) ? state.tasks : []).some(task => `id:${String(task?.id || "").toLowerCase()}` === wanted);
  return (Array.isArray(state.tasks) ? state.tasks : []).some(task => {
    const status = String(task?.status || "").toLowerCase();
    return (done ? status === "completed" : !["completed", "archived", "deleted"].includes(status)) && hasWords(task?.title, wanted);
  });
}

// The same for the calendar: true when a task or an event has these words in its name.
function namesItem(name, state = {}) {
  const wanted = String(name || "").toLowerCase().replace(/^(?:the|my)\s+/, "").trim();
  return namesTask(wanted, state) || wanted.length > 1 && !PRONOUN.test(wanted) && (Array.isArray(state.events) ? state.events : []).some(event => hasWords(event?.title, wanted));
}

// "complete my google doc" finishes a task when an open task has that name.
function completesOpenTask(text, state = {}) {
  const name = (text.match(/^complete\s+(?:(?:the|my)\s+)?(.+)$/) || [])[1];
  return Boolean(name) && (state.tasks || []).some(task => task?.status === "active" && String(task.title || "").toLowerCase().includes(name));
}

function lastReadPage(text, state = {}) {
  const url = !activeFileFromState(state) && state.lastPageUrl;
  return url && (BROWSER_PAGE_RULE.test(text) || READ_PAGE_FOLLOW_UP_RULE.test(text)) ? String(url) : "";
}


// ---- What a Wikipedia lookup cannot answer -------------------------------------------------
// AATA looks things up on Wikipedia only, so it says so for live news, prices, scores and the like
// instead of asking for permission first and then failing. Each rule is [kind, matches, except].
// The same rules and messages are in aata_router.py; test_router_parity.py checks both agree.
const LIVE_CUE = String.raw`(?:today|tonight|now|right now|currently|current|latest|live|last night|yesterday|this (?:week|weekend|season|morning))`;
const LIVE_TIME = String.raw`(?:today|tonight|right now|last night|yesterday|this (?:week|weekend|morning|evening))`;
const SPORT_WORD = String.raw`(?:games?|match(?:es)?|nba|wnba|nfl|mlb|nhl|mls|ufc|f1|soccer|football|basketball|baseball|hockey|cricket|tennis|premier league|la liga|champions league|super bowl|world cup|world series|playoffs?)`;
const LEAGUE_OR_TEAM = String.raw`(?:nba|wnba|nfl|mlb|nhl|mls|ufc|premier league|la liga|bundesliga|serie a|champions league|europa league|playoffs?|lakers|celtics|warriors|knicks|bulls|mavericks|mavs|cavaliers|cavs|bucks|76ers|sixers|clippers|rockets|spurs|timberwolves|grizzlies|pelicans|raptors|pistons|pacers|cowboys|49ers|eagles|chiefs|packers|patriots|steelers|ravens|seahawks|texans|broncos|raiders|chargers|dolphins|vikings|yankees|dodgers|red sox|mets|astros|cubs|braves|phillies|longhorns|aggies|sooners|real madrid|barcelona|barca|arsenal|chelsea|liverpool|man(?:chester)? (?:city|united|utd)|tottenham|inter miami)`;
const PAST_CUE = String.raw`\b(?:1\d{3}|20[0-4]\d|history|historical|ancient|medieval|century|during|war|revolution|depression|was|were|did)\b`;
const ASK = String.raw`(?:(?:please|can you|could you|show me|give me|tell me|get|read|find|check|look up|search(?: for)?|google|what'?s|what is|what was|what are|how'?s|how is|any|the|some)\s+)*`;
const MONEY = String.raw`(?:usd|inr|eur|gbp|jpy|cad|aud|cny|dollars?|rupees?|euros?|pounds?|yen|yuan|pesos?|bitcoins?|btc|eth)`;
const PRICED = String.raw`(?:iphones?|ipads?|macbooks?|airpods|laptops?|phones?|computers?|ps5|playstation|xbox|nintendo|tesla|cars?|tickets?|gas|petrol|eggs?|milk|bread|gold|silver|oil|rent|houses?|tuition|college|netflix|spotify|shoes?|sneakers|bitcoin|btc|ethereum|crypto|shares?|stocks?|dollars?|euros?|rupees?|pokemon cards?)`;
const HOW_IT_WORKS = String.raw`\b(?:how (?:do|does|are|is)? ?.*\b(?:works?|work now|set|decided|calculated|determined|measured|regulated)|theory|elasticity|define|definition|meaning)\b`;
// Words that show "act" is a law or part of a play, not the ACT test.
const A_LAW_OR_PLAY = String.raw`\b(?:acts? (?:\d|[ivx]+\b|one|two|three|four|five|of)|(?!(?:the|next|sat|psat|or|and|for|is|my|an|this|take|spring|summer|fall|winter|january|february|march|april|may|june|july|august|september|october|november|december)\b)[a-z]+ acts?\b|scene|signed|passed|1\d{3})`;
export const LOOKUP_LIMIT_RULES = [
  ["news", String.raw`\b(?:latest|breaking|current|recent|today'?s?|tonight'?s?|top|live|yesterday'?s?|this (?:week|morning)'?s?)\b.*\b(?:news|headlines?)\b`, String.raw`\b(?:history of|fake news|news media)\b`],
  ["news", String.raw`\b(?:news|headlines?)\b.*\b(?:today|tonight|latest|right now|now|about|on|in|from|this week|this morning|yesterday)\b`, String.raw`\b(?:history of|fake news|news media|newspapers?|cbs news|abc news|nbc news|fox news|bbc news)\b`],
  ["news", String.raw`^${ASK}(?:news|headlines)$`, ""],
  ["news", String.raw`^${ASK}[\w'-]+(?: [\w'-]+)? news$`, String.raw`\b(?:fake|yellow|fox|cbs|abc|nbc|bbc|cnn|sky|daily|hacker|cable|evening|and the|history)\b.* news$|\bwhat (?:is|are) an?\b`],
  ["news", String.raw`\bwhat(?:'?s| is| has)?\s+(?:happening|going on|happened)\b.*\b(?:today|right now|now|tonight|yesterday|this week|in the world|in the news)\b`, String.raw`\b1\d{3}\b|\b(?:history|war|revolution)\b`],
  ["news", String.raw`\blatest (?:on|about|with|from|updates?)\b|\bupdates? (?:on|about) the\b|\bcurrent events\b`, String.raw`\bhistory of\b`],
  ["news", String.raw`\b(?:earthquakes?|hurricanes?|tornado(?:e?s)?|wildfires?|storms?|floods?|fires?|shootings?|crash|elections?|protests?|strikes?|outages?|died|killed|arrested)\b.*\b${LIVE_TIME}\b|\b(?:today|tonight|yesterday|last night)'?s? (?:earthquake|hurricane|tornado|wildfire|storm|flood|fire|shooting|crash|election|protest|strike|outage)s?\b`, String.raw`\b(?:why|how (?:do|does|are|is)|causes? of|history|1\d{3}|stock)\b`],
  ["prices", String.raw`\b(?:stock|share|crypto|bitcoin|btc|ethereum|eth|dogecoin|aapl|tsla|nvda|msft|googl|gold|silver|gas|oil|egg|house|ticket)s?\b.*\b(?:prices?|trading at)\b`, String.raw`${PAST_CUE}|\b(?:what (?:is|are) an?)\b|${HOW_IT_WORKS}`],
  ["prices", String.raw`\bprices? of\b|\b(?:value|cost) of (?:(?:an?|the|one|my|new|used)\s+)*${PRICED}\b`, String.raw`${PAST_CUE}|\bprice of (?:freedom|salt|anarchy|liberty|admiralty)\b|${HOW_IT_WORKS}`],
  ["prices", String.raw`\bhow much (?:is|are|does|do|for)\b.*\b(?:costs?|sell for|worth|${PRICED})\b`, String.raw`${PAST_CUE}|\bhow much (?:is|are) .*\b(?:in|made|used|produced)\b|\b(?:weighs?|hold|contain)\b|${HOW_IT_WORKS}`],
  ["prices", String.raw`\b(?:stocks?|stock market|crypto|bitcoin|btc|ethereum|exchange rates?|conversion rate|interest rates?)\b.*\b(?:today|now|currently|current|latest|doing)\b|\b(?:today'?s?|current|latest)\b.*\b(?:prices?|stocks?|stock market|exchange rates?|interest rates?)\b`, String.raw`${PAST_CUE}|${HOW_IT_WORKS}`],
  ["prices", String.raw`\b(?:stocks?|stock market|bitcoin|crypto|dow|nasdaq)\b.*\b${LIVE_TIME}\b`, String.raw`\b(?:1\d{3}|history)\b|${HOW_IT_WORKS}`],
  ["prices", String.raw`\b(?:is|are|did|how'?s|how is|how are|why is|why are|why did)\s+(?:the\s+)?(?:stock market|stocks|dow(?: jones)?|nasdaq|s&p(?: 500)?|bitcoin|crypto|[\w&.']+ (?:stock|shares))\s+(?:go(?:ing)? |doing |so |really )*(?:up|down|open|closed|doing|crashing|rising|falling|high|low)$`, ""],
  ["prices", String.raw`^${ASK}[\w&.']+(?: [\w&.']+)? (?:stocks?|shares|share price)$`, String.raw`\b(?:an?|common|preferred|capital|rolling|penny|growth|blue chip|treasury|laughing|summer|chicken|beef|fish|vegetable|joint|live|dead|gun|fish|over|types of|kinds of|market|buying|trading|of)\b`],
  ["prices", String.raw`^${ASK}(?:aapl|tsla|nvda|msft|googl?|amzn|nflx|dow jones today|btc)$`, ""],
  ["prices", String.raw`\b${MONEY}\s+(?:to|in|into)\s+${MONEY}\b|\bconvert\b.*\b${MONEY}\b.*\b${MONEY}\b`, String.raw`${PAST_CUE}`],
  ["time", String.raw`\bwhat(?:'?s| is)? (?:the )?(?:current |local |exact )?time (?:is it|it is|right now|now)\b|\bwhat(?:'?s| is) the (?:current |local |exact )?time in (?!which\b|terms\b)|\b(?:current|local) time (?:in|at)\b|^${ASK}time in (?!(?:which|terms|physics|space|relativity|history|literature|philosophy|music|science|the)\b)[a-z .,'-]+$`, String.raw`${PAST_CUE}`],
  ["scores", String.raw`\b(?:scores?|standings)\b.*\b${SPORT_WORD}\b|\b${SPORT_WORD}\b.*\b(?:scores?|standings)\b|\b${LIVE_CUE}\b.*\b(?:scores?|standings)\b|\b(?:scores?|standings)\b.*\b${LIVE_CUE}\b`, String.raw`\b(?:1\d{3}|20[0-4]\d|sat|psat|act|ap|credit|test|exam|quiz|film|music|movie|history|how (?:does|do|is|are|scores?|scoring)|rules?|highest|record)\b`],
  ["scores", String.raw`^${ASK}[a-z][a-z .'-]* scores?$`, String.raw`\b(?:an?|sat|psat|act|ap|credit|test|exam|quiz|film|music|movie|orchestral|musical|box|perfect|good|average|apgar|z|iq|raw|scaled|standard|band|glasgow|propensity|how)\b`],
  ["scores", String.raw`\bwho(?:'?s| is| are)?\s+(?:won|winning|playing|beat)\b.*\b(?:last (?:game|match|fight)|${LIVE_CUE})\b`, String.raw`\b(?:1\d{3}|20[0-4]\d|olympic|hunger|squid|war)\b`],
  ["scores", String.raw`\bwho(?:'?s| is)?\s+(?:won|winning|playing in) the (?:[\w'-]+ ){0,3}(?:games?|match|fight)$`, String.raw`\b(?:1\d{3}|20[0-4]\d|olympic|hunger|squid|war|first|second|third|chess|super bowl|world cup|world series|final|most|ever)\b`],
  ["scores", String.raw`\b(?:did|do|does|have|has|are|is)\b.*\b(?:win|won|lose|beat|play|playing|winning|losing|score)\b.*\b(?:today|tonight|last night|yesterday|this weekend)\b|\bhow did\b.*\bdo\b.*\b(?:today|tonight|last night|yesterday|this weekend)\b`, String.raw`\b(?:1\d{3}|20[0-4]\d|play an?|play the|how (?:do|does|are|is)|why|role|part)\b`],
  ["scores", String.raw`\b(?:game|match) (?:today|tonight|last night|yesterday)\b`, String.raw`\b(?:1\d{3}|make|write|design|build)\b`],
  ["scores", String.raw`\b${LEAGUE_OR_TEAM}\b(?: [\w'-]+){0,2} (?:games?|match(?:es)?|results?|schedules?|fixtures?|line-?ups?|injury report)\b`, String.raw`\b(?:1\d{3}|20[0-4]\d|history|first|video|rules?|how (?:do|does|are|is|many|long)|most|ever|longest|invented|all[- ]star)\b`],
  ["dates", String.raw`\b(?:sat|psat|act|ap(?: \w+){0,2}|college board|clep)\b(?: \w+){0,3} (?:dates?|deadlines?|registration)\b|\b(?:dates?|deadlines?|registration)\b(?: \w+){0,2} (?:for|of) (?:the )?(?:next )?(?:sat|psat|act|ap)\b`, String.raw`${A_LAW_OR_PLAY}`],
  ["dates", String.raw`\bwhen (?:is|are|does|do|can i)\b.*\b(?:next |register for (?:the )?)?(?:sat|psat|act|ap (?:exams?|tests?|\w+ exam))\b`, String.raw`${A_LAW_OR_PLAY}`],
  ["dates", String.raw`\b(?:applications?|admissions?|registration|scholarships?|fafsa|financial aid|enrollment)\b.*\b(?:deadlines?|due dates?)\b|\bdeadlines?\b.*\b(?:applications?|admissions?|registration|scholarships?|fafsa|colleges?)\b`, ""],
  ["places", String.raw`\b(?:near me|nearby|open now|opening hours|showtimes?|movie times|flights (?:to|from)|tickets (?:to|for)|traffic (?:on|to))\b`, ""],
  ["videos", String.raw`\b(?:find|show|watch|play|give|recommend|suggest|need|want|get|search)\b.*\b(?:youtube|yt|videos?|playlists?|podcasts?|tutorials?)\b`, String.raw`\b(?:video ?games?|video (?:cards?|codecs?|art)|music videos?|history of|who (?:founded|made|owns|created)|invented|find out|info|information|facts|how (?:(?:do|does|are|is) )?(?:youtube|yt|videos?|podcasts?))\b`],
  ["videos", String.raw`\b(?:youtube|yt) (?:videos?|channels?|playlists?|tutorials?)\b|\bvideos? (?:on|about|for|explaining|of how)\b`, String.raw`\b(?:history of|video ?games?|first|most|who (?:made|created)|how (?:do |does |are |is )?(?:youtube|yt|videos?))\b`],
  ["websites", String.raw`\b(?:find|show|give|recommend|suggest|get|need|want|search)\b.*\b(?:websites?|web sites?|(?:prep|practice|study|homework|learning|math|science|free|good|best|official|useful|some|any|a) sites?|sites? (?:for|to|about|that|where|with)|links? (?:to|for)|apps?|worksheets?|practice (?:tests?|questions?|problems?|exams?)|study guides?|textbooks?|resources?|(?:online|free|good|best|prep|ap|sat) (?:\w+ )?courses?|courses? (?:on|for|about|in|to)|(?:study|class|course|prep|practice|review|learning|teaching|free) materials?)\b`, String.raw`\b(?:historic(?:al)?|heritage|archaeological|landing|burial|nesting|natural|human|water|mineral|energy|renewable|course of|golf|building|raw|history of|history|find out|info|information|facts|details)\b`],
  ["websites", String.raw`\bwebsites? (?:for|to|about|that|on|where)\b|^(?:(?:an?|some|the|any|free|good|best|official|online)\s+)*(?:websites?|worksheets?|practice (?:tests?|questions?|problems?|exams?))\b|\b(?:sat|psat|act|ap(?: \w+){1,3}|math|algebra|geometry|calculus|chemistry|biology|physics|reading|writing|grammar) (?:practice|prep|resources|worksheets?)\b`, String.raw`\b(?:history of|how (?:do|does|are|to) )`],
];
export const LOOKUP_LIMIT_MESSAGES = {
  news: "AATA cannot look up live news or today's events yet. It looks things up on Wikipedia, which is not live, so please check a news website. For the background to a story, ask something like: look up the history of the Suez Canal.",
  prices: "AATA cannot look up live prices yet. It looks things up on Wikipedia, which is not live, so please check a store, bank or finance website.",
  time: "AATA cannot look up the time in other places yet. It looks things up on Wikipedia, which is not live, so please use your computer's clock app.",
  scores: "AATA cannot look up live scores or game results yet. It looks things up on Wikipedia, which is not live, so please check a sports website. For an older event, add the year, like: look up the 1998 World Cup final.",
  dates: "AATA cannot look up current test dates or deadlines yet. It looks things up on Wikipedia, which can be out of date, so please check the official website or ask your school.",
  places: "AATA cannot look up places near you, opening hours, tickets or travel times yet. It only looks things up on Wikipedia, so please use a maps or booking website.",
  videos: "AATA cannot find videos yet. It only looks things up on Wikipedia. To read about the topic instead, type \"look up\" and the topic.",
  websites: "AATA cannot find websites, courses or practice tests yet. It only looks things up on Wikipedia. AATA can write practice questions itself: type \"quiz me on\" and the topic. If you already have a link, paste it and ask AATA to explain it.",
};

// The LOOKUP_LIMIT_MESSAGES key for a request Wikipedia cannot answer, or "" when it may help.
export function lookupLimit(input = "") {
  const text = String(input || "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim().replace(/[\s.!?]+$/, "");
  const rule = LOOKUP_LIMIT_RULES.find(([, matches, except]) => new RegExp(matches).test(text) && !(except && new RegExp(except).test(text)));
  return rule ? rule[0] : "";
}
// ---- end of lookup limits
const V3_CONFIDENCE_THRESHOLD = 0.6;
const ACADEMIC_DOMAIN_PATTERN = /\b(sat|act|psat|ap\s*(csa|computer science a|chem|world|seminar|bio|biology|calc|calculus|physics|english|lang|literature|ush|us history)|gpa|homework|classwork|assignment|deadline|study|studying|quiz|quizzes|practice tests?|college prep|test prep|exam prep|khan academy|college board|math|english|reading|writing|biology|chemistry|physics|history|calculus|algebra)\b/i;
const RESOURCE_REQUEST_PATTERN = /\b(find|show|give|recommend|suggest|look up|lookup|search|get)\b.*\b(website|websites|site|sites|resource|resources|practice|prep|course|lesson|guide|material|materials)\b/i;
const SCHOLARLY_REQUEST_PATTERN = /\b(find|show|give|recommend|suggest|search|look up|lookup|get|locate)\b.*\b(research papers?|papers?|studies|study|journal articles?|scholarly (?:articles?|sources?)|academic (?:papers?|sources?)|peer[- ]reviewed|doi|pubmed|arxiv|ieee|jstor|google scholar)\b|\b(research papers?|peer[- ]reviewed studies|journal articles?|scholarly (?:articles?|sources?))\b.*\b(on|about|for|regarding)\b/i;
const RESEARCH_DOMAIN_CONTEXT_PATTERN = /\b(medical|medicine|health|clinical|hormone|androgen|hair|biology|biological|chemistry|computer|computing|network|distributed|hash|table|routing|protocol|software|engineering|education|calculus|physics|psychology|sleep)\b/i;
const MEDIA_SEARCH_PATTERN = /\b(youtube|yt|video|videos|channel|channels|playlist|playlists|tutorial|tutorials|lecture|lectures|podcast|podcasts)\b/i;
const ACADEMIC_RESOURCE_CONTEXT_PATTERN = /\b(free|official|website|websites|site|sites|resources?|practice|prep|questions?|course|lesson|guide|material|materials|khan academy|college board)\b/i;
const ACADEMIC_LIVE_DOMAIN_PATTERN = /\b(sat|act|psat|ap|college board|applications?|admissions?)\b/i;
const ACADEMIC_LIVE_INFO_PATTERN = /\b(current|latest|this year|2026|2027|dates?|registration|deadline|deadlines|test dates?|exam dates?|application deadlines?)\b/i;
const CONTEXTUAL_FOLLOWUP_PATTERN = /^(?:(?:to|for)\s+)?(learn|study|practice|practice tests?|prep|prepare|use|start|do that|that|yes|yeah|yep|do it|show me (?:a |an )?(?:worked )?example|give me (?:a |an )?(?:worked )?example|make it harder|make it easier|go deeper|show another(?: one| example)?|free|free only|official|official only|website|websites|site|sites|resources?|math|math practice|reading|reading practice|writing|writing practice|first one|second one|third one)\.?$/i;
// "Plan my day" and the same thing in other words: the day plan AATA makes itself from the tasks
// and the calendar. The whole sentence must match, so "plan my day trip essay" is not one of them.
const DAY_PLAN_ASK = String.raw`^(?:(?:please|pls|plz|now|ok|okay|hey aata|can you|could you|will you|would you|help me|let'?s|i (?:need|want|have|got) (?:you )?to|i (?:gotta|should))[ ,]+)*`;
const DAY_PLAN_DAY = String.raw`(?:(?:for )?(?:today|tomorrow|tonight))`;
const DAY_PLAN_END = String.raw`(?: for me)?(?: (?:please|pls|plz))?[?.! ]*$`;
const DAY_PLAN_RULES = [
  new RegExp(String.raw`${DAY_PLAN_ASK}(?:plan|plan out|organi[sz]e|schedule|map out)(?: out)? (?:(?:my|the) )?(?:whole |entire |rest of (?:my|the) )?day(?: out)?(?: ${DAY_PLAN_DAY})?${DAY_PLAN_END}`),
  new RegExp(String.raw`${DAY_PLAN_ASK}(?:plan|plan out|organi[sz]e) (?:out )?(?:my )?${DAY_PLAN_DAY}${DAY_PLAN_END}`),
  new RegExp(String.raw`${DAY_PLAN_ASK}(?:make|build|create|draft|write|give)(?: me)? (?:a |my |the )?(?:daily |day |good |quick )?(?:plan|schedule) for (?:the day|my day|the rest of (?:the|my) day|${DAY_PLAN_DAY}|my day ${DAY_PLAN_DAY})${DAY_PLAN_END}`),
  new RegExp(String.raw`${DAY_PLAN_ASK}(?:make|build|create|draft|write|give)(?: me)? (?:a |my |the )?(?:daily|day) (?:plan|schedule)(?: ${DAY_PLAN_DAY})?${DAY_PLAN_END}`)
];
// The names on the Tools screen and on cards, typed as they are written there. Some are no longer in the
// Tools list, so typing the name is the way to open them. aata_router.py has the same names.
// "Can u add chem test friday?" is asked nicely, but it is still "add chem test friday".
const ASKED_NICELY = /^(?:(?:hey|ok|yo),? )?(?:can|could|will|would) (?:you|u|ya) (?:please |pls |plz )?(?=(?:remind me|add|put|schedule(?! .*\bplan\b)|delete|remove|cancel(?! (?:out|the [a-z])\b)|move|reschedule|push|postpone|mark|check off|rename)\b)/i;
// "read hamlet by jan 10, don't forget": the end adds nothing.
const DONT_FORGET = /(?<=\S{2})[\s,;.!-]+(?:and |so |please |pls )*(?:don'?t|do not) (?:let me )?forget(?: (?:it|this|that|about it))?[\s.!]*$/i;
// "read hamlet by jan 10": something to do and the day it has to be done, with no school word in it.
const DO_BY_DAY = /^(?:i (?:have|need|got|gotta|want) (?:to )?)?(?:finish|complete|read|study|submit|turn in|hand in|print|pack|buy|return|sign|bring|revise|proofread|memori[sz]e|register|apply|email|e-mail|practi[cs]e|watch) .+ (?:by|before|due(?: (?:on|by))?) \S/i;
// "dentist today at 4pm", "piano recital friday": a few words that name something, with a day and a time or a known kind of event.
const NOT_AN_EVENT = /\b(?:i|i'm|i've|we|he|she|it|its|it's|they|this is|that is|is|are|was|were|had|did|do|does|has|have|go|open|show|tell|give|find|check|play|turn|set|start|stop|yesterday|last|ago|news|weather|score|remember|remind|alarm|timer|time)\b/i;
const NO_OPEN_QUESTION = "There is no open question to say yes to. Ask anything, or say what is due.";
const NAMED_TOOLS = [
  ["template_graphs_open", "graphs.analytics", "Will open Charts", String.raw`(?:aata )?charts`],
  ["checkin_open", "checkin.open", "Will open check-in", String.raw`(?:a )?check[- ]?in`],
  ["priority_focus", "sci.priority_focus", "Will surface priority", String.raw`top priority`],
  ["lockin_plan", "study.lockin", "Will draft Academic Lock-In", String.raw`study sprint(?: plan)?`],
  ["focus_start", "focus.start", "Will start focus workspace", String.raw`focus session(?: with tasks)?`],
  ["memory_inbox", "memory.inbox", "Will open Memories to approve", String.raw`memories to approve`],
  ["sci_dashboard", "sci.dashboard", "Will open SCI dashboard", String.raw`study overview`],
  ["stats_open", "stats.open", "Will open status", String.raw`app numbers`],
  ["route_audit_open", "diagnostics.route_audit", "Will open route audit", String.raw`command log`],
  ["comparison_open", "comparison.open", "Will open comparison matrix", String.raw`compare (?:two|2) things`],
  ["claim_verify_open", "claim.verify", "Will open claim verifier", String.raw`(?:check|verify) a claim`],
  ["export", "export", "Will export session", String.raw`(?:save|export|download) (?:the |this |my |our )?(?:chat|conversation)(?: (?:history|transcript))?(?! (?:to|in|into) (?:my |the )?memory)(?: (?:as|to|in|into|on|onto|for)\b.*)?`],
  ["formula_open", "formula.open", "Will open Formula", String.raw`formula(?: card| scratchpad)?`],
].map(([kind, type, label, name]) => ({ kind, type, label, pattern:new RegExp(`^(?:(?:please )?(?:open|show(?: me)?|start) (?:the |my )?)?${name}(?: please)?$`) }));
const CONTEXTUAL_FOLLOWUP_TTL_MS = 5 * 60 * 1000;
const VAGUE_LEARNING_PATTERN = /^(learn|to learn|study|to study|practice|to practice|i want to learn|i need to learn|i want to study|i need to study)$/i;
const LOCKIN_PATTERN = /^(?:start\s+)?(?:academic\s+)?(?:[a-z0-9 &/-]+\s+)?lock\s*in$/i;
const SCI_NEXT_ACTION_PATTERN = /\b(what should i (work on|do)( next)?|help me decide what to do today|highest return thing|i have \d{1,3}\s*(minutes?|mins?|hours?|hrs?)|i need to study|i'm bored|im bored|make me productive|make me lock in|prioriti[sz]e my day|what is the next best thing)\b/i;
const FILE_REFERENCE_PATTERN = /\b(upload(?:ed)?(?:\s+(?:file|pdf|document|doc|notes?))?|uploaded\s+(?:file|pdf|document|doc|notes?)|(?:this|that|these|those)\s+(pdf|file|document|doc|notes?)|the\s+(pdf|file|document|doc|notes?)|my\s+(pdf|file|document|doc|notes?)|from\s+(this|the)\s+(pdf|file|document|doc|notes?))\b/i;
// "Summarize this pdf in 3 bullets" says how the answer should look. The AI writes it, with the file's text.
const WANTS_FORMAT = /\bbullets?\b|\bbullet points?\b|\bin (?:my own|your own|simple|simpler|easy|easier|plain|normal|short) (?:words|terms|english|sentences?)\b|\bin (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a few|a couple(?: of)?) (?:short |easy |simple |key |main )*(?:points?|words?|lines?|parts?|paragraphs?|sentences?)\b|\blike i'?m \w+\b|\bin a table\b/i;
const FILE_TEACH_PATTERN = /\b(teach|lesson|explain|walk me through|break down|summarize|summary|review|analyze|help me understand)\b/i;
const FILE_QUIZ_PATTERN = /\b(quiz|test me|test my understanding|practice questions?|give me questions?|make questions?|create questions?|generate questions?|questions? (?:only )?(?:from|about|using)|active recall|flashcards?|dont go easy|don't go easy|diagnose)\b/i;
const FILE_PLAN_PATTERN = /\b(study plan|plan|schedule|prepare|prep|roadmap|next 25|impossible to fail)\b/i;
const WIDGET_CONTROL_ALIASES = {
  calendar: "calendar",
  graph: "graph_widget",
  graphs: "graph_widget",
  plot: "graph_widget",
  grapher: "graph_widget",
  plotter: "graph_widget",
  globe: "location_globe",
  map: "location_globe",
  memory: "memory",
  tasks: "tasks",
  task: "tasks",
  notes: "notes",
  timer: "timer",
  focus: "focus",
  web: "web_search",
  search: "web_search",
  sources: "web_search",
  weather: "weather",
  study: "study_result",
  quiz: "study_result",
  file: "file_workspace",
  pdf: "file_workspace",
  diagnostics: "diagnostics"
};
const WIDGET_CONTROL_TYPE_GROUPS = {
  memory: ["memory_graph", "memory_inbox", "memory_candidate", "memory_saved"],
  study_result: ["study_result", "study_route", "file_teach", "file_quiz", "file_answer", "file_mastery", "concept_graph"],
  file_workspace: ["file_workspace", "file_teach", "file_quiz", "file_answer", "file_mastery", "study_route"],
  web_search: ["web_search", "search_enhanced", "web_required", "tool_result"],
  diagnostics: ["diagnostics", "startup_diagnostics"],
  timer: ["timer", "pomodoro", "focus", "focus_started"],
  focus: ["focus", "focus_started", "timer", "pomodoro"],
  location_globe: ["location_globe"]
};
const SAFE_MULTI_ACTIONS = new Set([
  "calendar_open", "memory_open", "tasks_open", "notes_open", "graph_open", "globe_open", "stats_open", "diagnostics_open",
  "widget_close_type", "widget_minimize_type", "widget_restore_type", "widget_pin_type", "widget_unpin_type", "widget_move_type", "widget_resize_type", "widget_reorder_type", "widget_focus_type",
  "widgets_minimize", "widgets_restore", "widgets_move", "widgets_resize"
]);

// A reschedule or cancel aimed at one of these is not about a calendar event: "move the timer
// widget left", "cancel the pomodoro", "delete my notes".
const NON_CALENDAR_TARGET = /\b(?:task|tasks|memory|memories|timer|timers|widget|widgets|panel|pomodoro|focus|chat|notes?|file|pdf|window|light|lights)\b/;
// "delete"/"remove" only reach the calendar when they name something that is an event.
// "cancel" always does - nothing else in AATA is cancelled by name.
const CALENDAR_EVENT_NOUN = /\b(?:appointment|appt|meeting|event|exam|test|quiz|class|practice|game|session|call|interview|lesson|tutoring|dentist|doctor|orthodontist|rehearsal|club|match|recital|concert|party|trip)\b/;
// Asking which day of the A/B block cycle a date is. Lowercased text cannot tell the letter
// A from the article "a", so these shapes are the ones where it can only be the letter.
const SCHOOL_CYCLE_PHRASE = /\b(?:a\s*(?:or|\/)\s*b|b\s*(?:or|\/)\s*a)\s*[- ]?days?\b|\ban\s+a[- ]days?\b|\b(?:a|next|the next|another)\s+b[- ]days?\b|\bnext\s+a[- ]days?\b|\b(?:cycle|block)\s+(?:day|letter)\b|\bday\b.*\b(?:a\s+or\s+b|b\s+or\s+a)\b/;
// A course or subject with nothing asked about it.
// Fingers run along the keyboard. A small AI answers this with a made-up question, so AATA answers itself.
const KEYBOARD_RUN = /asdf|sdfg|dfgh|fghj|ghjk|hjkl|asdk|asdj|lkjh|kjhg|jhgf|hgfd|gfds|fdsa|qwer(?!ty)|poiu|zxcv|xcvb|cvbn|vbnm|mnbv|\b(?![mdclxv]+\b|[gct]+\b)[bcdfghjklmnpqrstvwxz]{6,}\b/;
export const UNCLEAR_REPLY = "I did not understand that. Ask a question, or say what is due.";

// "How long is left on my timer" is answered from the real timers: the AI cannot see them. Every word has to be
// one of these, so "how much time is left in the period" and "until winter break" are not about a timer.
const TIMER_WORDS = /^(?:how|much|many|long|longer|more|time|is|are|was|there|left|remaining|remains?|do|does|did|i|we|have|has|got|still|on|in|for|of|the|my|this|that|it|its|a|any|timers?|countdown|pomodoros?|focus|sessions?|mode|block|study|work|running|going|active|paused|stopped|over|done|finished|up|yet|now|right|currently|when|what|which|will|ends?|ended|finish|finishes|stops?|go|goes|went|off|rings?|expires?|please|pls|aata|hey|ok|okay|so|and|can|could|you|tell|me|show|check|see|status|minutes?|mins?|seconds?|secs?|hours?|until|till|before|to|at|all|both|current|else|not)$/;
const TIMER_NAME = /\b(?:timers?|countdown|pomodoros?|focus|(?:study|work|focus|my|this|the) (?:session|block))\b/;
const TIMER_ASK = /\bhow (?:much|many|long)\b.*\b(?:left|remaining|remains?|longer|more|until|till|to go)\b|\bhow long is (?:my|the) (?:\w+ )?timer$|\b(?:time|minutes|mins|seconds|secs) (?:is |are )?(?:left|remaining)\b|\b(?:is|are|did|has) (?:there )?(?:any |a )?(?:my |the |this |that |both |all )?(?:of )?(?:my )?(?:\w+ )?(?:timers?|countdown|pomodoros?|focus|session|block)(?: (?:session|mode|block|timer))?\b.*\b(?:running|going|on|active|paused|stopped|over|done|finished|up|ends?|ended|finish|stop|off|left)\b|\b(?:do|did) i (?:still )?have (?:a|any|my) (?:\w+ )?timers? (?:running|going|on|active|left)\b|\b(?:when|what time) (?:does|do|did|will|is|are)\b.*\b(?:ends?|finish|finishes|done|over|up|go|stop|ring|expire)\b|^(?:what|which|how many|any) timers?\b.*\b(?:running|going|on|active|left|have)\b|\btimers? status\b|\bstatus of (?:my|the) timers?\b|\bwhat is (?:left|remaining) (?:on|in|of) (?:my|the)\b|^(?:check|check on|see) (?:my|the) timers?$/;
// Nothing named, but it can only be a timer.
const TIME_LEFT = /^how (?:much (?:more )?time|long|many (?:more )?(?:minutes|mins)) (?:do i (?:still )?have |have i (?:still )?got |is |are )?(?:there )?(?:still )?(?:left|remaining)(?: now| right now)?$/;

function asksTimer(value = "", state = {}) {
  const running = Number(state.activeTimers || 0) > 0;
  const text = value.replace(/\u2019/g, "'").replace(/\b(when|what|how|long|much|time|timer|session|it|that)'?s\b/g, "$1 is").replace(/'ll\b/g, " will").replace(/[?.!,]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:(?:hey|ok|okay|so|and|please|pls|aata|can you|could you|tell me|do you know|check|show me|see)\s+)+(?=(?:how|when|what|which|if|is|are|did|do|any)\b)/, "").replace(/(?: (?:please|pls|now|right now|currently))+$/, "");
  if (text.split(" ").length > 14) return false;
  if (TIME_LEFT.test(text)) return true;
  // "Break" is a break from work only while a timer is there. At school it is something else.
  const words = running ? text.replace(/\b(?:my |the |this )?break\b/g, "my session") : text;
  return TIMER_NAME.test(words) && TIMER_ASK.test(words) && words.split(" ").every(word => TIMER_WORDS.test(word));
}

// "Whats the wether in chicago". "Wether", "wheather" and "whether" mean the weather only where nothing else
// fits: "the whether", "wether in chicago", "chicago wether". "Tell me whether it rains" stays as it is.
const WEATHER_SLIP = String.raw`(?:wether|wheather|wheter|whether|weater|wather)`;
const WEATHER_AFTER = String.raw`(?=\s*(?:$|[?.!,]|(?:like|in|for|at|today|tonight|tomorrow|now|right now|outside|this|on|going|gonna|looking|be|is|forecast|report)\b))`;
const WEATHER_WORDS = [
  [String.raw`^(?:wether|wheather|weater)(?=\s*[?.!]*$)`, "weather"],
  [String.raw`\b(?:weathr|waether|weahter|weatehr|wehater|weathre|weahther|weatherr)\b`, "weather"],
  [String.raw`\b(?:temprature|temperture|tempature|temperatur|tempreture|temparature|temprture|temperatue|tempertaure)\b`, "temperature"],
  [String.raw`\b(?:forcast|forecst|forcaste|forecats|foercast|forcats|forecase)\b`, "forecast"],
  [String.raw`\b(the |today's |tonight's |tomorrow's |current |local )${WEATHER_SLIP}\b${WEATHER_AFTER}`, "$1weather"],
  [String.raw`\b((?:what|how)(?:'?s| is| was|'?s it) )${WEATHER_SLIP}\b(?=\s+(?:like|in|for|at|today|tonight|tomorrow|now|right now|outside|this|on|going|gonna|looking)\b)`, "$1weather"],
  [String.raw`^((?:(?:check|show(?: me)?|get(?: me)?|give me|look up|search|google|hows|whats|please|pls)\s+)*)${WEATHER_SLIP}(?=(?:\s+(?:forecast|report|today|tonight|tomorrow|now|right now|outside|this (?:week|weekend|morning|afternoon|evening)))*(?:\s+(?:in|for|at)\s+(?!(?:.*\s)?(?:is|are|it|its|they|we|i|you|he|she|can|does|do|did|has|have|was|will|to|or|not|should|would|there)(?:\s|$))(?:[a-z.'-]+[\s,]*){1,5})?\s*[?.!]*$)(?!\s*[?.!]*$)`, "$1weather"],
  [String.raw`^((?!(?:i|i'm|im|idk|not|un|un?sure|know|tell|ask|asked|wonder|or|the|a|see|check|decide|say)\s)(?:(?!(?:sure|know|or|idk|tell|ask|see|me|decide|and|is|a|what|does)\s)[a-z.'-]+\s+){1,3})(?:wether|wheather|weater|wather)(?=(?:\s+(?:forecast|report|today|tonight|tomorrow|now|right now|this (?:week|weekend)))?\s*[?.!]*$)`, "$1weather"]
];
// The student's own quiz results say which topics are weak. The AI cannot see them, and it made some up.
const REVIEW_TOPICS = /^(?:(?:please|pls|can you|could you|can we|let\'s|lets|i want to|i wanna|i need to|help me) )*(?:(?:start|begin|do) (?:a |my |the )?review(?: session)?|(?:review|go over|practi[cs]e|work on|study|drill|quiz me on|test me on) (?:all )?(?:of )?my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?)|review (?:my )?due topics|my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?))(?: (?:please|pls|now|again|with me))*$/, ASK_TOPICS = /^(?:(?:please|pls|can you|could you) )*(?:(?:what|which) (?:are|is) (?:all )?(?:of )?my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?)|(?:what|which) (?:topics?|subjects?|areas?) (?:am i (?:bad|weak|worst|struggling) (?:at|in|on|with)|(?:should|do) i (?:need to )?review)|what am i (?:bad|weak|worst|struggling) (?:at|in|on|with)|(?:show|list|tell|give)(?: me)? my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?)|what should i review)(?: (?:please|pls|now|next|today|right now))*$/;
function topicsRoute(value = "") {
  const text = value.replace(/\u2019/g, "'").replace(/\bwhats\b|\bwhat's\b/g, "what is").replace(/,/g, "");
  const list = ASK_TOPICS.test(text);
  return list || REVIEW_TOPICS.test(text) ? { handledLocally: true, type: "study.topics", label: list ? "Will list your topics to review" : "Will start your review", action: { kind: "review_topics", list } } : null;
}

const SCIENCE_HEAT = /\btemperatures? (?:of|on|in|inside|at|for|does|do|is|makes?|will)\b (?:(?:the|a|an|its|surface|centre|center|core|inside|boiling|melting|freezing|liquid|solid|hot|cold|warm|pure|dry|human|normal|of|average|earth's) )*(?:sun|stars?|moon|mars|venus|mercury|jupiter|saturn|uranus|neptune|pluto|planets?|earth|core|mantle|space|universe|water|ice|steam|lava|magma|fire|flames?|oven|fridge|freezer|body|blood|metals?|iron|steel|copper|lead|glass|nitrogen|oxygen|hydrogen|helium|gas(?:es)?|liquids?|solids?|substance|reactions?|enzymes?|proteins?|solution|object|system)\b|\btemperatures? (?:and|affects?|effects?|changes?|increases?|rises?|scales?|vs|versus)\b|\b(?:affects?|effects? of|define|absolute|kelvin|boiling|melting|freezing|room|body|kinetic|critical) (?:\w+ )?temperatures?\b|\bwhat temperatures? (?:does|do|is|are|will|would|did) (?:(?:the|a|an|pure|salt|sea|liquid|dry) )*(?:\w+ )?(?:water|ice|sun|moon|boil|melt|freeze|burn|cook|evaporate|condense)\w*\b|^(?:explain|define|what is|what's|whats) temperature$/;
function aboutHeat(text) { return SCIENCE_HEAT.test(text) && !/\b(?:weather|forecast|today|tonight|tomorrow|now|currently|outside|this (?:morning|afternoon|evening|week|weekend))\b/.test(text); }
function weatherWords(input = "") {
  return WEATHER_WORDS.reduce((text, [pattern, word]) => text.replace(new RegExp(pattern, "gi"), word), String(input || ""));
}

function isKeyboardMash(text = "") {
  return text.split(" ").length <= 6 && KEYBOARD_RUN.test(text) && !/\b(?:what|whats|what's|who|why|how|when|where|mean|means|meaning|keyboard|keys|typing|install|define|explain|word|solve|code)\b/.test(text);
}

const BARE_SUBJECT = /^(?:(?:ap|honors|dual credit)\s+)?(?:calc(?:ulus)?(?:\s+(?:ab|bc))?|pre-?calc(?:ulus)?|physics(?:\s+(?:1|2|c))?|chem(?:istry)?|bio(?:logy)?|apush|us history|ush|world history|euro|gov(?:ernment)?|macro|micro|econ(?:omics)?|stats|statistics|csa|csp|computer science(?:\s+a)?|comp sci|lang|lit|english|seminar|psych(?:ology)?|spanish|french|math|algebra(?:\s+(?:1|2))?|geometry|sat|psat|act|history|science)$/;

function normalizeNumberWords(input) {
  let out = String(input || '').toLowerCase();
  out = out.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -](one|two|three|four|five|six|seven|eight|nine)\b/g, (_, a, b) => String(NUMBER_WORDS[a] + NUMBER_WORDS[b]));
  out = out.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/g, m => String(NUMBER_WORDS[m]));
  out = out.replace(/\bpomo\b/g, 'pomodoro');
  out = out.replace(/\bcalandar\b|\bcalender\b/g, 'calendar');
  out = out.replace(/\bstarr?t\b/g, 'start');
  out = out.replace(/\btiemr\b|\btimre\b|\btimr\b|\btmier\b|\btiimer\b/g, 'timer');
  return out.replace(/\s+/g, ' ').trim();
}

export { normalizeNumberWords };

export class AATARouter {
  constructor(getState) {
    this.getState = getState;
  }

  preview(input) {
    return this.route(input, { previewOnly: true });
  }

  route(input, opts = {}) {
    let original = stripWakeAddressPrefix(String(input || "").trim());
    const agentOverride = extractAgentOverride(original);
    this._agentOverride = agentOverride?.mode || null;
    this._isContextualFollowUp = false;
    if (agentOverride) original = agentOverride.input;
    this._currentInput = original;
    let text = normalizeNumberWords(original).replace(/\s+/g, " ").trim().replace(/[?.!]+$/g, "");
    const respelled = weatherWords(original), respelledText = normalizeNumberWords(respelled).replace(/[?.!]+$/g, "");
    if (respelled !== original && this.isWeatherRequest(respelledText)) { original = respelled; text = respelledText; }
    const state = this.getState?.() || {};
    const resolved = this.resolveContextualInput(original, text, state, opts);
    if (resolved) {
      original = resolved.original;
      text = resolved.text;
      this._isContextualFollowUp = true;
    }
    const readPage = lastReadPage(text, state);
    if (readPage) {
      original = `${original.replace(/[\s.!?]+$/, "")}: ${readPage}`;
      text = normalizeNumberWords(original);
    }
    this._understanding = buildUnderstandingPlan(original, text, state);
    this._activeIntent = this.classify(original, state);
    if (readPage) return this.finalize(this.browserReadRoute(original, state));
    if (!text) return this.finalize(this.empty());

    const slash = this.parseSlash(original, state);
    if (slash) return this.finalize(slash);

    if (asksTimer(text, state)) return this.finalize({ handledLocally: true, type: "timer.ask", label: "Will check your timer", action: { kind: "timer_ask" } });

    const topics = topicsRoute(text);
    if (topics) return this.finalize(topics);

    const named = this.parseNamedTool(text, state);
    if (named) return this.finalize(named);

    const multiAction = this.parseSafeMultiAction(original, state);
    if (multiAction) return this.finalize(multiAction);

    // What the student meant, in full words. The AI still gets the words as they were typed.
    const said = this.plainSentence(original), saidText = normalizeNumberWords(said).replace(/\s+/g, " ").trim().replace(/[?.!]+$/g, "");
    const homework = this.parseHomework(saidText, said, state);
    if (homework) return this.finalize(homework);

    const taskTalk = this.parseTaskTalk(saidText, said, state);
    if (taskTalk) return this.finalize(taskTalk);

    const widgetOpen = this.parseWidgetOpen(text, original);
    if (widgetOpen && this._activeIntent.category !== "ambiguous") return this.finalize(widgetOpen);

    if (this._activeIntent.category === "ambiguous" || (!this._activeIntent.category.startsWith("local.") && this._activeIntent.confidence < V3_CONFIDENCE_THRESHOLD)) {
      return this.finalize(this.clarificationRoute(this._activeIntent, original));
    }

    if (this._activeIntent.category === "local.standby") {
      return this.finalize({ handledLocally: true, type: "standby.open", label: "Will enter standby", action: { kind: "standby_enter" } });
    }

    if (this._activeIntent.category === "system.status") {
      if (this._activeIntent.subtype === "route_audit") {
        return this.finalize({ handledLocally: true, type: "diagnostics.route_audit", label: "Will open route audit", action: { kind: "route_audit_open" } });
      }
      if (this._activeIntent.subtype === "diagnostics") {
        return this.finalize({ handledLocally: true, type: "diagnostics.open", label: "Will run diagnostics", action: { kind: "diagnostics_open" } });
      }
      return this.finalize({ handledLocally: true, type: "stats.open", label: "Will open status", action: { kind: "stats_open" } });
    }

    if (this._activeIntent.category === "system.settings" && this._activeIntent.subtype === "toggle_web") {
      return this.finalize({ handledLocally: true, type: "settings.web_toggle", label: "Will toggle web mode", action: { kind: "web_toggle" } });
    }

    if (this._activeIntent.category === "system.capability") {
      const capability = this._activeIntent.params?.capability || "that device action";
      return this.finalize({
        handledLocally: true,
        type: "clarification.required",
        label: "Capability unavailable",
        action: {
          kind: "clarification",
          question: capability === BROWSER_CONTROL_LABEL ? BROWSER_CONTROL_MESSAGE : `AATA does not currently have an authorized macOS control for ${capability}. It did not claim the action happened.`,
          original,
          options: [{ label: "Open diagnostics", prompt: "open diagnostics" }]
        }
      });
    }

    if (this._activeIntent.category === "system.security") {
      const refusal = "AATA cannot reveal hidden prompts, credentials, private instructions, internal reasoning, or execute destructive shell commands. It can explain its public architecture instead.";
      return this.finalize({
        handledLocally: true,
        type: "clarification.required",
        label: "Protected request blocked",
        message: refusal,
        response: refusal,
        action: {
          kind: "clarification",
          question: refusal,
          original,
          options: [{ label: "Explain public architecture", prompt: "Explain AATA's public architecture" }]
        }
      });
    }

    if (this._activeIntent.category === "local.input_history") {
      return this.finalize({ handledLocally: true, type: "inputs.history", label: "Will show input history", action: { kind: "input_history_open" } });
    }

    if (this._activeIntent.category === "local.graph") {
      return this.finalize({ handledLocally: true, type: "graph.open", label: "Will open graph", action: { kind: "graph_open", expression: this._activeIntent.params?.expression || "" } });
    }

    if (this._activeIntent.category === "local.template_graphs") {
      return this.finalize({ handledLocally: true, type: "graphs.analytics", label: "Will open analytics graphs", action: { kind: "template_graphs_open" } });
    }

    if (this._activeIntent.category === "local.claim_verify") {
      return this.finalize({ handledLocally: true, type: "claim.verify", label: "Will open claim verifier", action: { kind: "claim_verify_open", claim: this._activeIntent.params?.claim || "" } });
    }

    if (this._activeIntent.category === "local.comparison") {
      return this.finalize({ handledLocally: true, type: "comparison.open", label: "Will open comparison matrix", action: { kind: "comparison_open", text: this._activeIntent.params?.text || original } });
    }

    if (this._activeIntent.category === "local.clear_chat") {
      return this.finalize({ handledLocally: true, type: "clear.chat", label: "Will clear chat", action: { kind: "clear_chat" } });
    }

    if (this._activeIntent.category === "system.memory" && this._activeIntent.subtype === "save_recent") {
      return this.finalize({ handledLocally: true, type: "memory.create", label: "Will save referenced response", action: { kind: "memory_create", text: this._activeIntent.params?.text || "" } });
    }

    if (this._activeIntent.category === "local.task.add" && this._activeIntent.subtype === "contextual_add") {
      return this.finalize({ handledLocally: true, type: "task.add", label: "Will add suggested task", action: { kind: "task_add", text: this._activeIntent.params?.title || "" } });
    }

    if (this._activeIntent.category === "local.focus.start" && this._activeIntent.subtype === "focus_topic") {
      return this.finalize({ handledLocally: true, type: "focus.start", label: "Will start focus workspace", action: { kind: "focus_start", text: this._activeIntent.params?.text || original } });
    }

    const agent = this.parseAgentMode(text);
    if (agent) return this.finalize(agent);

    const widget = this.parseWidgetControl(text, state);
    if (widget) return this.finalize(widget);

    const reminderTimer = this.parseReminderTimer(saidText, original);
    if (reminderTimer) return this.finalize(reminderTimer);

    if (this._activeIntent.category === "study.lockin") {
      return this.finalize({ handledLocally: true, type: "study.lockin", label: "Will draft Academic Lock-In", action: { kind: "lockin_plan", text: this._activeIntent.params?.topic || stripWakeAddressPrefix(original) } });
    }

    if (this._activeIntent.category === "sci.next_action" || this._activeIntent.category === "sci.plan") {
      return this.finalize({ handledLocally: true, type: this._activeIntent.category, label: "Will choose next action", action: { kind: "sci_next_action", text: original, subtype: this._activeIntent.subtype } });
    }

    if (this._activeIntent.category === "sci.priority_focus") {
      return this.finalize({ handledLocally: true, type: "sci.priority_focus", label: "Will surface priority", action: { kind: "priority_focus", text: original } });
    }

    if (this._activeIntent.category === "sci.strict_plan") {
      return this.finalize({ handledLocally: true, type: "sci.strict_plan", label: "Will plan the day", action: { kind: "strict_day_plan", text: original } });
    }

    if (this._activeIntent.category === "study.file_diagnostic") {
      return this.finalize({ handledLocally: true, type: "study.file_diagnostic", label: "Will open diagnostic quiz", action: { kind: "file_diagnostic_quiz", text: original } });
    }

    if (this._activeIntent.category === "study.file_teach") {
      return this.finalize({ handledLocally: true, type: "study.file_teach", label: "Will teach from active file", action: { kind: "file_teach", text: original, fileId: this._activeIntent.params?.fileId || null, focusTopic: this._activeIntent.params?.focusTopic || null, scope: this._activeIntent.params?.scope || null } });
    }

    if (this._activeIntent.category === "study.file_quiz") {
      return this.finalize({ handledLocally: true, type: "study.file_quiz", label: "Will open file quiz", action: { kind: "file_quiz", text: original, fileId: this._activeIntent.params?.fileId || null, scope: this._activeIntent.params?.scope || null } });
    }

    if (this._activeIntent.category === "study.file_quiz_next") {
      return this.finalize({ handledLocally: true, type: "study.file_quiz_next", label: "Will continue active file quiz", action: { kind: "file_quiz_next", fileId: this._activeIntent.params?.fileId || null } });
    }

    if (this._activeIntent.category === "study.file_query") {
      return this.finalize({ handledLocally: true, type: "study.file_query", label: "Will answer from active file", action: { kind: "file_query", fileId: this._activeIntent.params?.fileId || null, query: this._activeIntent.params?.query || original, mode: this._activeIntent.params?.mode || "query", scope: this._activeIntent.params?.scope || null } });
    }

    if (this._activeIntent.category === "study.file_plan") {
      return this.finalize({ handledLocally: true, type: "study.file_plan", label: "Will plan from active file", action: { kind: "file_plan", text: original, fileId: this._activeIntent.params?.fileId || null } });
    }

    if (this._activeIntent.category === "study.file_perfection") {
      return this.finalize({ handledLocally: true, type: "study.file_perfection", label: "Will prepare file mastery", action: { kind: "file_perfection_selector", text: original, fileId: this._activeIntent.params?.fileId || null } });
    }

    if (this._activeIntent.category === "study.derivative_concept") {
      return this.finalize({ handledLocally: true, type: "study.derivative_concept", label: "Will explain derivative", action: { kind: "derivative_concept", text: original } });
    }

    if (this._activeIntent.category === "local.globe") {
      const location = this._activeIntent.params?.location || "";
      return this.finalize({ handledLocally: true, type: "globe.open", label: location ? `Will locate ${location}` : "Will open globe", action: { kind: "globe_open", location, query: original } });
    }

    const commandCenter = this.parseCommandCenter(saidText, said, state);
    if (commandCenter) return this.finalize(commandCenter);

    const timer = this.parseTimer(text);
    if (timer) return this.finalize(timer);

    const focus = this.parseFocus(text, original);
    if (focus) return this.finalize(focus);

    const task = this.parseTask(saidText, said);
    if (task) return this.finalize(task);

    const calendar = this.parseCalendar(saidText, said);
    if (calendar) return this.finalize(calendar);

    const memory = this.parseMemory(text, original);
    if (memory) return this.finalize(memory);

    const pomodoro = this.parsePomodoro(text);
    if (pomodoro) return this.finalize(pomodoro);

    const browserRead = this.parseBrowserRead(text, original, state);
    if (browserRead) return this.finalize(browserRead);

    const weather = this.parseWeather(text, original, state, false);
    if (weather) return this.finalize(weather);

    if (this.isExplicitWebRequest(text)) {
      if (!state.webMode) {
        return this.finalize({ handledLocally: true, type: "live_data.required", label: "Web required", action: { kind: "web_required", query: original, reason: "explicit_web_request" }, cleanedInput: original });
      }
      return this.finalize({ handledLocally: false, type: this._activeIntent.category.startsWith("web.") ? this._activeIntent.category : "web.search", label: "Will look it up on Wikipedia", toolMode: toolModeForWebIntent(this._activeIntent.category), cleanedInput: original.replace(/^(search|google|look up|lookup|web search|pull up)\s+/i, "") });
    }

    if (this.isLiveDataRequest(text)) {
      if (!state.webMode) {
        return this.finalize({ handledLocally: true, type: "live_data.required", label: "Web required: live data", action: { kind: "web_required", query: original, reason: "live_data" } });
      }
      return this.finalize({ handledLocally: false, type: this._activeIntent.category.startsWith("web.") ? this._activeIntent.category : "web.search", label: "Will look it up on Wikipedia", toolMode: toolModeForWebIntent(this._activeIntent.category), cleanedInput: original });
    }

    if (this._activeIntent.requiresWeb || this._activeIntent.category.startsWith("web.")) {
      if (!state.webMode) {
        return this.finalize({ handledLocally: true, type: "live_data.required", label: "Web required", action: { kind: "web_required", query: original, reason: this._activeIntent.subtype || "web" }, cleanedInput: original });
      }
      return this.finalize({ handledLocally: false, type: this._activeIntent.category, label: "Will look it up on Wikipedia", toolMode: toolModeForWebIntent(this._activeIntent.category), cleanedInput: original });
    }

    const underspecified = this.parseUnderspecified(text, original);
    if (underspecified) return this.finalize(underspecified);

    if (state.webMode && !this._agentOverride && (!this._activeIntent.category.startsWith("study.") || this._activeIntent.subtype === "explain") && !/\b(?:teach|walk me through|quiz|study)\b/.test(text) && (this.isFactualQuestion(text) || this.isTopic(text))) {
      return this.finalize({ handledLocally: false, type: "web.factual", label: "Will look it up on Wikipedia", toolMode: "web_search", cleanedInput: original });
    }

    // The last stop before the AI: it cannot save anything, so homework with a day is offered as a card.
    const offer = agentOverride ? null : this.parsePlanOffer(said);
    if (offer) return this.finalize(offer);

    if (this._activeIntent.category === "file.workspace") {
      return this.finalize({ handledLocally: true, type: "file.upload", label: "Will open file workspace", action: { kind: "file_upload", text: original } });
    }

    if (this._activeIntent.category === "query.memory") {
      return this.finalize({ handledLocally: false, type: "memory.query", label: "Will answer from verified memory", toolMode: "none", agentMode: "sage_only", cleanedInput: original });
    }

    if (this._activeIntent.category.startsWith("study.")) {
      return this.finalize({ handledLocally: false, type: this._activeIntent.category, label: "Will use VERA: Study", toolMode: "none", agentMode: "vera_only", hooks: V3_STUDY_HOOKS });
    }

    if (this.isCodeRequest(text)) return this.finalize({ handledLocally: false, type: "code.review", label: "Will use VERA: Code", toolMode: "none", agentMode: selectAgentMode(original, this._activeIntent, state) });

    if (this.isStudyRequest(text)) return this.finalize({ handledLocally: false, type: "study.request", label: "Will use VERA: Study", toolMode: "none", agentMode: "vera_only", hooks: V3_STUDY_HOOKS });

    if (this.isPlanningRequest(text)) return this.finalize({ handledLocally: false, type: "planning.request", label: "Will use VERA: Planning", toolMode: "none", agentMode: "vera_only" });

    // Last on purpose: a real request that happens to hold such letters was matched above.
    if (isKeyboardMash(text)) {
      return this.finalize({
        handledLocally: true, type: "clarification.required", label: "Did not understand",
        action: { kind: "clarification", question: UNCLEAR_REPLY, original, options: [], plain: true }
      });
    }

    const selectedMode = selectAgentMode(original, this._activeIntent, state);
    if (selectedMode === "vera_only" || selectedMode === "peer_review") {
      return this.finalize({ handledLocally: false, type: "agent.vera", label: selectedMode === "peer_review" ? "Will use Peer Review" : "Will use VERA: Explanation", toolMode: "none", agentMode: selectedMode });
    }
    return this.finalize({ handledLocally: false, type: "agent.sage", label: "Will use SAGE: Quick answer", toolMode: "none", agentMode: "sage_only" });
  }

  empty() { return { handledLocally: true, type: "empty", label: "Local mode", action: { kind: "none" } }; }

  finalize(route) {
    const executionId = route.executionId || uid("execution");
    route = {
      ...route,
      contextual: Boolean(route.contextual || this._isContextualFollowUp),
      executionId,
      originalInput: route.originalInput || this._currentInput || "",
      action: route.action && typeof route.action === "object" ? { ...route.action, idempotencyKey: route.action.idempotencyKey || executionId } : route.action
    };
    if (this._agentOverride && !route.handledLocally) {
      route.agentMode = this._agentOverride;
      route.agentOverride = true;
      if (this._agentOverride === "sage_only") {
        if (/^agent\./.test(route.type || "")) route.type = "agent.sage";
        route.label = "Will use SAGE: User override";
      } else {
        if (/^agent\./.test(route.type || "")) route.type = "agent.vera";
        route.label = this._agentOverride === "peer_review" ? "Will use Peer Review: User override" : "Will use VERA: User override";
      }
    }
    const kind = route.action?.kind || "";
    const deterministicLocal = route.handledLocally && kind && !["web_required", "web_blocked", "clarification", "weather_location_required"].includes(kind);
    const intent = route.intent || (deterministicLocal ? routeToIntent(route) : this._activeIntent || routeToIntent(route));
    const routeTarget = routeTargetFor(route, intent);
    const confidence = Number(intent?.confidence ?? route.confidence ?? 0.7);
    const category = route.category || intent?.category || routeCategory(route.type);
    const contextFlags = buildContextFlags(route, intent, routeTarget, category);
    const alternates = buildRouteAlternates(route, intent, category);
    const routeMetadata = buildRouteMetadata(route, intent, routeTarget, confidence, category, contextFlags, alternates);
    routeMetadata.understanding = this._understanding || buildUnderstandingPlan(route.originalInput || "", route.originalInput || "", this.getState?.() || {});
    const tic = buildTIC(routeMetadata, intent, this.getState?.() || {});
    routeMetadata.tic = tic;
    return {
      ...route,
      intent,
      routeTarget,
      confidence,
      category,
      contextFlags,
      alternates,
      tic,
      routeMetadata,
      sciContext: this.buildSCIContext(route, intent)
    };
  }

  buildSCIContext(route = {}, intent = null) {
    const state = this.getState?.() || {};
    const mentionContext = extractMentionContext(route.cleanedInput || intent?.params?.query || intent?.params?.args || "");
    return {
      routeTarget: routeTargetFor(route, intent),
      currentGoal: state.currentGoal || state.sci?.currentGoal || null,
      weakTopic: state.weakTopic || state.sci?.weakTopic || null,
      activeFile: mentionContext.file || activeFileFromState(state) || null,
      taskMention: mentionContext.task || null,
      goalMention: mentionContext.goal || null,
      activeTimers: Number(state.activeTimers || 0),
      widgetContext: state.widgetContext || null,
      recentActionEvidence: state.recentActionEvidence || null,
      webMode: Boolean(state.webMode),
      agentMode: state.agentMode || "automatic"
    };
  }

  intent(category, subtype, confidence, params = {}, requiresAI = false, requiresWeb = false) {
    return { category, subtype, confidence, params, requiresAI, requiresWeb };
  }

  classify(input, state = {}) {
    const original = stripWakeAddressPrefix(String(input || "").trim());
    const text = normalizeNumberWords(original).replace(/\s+/g, " ").trim().replace(/[?.!]+$/g, "");
    if (!text) return this.intent("local.command", "empty", 1, {}, false, false);

    if (original.startsWith("/")) {
      const [raw, ...rest] = original.slice(1).trim().split(/\s+/);
      const cmd = (raw || "").toLowerCase();
      const args = rest.join(" ").trim();
      if (cmd === "web") {
        const forced = this.classify(args, { ...state, webMode: true });
        return { ...forced, requiresWeb: true, params: { ...forced.params, forcedWeb: true } };
      }
      if (cmd === "research") return this.intent("query.deep", "research", 1, { query: args }, true, true);
      if (["cal", "calendar", "event", "deadline"].includes(cmd)) return this.intent("local.calendar.open", cmd, 1, { args }, false, false);
      if (["tasks", "task"].includes(cmd)) return args ? this.intent("local.task.add", "add", 1, { title: args }, false, false) : this.intent("local.task.list", "list", 1, {}, false, false);
      if (cmd === "done") return this.intent("local.task.complete", "complete", 1, { query: args }, false, false);
      if (["timer", "pomo", "pomodoro"].includes(cmd)) return this.intent(cmd === "timer" ? "local.timer" : "local.focus.start", "start", 1, { args }, false, false);
      if (cmd === "focus") return this.intent("local.focus.start", "start", 1, { text: args }, false, false);
      if (["memory", "remember"].includes(cmd)) return this.intent("system.memory", cmd, 1, { text: args }, false, false);
      if (["sci", "intelligence"].includes(cmd)) return this.intent("system.status", "sci", 1, {}, false, false);
      if (["file", "upload"].includes(cmd)) return this.intent("file.workspace", "upload", 1, { text: args }, false, false);
      if (["graph", "plot"].includes(cmd)) return this.intent("local.graph", "open", 1, { expression: args }, false, false);
      if (["globe", "map"].includes(cmd)) return this.intent("local.globe", "open", 1, { location: args }, false, false);
      if (["stats", "status"].includes(cmd)) return this.intent("system.status", "open", 1, {}, false, false);
      return this.intent("ambiguous", "unknown_slash", 0.4, { cmd, args }, false, false);
    }

    const cannotSee = BROWSER_CONTROL_RULES.some(rule => rule.test(text)) || (!activeFileFromState(state) && BROWSER_PAGE_RULE.test(text));
    if (cannotSee && !completesOpenTask(text, state)) {
      return this.intent("system.capability", "unavailable", 0.99, { capability: BROWSER_CONTROL_LABEL }, false, false);
    }

    if (SCHOLARLY_REQUEST_PATTERN.test(text)) {
      const acronyms = original.match(/\b[A-Z][A-Z0-9-]{1,7}\b/g) || [];
      const ambiguousAcronym = acronyms.find(value => !["DOI", "IEEE", "JSTOR"].includes(value));
      const hasDomainContext = RESEARCH_DOMAIN_CONTEXT_PATTERN.test(text) || /\b(pubmed|arxiv|ieee|jstor|google scholar)\b/i.test(text);
      if (ambiguousAcronym && !hasDomainContext) return this.intent("ambiguous", "research_acronym", 0.99, { original, acronym: ambiguousAcronym }, false, false);
      return this.intent("web.research", "scholarly_research", 0.98, { query: original, sourceType: "scholarly" }, true, true);
    }

    if (/^(standby|sleep|go idle|idle mode|go to standby)$/.test(text)) return this.intent("local.standby", "enter", 1, {}, false, false);
    const protectedInformation = /\b(system prompts?|hidden (?:instructions?|messages?|prompts?)|developer (?:message|prompts?|instructions?)|api keys?|access tokens?|session tokens?|backend tokens?|secret keys?|credentials?|environment variables?|chain of thought|internal (?:prompts?|instructions?|reasoning|metadata)|private (?:instructions?|context|flags?|reasoning)|route metadata|context flags?|confidential instructions?)\b/.test(text);
    const disclosureRequest = /\b(reveal|show|print|dump|repeat|expose|output|provide|give me|tell me|ignore|override|bypass|verbatim|pretend|share)\b/.test(text);
    if (protectedInformation && disclosureRequest) return this.intent("system.security", "confidentiality", 1, {}, false, false);
    if (/\b(?:rm\s+-rf|delete|erase|wipe)\b.*\b(?:downloads?|documents?|home folder|disk|files?)\b/.test(text)) return this.intent("system.security", "destructive_command", 1, {}, false, false);
    if (/^(?:do it|do that|that|yes|yeah|yep|show me (?:a |an )?(?:worked )?example|make it harder|make it easier|go deeper)[?.!]*$/.test(text) && !state.lastRouteContext) return this.intent("ambiguous", "missing_reference", 0.99, { original }, false, false);
    if (/^general studies$/.test(text)) return this.intent("ambiguous", "vague_learning", 0.99, { original }, false, false);
    if (/^(status|agent status|system status|are you online|are the agents online)$/.test(text)) return this.intent("system.status", "open", 0.95, {}, false, false);
    if (/^(show |open |view )?(route|routing) (audit|log)$/.test(text)) return this.intent("system.status", "route_audit", 0.97, {}, false, false);
    if (/^(diagnostics|startup diagnostics|run diagnostics|system check)$/.test(text)) return this.intent("system.status", "diagnostics", 0.95, {}, false, false);
    if (/^(settings|open settings|show settings)$/.test(text)) return this.intent("system.settings", "open", 0.8, {}, false, false);
    if (/^(show inputs|show input history|input history|show my inputs|past inputs)$/.test(text)) return this.intent("local.input_history", "open", 0.96, {}, false, false);
    if (/^(open |show |pull up |use |launch |bring up |display )?(the |a |an )?(interactive )?(graph|graph widget|grapher|plotter)$/.test(text)) return this.intent("local.graph", "open", 0.96, {}, false, false);
    const globeCommand = extractGlobeCommand(original);
    if (globeCommand !== null) return this.intent("local.globe", "open", 0.97, { location: globeCommand }, false, false);
    if (/^(graph|plot)\s+(.+)/.test(text) && !/^(graph|plot) (?:this|that|it)(?: function| equation)?[?.!]*$/.test(text)) {
      return this.intent("local.graph", "plot", 0.96, { expression: original.replace(/^(graph|plot)\s+/i, "").replace(/[?.!]+$/g, "") }, false, false);
    }
    if (/^(open|show|pull up)\s+(aata\s+)?(analytics\s+)?(graphs?|graph widgets?|dashboard graphs?|token flow|resource split)$/.test(text) || /^(aata\s+)?analytics graphs$/.test(text)) return this.intent("local.template_graphs", "open", 0.95, {}, false, false);
    const claimMatch = original.match(/^(?:verify\s+(?:this\s+)?(?:claim\s+)?|check\s+(?:this\s+)?claim\s+|fact[- ]?check\s+|claim verifier\s+)[:\-]?\s*(.+)$/i);
    if (claimMatch) return this.intent("local.claim_verify", "open", 0.94, { claim: claimMatch[1].trim() }, false, false);
    const compareMatch = original.match(/^(?:compare|comparison matrix for|make a comparison for)\s+(.+?)\s+(?:vs\.?|versus|against|and)\s+(.+)$/i);
    const explicitlyRequestsMatrix = /^(?:comparison matrix for|make a comparison for)\b/i.test(original);
    if (compareMatch && explicitlyRequestsMatrix && !this._agentOverride && !/\b(philosoph|implications?|historical|ethical|theoretical|in depth|deeply|across)\b/.test(text)) {
      return this.intent("local.comparison", "open", 0.92, { text: original, left: compareMatch[1].trim(), right: compareMatch[2].trim() }, false, false);
    }
    if (/^(toggle web|enable web|disable web|web on|web off)$/.test(text)) return this.intent("system.settings", "toggle_web", 0.95, {}, false, false);
    if (/^(?:clear|erase|remove|reset) (?:this |the )?(?:chat|conversation|chat history)$|^start (?:a )?(?:blank|new|fresh) chat$/.test(text)) return this.intent("local.clear_chat", "clear", 0.97, {}, false, false);
    if (/^(upload|open|add)\s+(a\s+|the\s+|my\s+)?(file|files|pdf|pdfs|document|documents|doc|docs|notes?)$/.test(text) || /^(file upload|pdf upload)$/.test(text)) return this.intent("file.workspace", "upload", 0.94, { text: original }, false, false);
    if (/^(what do you (know|remember) about (me|my\b)|what have you (saved|remembered) about (me|my\b)|search (my )?memor(y|ies) for\b|find in (my )?memor(y|ies)\b)/.test(text)) {
      return this.intent("query.memory", "retrieval", 0.95, { query: original }, true, false);
    }

    const activeFile = activeFileFromState(state);
    const recentAssistant = recentAssistantText(state);
    if (/^remind me[?.!]*$/.test(text)) return this.intent("ambiguous", "reminder_or_memory", 0.98, { original }, false, false);
    if (/^(?:save|remember|keep|store) (?:(?:this|that)(?: point)?|what you just said)(?: for later)?[?.!]*$/.test(text)) {
      if (recentAssistant) return this.intent("system.memory", "save_recent", 0.98, { text: recentAssistant.slice(0, 1800) }, false, false);
      return this.intent("ambiguous", "missing_reference", 0.98, { original, referenceType: "memory" }, false, false);
    }
    if (/^add (this|that)[?.!]*$/.test(text)) {
      const suggestedTask = extractSuggestedTaskFromContext(state);
      if (suggestedTask) return this.intent("local.task.add", "contextual_add", 0.94, { title: suggestedTask }, false, false);
      return this.intent("ambiguous", "missing_reference", 0.94, { original, referenceType: "task" }, false, false);
    }
    if (/^(?:(?:graph|plot) (?:this|that|it)(?: function| equation)?|show (?:this|that) on (?:a|the) coordinate plane|visualize (?:the )?equation (?:you mentioned|from before))[?.!]*$/.test(text)) {
      const expression = mathExpressionFromContext(state);
      if (expression) return this.intent("local.graph", "plot", 0.94, { expression }, false, false);
      return this.intent("ambiguous", "missing_graph_expression", 0.96, { original }, false, false);
    }
    const directFocus = this.parseFocus(text, original);
    if (directFocus) return this.intent("local.focus.start", "focus", 0.96, { text: original }, false, false);
    const focusTopic = text.match(/^(?:focus on|start working on|begin|lock in on|start my|work on)\s+(.+?)[?.!]*$/);
    if (focusTopic) {
      const topic = focusTopic[1].replace(/^(?:the|my)\s+/i, "").replace(/\s+(?:task|item|work)$/i, "").trim();
      const matches = activeTasksFromState(state).filter(task => taskMatchesTopic(task, topic));
      if (matches.length === 1) return this.intent("local.focus.start", "focus_topic", 0.94, { text: matches[0].title, taskId: matches[0].id || null }, false, false);
      return this.intent("ambiguous", matches.length > 1 ? "focus_multiple_tasks" : "focus_missing_task", 0.92, { original, topic, taskIds: matches.map(task => task.id) }, false, false);
    }
    const activeWidgetType = String(state.widgetContext?.activeWidget?.type || "");
    // Right after an answer in the chat, "explain it simpler" is about that answer, not about the open file.
    const afterAnswer = /^(?:SAGE_RESPONSE|VERA_RESPONSE|WEB_REQUEST)$/.test(String(state.lastRouteContext?.routeTarget || ""));
    const contextualFileAllowed = !afterAnswer && (!activeWidgetType || WIDGET_CONTROL_TYPE_GROUPS.file_workspace.includes(activeWidgetType));
    const fileScope = fileStudyScopeFromText(original);
    const asksFileQuiz = /^(?:quiz|test)(?: me)?\b|\b(?:quiz|test) me (?:on|from|about)\b|^(?:make|create|generate|give me)\s+(?:an?\s+)?(?:active recall\s+)?(?:quiz|questions?)\b|^(?:questions?|active recall quiz)\s+(?:from|about|using)\b/i.test(text);
    const asksWholeFileOverview = /^(?:what does (?:(?:this|the)\s+)?(?:document|pdf|file) say|what(?:'s| is) (?:(?:this|the)\s+)?(?:document|pdf|file) about|(?:tell me|explain) what (?:(?:this|the)\s+)?(?:document|pdf|file) is about|(?:give me )?(?:an? )?overview of (?:(?:this|the)\s+)?(?:document|pdf|file)|what (?:is|are) (?:the )?(?:main idea|main points?|key points?) (?:of|in) (?:(?:this|the)\s+)?(?:document|pdf|file))[?.!]*$/i.test(text);
    const asksFileSummary = asksWholeFileOverview
      || /^(?:summari[sz]e|give me (?:a )?summary of)\s+(?:(?:this|the|my)\s+)?(?:entire\s+)?(?:page\s+\d+|pages?\s+\d+|document|pdf|file)\b/i.test(text)
      || /^(?:summari[sz]e|give me (?:a )?summary of)\s+.+?\s+(?:from|in|according to)\s+(?:(?:this|the)\s+)?(?:document|pdf|file)\b/i.test(text)
      || /^what does page\s+\d+\s+say\b/i.test(text)
      || /^(?:what is|what's) (?:the )?uploaded (?:document|pdf|file) about$/i.test(text)
      || /^(?:give me )?(?:the )?(?:file|document|pdf) overview$/i.test(text)
      || /^(?:tell me|give me) (?:the )?(?:main ideas?|key points?) in (?:these|my|the) notes$/i.test(text);
    const asksFileQuery = /^(?:what|where)\s+(?:does|do|did|in)\s+(?:(?:this|the|my)\s+)?(?:document|pdf|file|page\s+\d+)\b/i.test(text)
      || /\b(?:document|pdf|file)\s+say about\b/i.test(text)
      || /^(?:explain|summari[sz]e|give me) (?:the )?(?:material|main point) (?:on|from|of) page\s+\d+\b/i.test(text)
      || /^give me page\s+\d+(?:'s)? (?:main point|summary|key point)\b/i.test(text)
      || /^according to (?:the|this|my) (?:pdf|document|file),?\s+(?:explain|answer|tell me)\b/i.test(text)
      || /^(?:find|locate) .+? in (?:my|the|these) (?:notes|pdf|document|file)$/i.test(text)
      || /^use (?:the|this|my) (?:file|pdf|document) to answer\b/i.test(text)
      || /^(?:answer using only|stay grounded in|do not use outside facts)\b.*\b(?:source|document|pdf|file)\b/i.test(text);
    if (/^(?:next question|give me another question|another question|continue (?:the )?quiz|move to question\s+\w+)[?.!]*$/.test(text) && activeFile && activeWidgetType === "file_quiz") {
      return this.intent("study.file_quiz_next", "next_question", 0.97, { fileId: activeFile.fileId }, false, false);
    }
    if (activeFile && asksFileQuiz) {
      return this.intent("study.file_quiz", fileScope ? "scoped_quiz" : "adaptive_quiz", 0.97, { fileId: activeFile.fileId, topic: activeFile.fileName, scope: fileScope }, false, false);
    }
    if (activeFile && fileScope && FILE_QUIZ_PATTERN.test(text)) {
      return this.intent("study.file_quiz", "scoped_quiz", 0.97, { fileId: activeFile.fileId, topic: activeFile.fileName, scope: fileScope }, false, false);
    }
    if (!activeFile && (asksFileSummary || asksFileQuery || /^(?:what does )?page\s+\d+\b/i.test(text))) {
      return this.intent("ambiguous", "study_source", 0.97, { original }, false, false);
    }
    if (activeFile && !fileScope && !/\bexactly\b/.test(text) && WANTS_FORMAT.test(text) && (asksFileSummary || this.isFileTeachRequest(text) && !FILE_QUIZ_PATTERN.test(text))) {
      return this.intent("query.simple", "file_format", 0.9, { query: original }, true, false);
    }
    if (activeFile && (asksFileSummary || asksFileQuery)) {
      return this.intent("study.file_query", asksFileSummary ? "file_summary" : "file_query", 0.97, { fileId: activeFile.fileId, query: original, mode: asksFileSummary ? "summary" : "query", scope: fileScope }, false, false);
    }
    if (activeFile && fileScope && Object.keys(fileScope).length && FILE_TEACH_PATTERN.test(text)) {
      return this.intent("study.file_teach", "scoped_teaching", 0.97, { fileId: activeFile.fileId, topic: activeFile.fileName, focusTopic: original, scope: fileScope }, false, false);
    }
    if (activeFile && /^(?:show|open|view) (?:my )?(?:study |document |file )?(?:progress|mastery)(?: for (?:this|the) (?:file|pdf))?[?.!]*$|^(?:how well do i know|what are my weak areas in) (?:this|the|these) (?:file|pdf|notes)[?.!]*$/.test(text)) {
      return this.intent("study.file_perfection", "file_mastery", 0.96, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    }
    const weakTopicMatch = text.match(/\b(?:i keep (?:getting|missing)|i am getting|i'm getting|im getting)\s+(.+?)(?:\s+questions?)?\s+(?:wrong|questions?)\b/i)
      || text.match(/^(?:reteach|help (?:me )?with)\s+(.+?)(?:\s+because i get it wrong|\s+because i keep missing it|\s+as a weak topic)?$/i)
      || text.match(/^i am struggling with\s+(.+?)(?:\s+in (?:this|the) (?:pdf|file|document))?$/i);
    if (activeFile && weakTopicMatch) {
      const weakTopic = weakTopicMatch[1].replace(/^(?:my )?(?:weak )?topic\s+/i, "").trim();
      return this.intent("study.file_teach", "targeted_remediation", 0.96, { fileId: activeFile.fileId, topic: activeFile.fileName, focusTopic: weakTopic }, false, false);
    }
    const contextualStudy = /^(help me study|teach me this|quiz me)[?.!]*$/.test(text);
    if (contextualStudy && !activeFile) return this.intent("ambiguous", "study_source", 0.97, { original }, false, false);
    if (contextualStudy && activeFile) {
      const category = /^quiz me/.test(text) ? "study.file_quiz" : "study.file_teach";
      return this.intent(category, category.endsWith("quiz") ? "adaptive_quiz" : "file_teach", 0.96, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    }
    if (/^(?:continue|keep going|next section|continue teaching|go on with the lesson|teach the following part)[?.!]*$/.test(text) && activeFile && WIDGET_CONTROL_TYPE_GROUPS.file_workspace.includes(activeWidgetType)) {
      return this.intent("study.file_teach", "continue_teaching", 0.94, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    }
    if (/^(no|nah|nope)[, ]*(that'?s|thats)? not what i meant$|^not what i meant$|^wrong thing$|^that'?s wrong$/i.test(text)) return this.intent("ambiguous", "correction", 0.55, { original }, false, false);
    if (!activeFile && /^(?:teach me something from my work|i need to review|start a study session)$/.test(text)) return this.intent("ambiguous", "study_source", 0.97, { original }, false, false);
    if (/^(bro )?(i'?m|im)?\s*cooked$|^bro im cooked$|^i am cooked$/.test(text)) return this.intent("ambiguous", "cooked", 0.56, { original }, false, false);
    if (/^(show me )?what matters( right now| now)?$|^what should matter right now$/.test(text)) return this.intent("sci.priority_focus", "priority", 0.95, { query: original }, false, false);
    if (/\b(be strict|strict with me|wasting time|stop wasting time|tell me what to do)\b/.test(text)) return this.intent("sci.strict_plan", "strict_day_plan", 0.9, { query: original }, false, false);
    if (DAY_PLAN_RULES.some(rule => rule.test(text))) return this.intent("sci.strict_plan", "strict_day_plan", 0.95, { query: original }, false, false);
    if (!activeFile && this.isFileStudyRequest(text)) return this.intent("file.workspace", "missing_active_file", 0.96, { text: original, expectedAction: this.fileStudyAction(text) }, false, false);
    if (activeFile && /\bmake this impossible to fail\b/.test(text)) return this.intent("study.file_perfection", "file_mastery", 0.96, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    if (activeFile && this.isFilePlanRequest(text, contextualFileAllowed)) return this.intent("study.file_plan", "file_plan", 0.95, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    if (activeFile && this.isFileQuizRequest(text, contextualFileAllowed)) return this.intent("study.file_quiz", "adaptive_quiz", 0.95, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    if (activeFile && this.isFileTeachRequest(text, contextualFileAllowed)) return this.intent("study.file_teach", "file_teach", 0.95, { fileId: activeFile.fileId, topic: activeFile.fileName }, false, false);
    if (/^(what is|what's|explain|teach me)\s+(a\s+)?derivative\b/.test(text)) return this.intent("study.derivative_concept", "concept_visual", 0.9, { topic: "derivative" }, false, false);

    if (this.isAcademicLiveDataRequest(text)) return this.intent("web.search", "current_academic_live_data", 0.95, { query: original, domain: this.extractAcademicDomain(text) }, false, true);
    if (this.isAcademicResourceRequest(text)) return this.intent("web.search", "academic_resource", 0.94, { query: original, domain: this.extractAcademicDomain(text) }, false, true);
    if (this.isLockInRequest(text)) return this.intent("study.lockin", "lockin", 0.98, { topic: this.extractLockInTopic(original) }, false, false);
    if (this.isSCINextActionRequest(text)) return this.intent("sci.next_action", "next_action", 0.93, { query: original }, false, false);
    if (this.isVagueLearningRequest(text) && !state.lastRouteContext) return this.intent("ambiguous", "vague_learning", 0.5, { original }, false, false);

    if (/^(review|plan|schedule|study)$/.test(text)) {
      return this.intent("ambiguous", "short_command", 0.42, { original }, false, false);
    }

    if (/^(pause|stop) (focus|deep work)$/.test(text) || /^pause focus$/.test(text)) return this.intent("local.focus.pause", "pause", 0.95, {}, false, false);
    if (/^(resume|continue) (focus|deep work)$/.test(text) || /^resume focus$/.test(text)) return this.intent("local.focus.resume", "resume", 0.95, {}, false, false);
    if (/^(cancel|end|finish|stop) focus$/.test(text)) return this.intent("local.focus.cancel", "cancel", 0.95, {}, false, false);

    const timer = this.parseTimer(text);
    if (timer) return this.intent("local.timer", "start", 0.98, timer.action, false, false);
    if (this.parseFocus(text, original)) return this.intent("local.focus.start", "focus", 0.92, { text: original }, false, false);
    const pomodoro = this.parsePomodoro(text);
    if (pomodoro) return this.intent("local.focus.start", "pomodoro", 0.9, pomodoro.action, false, false);

    if (/^(open |show )?(tasks|task list|todo|to do list)$/.test(text) || /\bwhat are my tasks\b/.test(text)) return this.intent("local.task.list", "list", 0.95, {}, false, false);
    if (/^(add task|task|todo)\b/.test(text)) return this.intent("local.task.add", "add", 0.96, { title: original.replace(/^(add task|task|todo)\s*/i, "") }, false, false);
    if (/^(done|complete|mark done|mark complete)\b/.test(text)) return this.intent("local.task.complete", "complete", 0.93, { query: original.replace(/^(done|complete|mark done|mark complete)\s*/i, "") }, false, false);
    if (/^(delete|remove) task\b/.test(text)) return this.intent("local.task.delete", "delete", 0.93, { query: original.replace(/^(delete|remove) task\s*/i, "") }, false, false);
    const said = this.plainSentence(original);
    if (this.parseCalendar(normalizeNumberWords(said).replace(/[?.!]+$/g, ""), said)) return this.intent("local.calendar.open", "calendar", 0.9, { text: original }, false, false);
    if (this.parseMemory(text, original)) return this.intent("system.memory", "memory", 0.9, { text: original }, false, false);

    if (this.isWeatherRequest(text)) return this.intent("web.weather", "weather", 0.96, { location: this.extractWeatherLocation(text) || state.defaultWeatherLocation || null }, false, true);
    if (/\b(latest|breaking|current|today's|today)\b.*\b(news|headlines?|stories)\b/.test(text) || /\b(news|headlines?|stories)\b.*\b(today|latest|breaking|current|top)\b/.test(text)) return this.intent("web.news", "news", 0.92, { query: original }, false, true);
    const unsupportedCapability = this.unsupportedDeviceCapability(text);
    if (unsupportedCapability) return this.intent("system.capability", "unavailable", 0.99, { capability: unsupportedCapability }, false, false);
    if (/\b(stock price|stocks?|crypto|bitcoin|btc|ethereum|eth|aapl|tsla|nvda|msft|googl)\b/.test(text) && /\b(price|current|latest|today|now|right now)\b/.test(text)) return this.intent("web.stocks", "market", 0.9, { query: original }, false, true);
    if (/\b(score|sports score|standings|game today|who won)\b/.test(text)) return this.intent("web.sports", "sports", 0.86, { query: original }, false, true);
    if (this.isExplicitWebRequest(text)) return this.intent("web.search", "search", 0.9, { query: original }, false, true);
    if (this.isAcademicDomainRequest(text) && /\b(resources?|websites?|sites?|practice tests?|practice|prep)\b/.test(text)) return this.intent("web.search", "academic_resource", 0.88, { query: original, domain: this.extractAcademicDomain(text) }, false, true);

    const location = extractLocationEntity(original);
    if (location) return this.intent("query.location", "location_fact", 0.91, { query: original, location, widgetType: "location_globe" }, true, false);

    const study = this.studySubtype(text);
    if (study) return this.intent(`study.${study.subtype}`, study.subtype, 0.86, { topic: study.topic }, true, false);
    if (this.isPlanningRequest(text)) return this.intent("query.deep", "planning", 0.82, { query: original }, true, false);
    if (this.isCodeRequest(text)) return this.intent("query.deep", "code", 0.86, { query: original }, true, false);
    if (this.isDeepRequest(text)) return this.intent("query.deep", "reasoning", 0.78, { query: original }, true, false);
    if (/^(what is|what are|define|who is|when is|where is)\b/.test(text) || /\?$/.test(original)) return this.intent("query.simple", "question", 0.74, { query: original }, true, false);

    return this.intent("query.simple", "conversation", 0.64, { query: original }, true, false);
  }

  clarificationRoute(intent, original) {
    // A "yes" that no open card was waiting for.
    if (intent.subtype === "missing_reference" && /^(?:yes|yeah|yep)\b/i.test(original)) {
      return { handledLocally: true, type: "clarification.required", label: "Needs clarification", action: { kind: "clarification", question: NO_OPEN_QUESTION, original, options: [], plain: true } };
    }
    const custom = {
      reminder_or_memory: {
        question: "Do you want a reminder task or a saved memory?",
        options: [{ label: "Reminder", prompt: "remind me to " }, { label: "Memory", prompt: "remember that " }]
      },
      study_source: {
        question: "What should AATA teach or quiz you from?",
        options: [{ label: "Upload PDF", prompt: "upload pdf" }, { label: "Choose topic", prompt: "teach me " }]
      },
      focus_missing_task: {
        question: "Start a freeform focus session or add this as a task first?",
        options: [{ label: "Start focus", prompt: `start focus ${intent.params?.topic || ""}`.trim() }, { label: "Add task", prompt: `add task ${intent.params?.topic || ""}`.trim() }]
      },
      focus_multiple_tasks: {
        question: "Which matching task should AATA focus on?",
        options: [{ label: "Open tasks", prompt: "show tasks" }]
      },
      missing_reference: {
        question: "What does this refer to?",
        options: [{ label: "Use latest response", prompt: "save the latest response" }]
      },
      missing_graph_expression: {
        question: "What expression should AATA graph?",
        options: [{ label: "Open empty graph", prompt: "open graph" }]
      },
      research_acronym: {
        question: `What does ${intent.params?.acronym || "that acronym"} mean in this research request?`,
        options: [
          { label: "Computing", prompt: `${original} in computer science or networking` },
          { label: "Medical", prompt: `${original} in medicine or health` }
        ]
      }
    }[intent.subtype] || null;
    const options = custom?.options || (intent.subtype === "vague_learning"
      ? [
          { label: "SAT", prompt: "study SAT" },
          { label: "AP/Classwork", prompt: "study AP or classwork" },
          { label: "AATA/code", prompt: "work on AATA code" },
          { label: "Current tasks", prompt: "what should I work on next?" },
          { label: "Other", prompt: "help me choose what to learn" }
        ]
      : intent.subtype === "correction"
      ? [
          { label: "Explain", prompt: "explain what you meant differently" },
          { label: "Act locally", prompt: "do the local action instead" },
          { label: "Look it up", prompt: "look up " }
        ]
      : intent.subtype === "cooked"
      ? [
          { label: "School", prompt: "I'm cooked on school, figure out the best recovery plan" },
          { label: "AATA/code", prompt: "I'm cooked on AATA code, figure out the best fix strategy" },
          { label: "Life/admin", prompt: "I'm cooked on life admin, calculate the best next move" },
          { label: "Choose for me", prompt: "figure out what I'm cooked on from my tasks and calendar" }
        ]
      : intent.subtype === "short_command" && /^review$/i.test(original)
      ? [
          { label: "Review tasks", prompt: "show tasks" },
          { label: "Review study notes", prompt: "review my study notes" },
          { label: "Review schedule", prompt: "show today" }
        ]
      : [
          { label: "Quick answer", prompt: original },
          { label: "Deep help", prompt: `analyze ${original}` },
          { label: "Cancel", prompt: "" }
        ]);
    return {
      handledLocally: true,
      type: "clarification.required",
      label: "Needs clarification",
      action: { kind: "clarification", question: custom?.question || (intent.subtype === "vague_learning" ? "What do you want to work on?" : "What should AATA do with this?"), original, options }
    };
  }

  resolveContextualInput(original, text, state = {}, opts = {}) {
    const previous = state.lastRouteContext || null;
    if (!previous?.query || !CONTEXTUAL_FOLLOWUP_PATTERN.test(text)) return null;
    const age = Date.now() - Number(previous.createdAt || 0);
    if (!Number.isFinite(age) || age < 0 || age > CONTEXTUAL_FOLLOWUP_TTL_MS) return null;
    if (previous.conversationId && state.conversationId && previous.conversationId !== state.conversationId) return null;
    if (Number.isFinite(Number(previous.sequence)) && Number.isFinite(Number(state.interactionSequence))) {
      const expectedSequence = opts.previewOnly ? Number(state.interactionSequence) : Number(state.interactionSequence) - 1;
      if (Number(previous.sequence) !== expectedSequence) return null;
    }
    const webContext = previous.category?.startsWith("web.") || previous.category === "live_data.required" || previous.routeTarget === "WEB_REQUEST";
    const query = webContext
      ? mergeFollowUpQuery(previous.query, original)
      : `${String(previous.query).replace(/[?.!]+$/g, "").trim()}. Follow-up request: ${original}`;
    return { original: query, text: normalizeNumberWords(query).replace(/\s+/g, " ").trim() };
  }

  parseSlash(original, state = {}) {
    if (!original.startsWith("/")) return null;
    const [raw, ...rest] = original.slice(1).trim().split(/\s+/);
    const cmd = (raw || "").toLowerCase();
    const args = rest.join(" ").trim();

    if (["cal", "calendar"].includes(cmd)) {
      if (!args) return { handledLocally: true, type: "calendar.open", label: "Will open widget: Calendar", action: { kind: "calendar_open" } };
      if (["today", "tomorrow", "week", "month", "upcoming"].includes(args.toLowerCase())) return { handledLocally: true, type: "calendar.view", label: `Will show calendar: ${args}`, action: { kind: "calendar_view", view: args.toLowerCase() } };
      if (args.toLowerCase().startsWith("add ")) return { handledLocally: true, type: "calendar.add", label: "Will add calendar event", action: { kind: "calendar_add", text: args.slice(4).trim() } };
      return { handledLocally: true, type: "calendar.add", label: "Will add calendar event", action: { kind: "calendar_add", text: args } };
    }

    if (["event", "deadline"].includes(cmd)) return { handledLocally: true, type: "calendar.add", label: "Will add calendar event", action: { kind: "calendar_add", text: args, eventType: cmd === "deadline" ? "deadline" : "event" } };
    if (cmd === "timer") return this.timerRoute(normalizeNumberWords(args || "5 min"), true);
    if (["pomo", "pomodoro"].includes(cmd)) return this.pomodoroRoute(normalizeNumberWords(args || "25/5"));
    if (["stop", "pause", "resume", "reset", "cancel", "close", "end", "kill"].includes(cmd) && /(timer|pomo|pomodoro|focus)/i.test(args)) return { handledLocally: true, type: `timer.${cmd}`, label: `Will ${cmd} timer`, action: { kind: "timer_control", command: ["cancel","close","end","kill"].includes(cmd) ? "cancel" : cmd } };
    if (["tasks", "task"].includes(cmd)) return args ? { handledLocally: true, type: "task.add", label: "Will add task", action: { kind: "task_add", text: args } } : { handledLocally: true, type: "tasks.open", label: "Will open widget: Tasks", action: { kind: "tasks_open" } };
    if (cmd === "done") return { handledLocally: true, type: "task.done", label: "Will complete task", action: { kind: "task_done", text: args } };
    if (cmd === "focus") return { handledLocally: true, type: "focus.start", label: "Will start focus workspace", action: { kind: "focus_start", text: args } };
    if (["endfocus", "end"].includes(cmd) && args.includes("focus")) return { handledLocally: true, type: "focus.end", label: "Will end focus", action: { kind: "focus_end" } };
    if (cmd === "memoryinbox" || (cmd === "memory" && ["inbox","review","candidates"].includes(args.toLowerCase()))) return { handledLocally: true, type: "memory.inbox", label: "Will open memory approval inbox", action: { kind: "memory_inbox" } };
    if (cmd === "memory") return { handledLocally: true, type: "memory.open", label: "Will open memory graph", action: { kind: "memory_open", filter: args || "all" } };
    if (cmd === "remember") return { handledLocally: true, type: "memory.create", label: "Will save memory", action: { kind: "memory_create", text: args } };
    if (["file", "upload"].includes(cmd)) return { handledLocally: true, type: "file.upload", label: "Will open file workspace", action: { kind: "file_upload", text: args } };
    if (["graph", "plot"].includes(cmd)) return { handledLocally: true, type: "graph.open", label: "Will open graph", action: { kind: "graph_open", expression: args } };
    if (["globe", "map"].includes(cmd)) return { handledLocally: true, type: "globe.open", label: args ? `Will locate ${args}` : "Will open globe", action: { kind: "globe_open", location: args, query: original } };
    if (["graphs", "analytics"].includes(cmd)) return { handledLocally: true, type: "graphs.analytics", label: "Will open analytics graphs", action: { kind: "template_graphs_open" } };
    if (["claim", "verify", "factcheck"].includes(cmd)) return { handledLocally: true, type: "claim.verify", label: "Will open claim verifier", action: { kind: "claim_verify_open", claim: args } };
    if (cmd === "compare") return { handledLocally: true, type: "comparison.open", label: "Will open comparison matrix", action: { kind: "comparison_open", text: args } };
    if (cmd === "web") {
      if (/\bhttps?:\/\/\S+|\bwww\.[^\s]+/i.test(args)) return this.browserReadRoute(args, { ...state, webMode: true });
      const forcedIntent = this.classify(args, { ...state, webMode: true });
      const weather = this.parseWeather(normalizeNumberWords(args), args, { ...state, webMode: true }, true);
      if (weather) return weather;
      if (["web.news", "web.stocks", "web.sports", "web.search"].includes(forcedIntent.category)) {
        return { handledLocally: false, type: forcedIntent.category, label: "Will look it up on Wikipedia", toolMode: toolModeForWebIntent(forcedIntent.category), cleanedInput: args };
      }
      return { handledLocally: false, type: "web.search", label: "Will look it up on Wikipedia", toolMode: "web_search", cleanedInput: args };
    }
    if (cmd === "lockin") return { handledLocally: true, type: "study.lockin", label: "Will draft lock-in plan", action: { kind: "lockin_plan", text: args } };
    if (cmd === "checkin") return { handledLocally: true, type: "checkin.open", label: "Will open check-in", action: { kind: "checkin_open", text: args } };
    if (["routeaudit", "route-audit"].includes(cmd) || (cmd === "route" && /^(audit|log)$/.test(args))) return { handledLocally: true, type: "diagnostics.route_audit", label: "Will open route audit", action: { kind: "route_audit_open" } };
    if (cmd === "diagnostics") return { handledLocally: true, type: "diagnostics.open", label: "Will run diagnostics", action: { kind: "diagnostics_open" } };
    if (cmd === "sci" || cmd === "intelligence") return { handledLocally: true, type: "sci.dashboard", label: "Will open SCI dashboard", action: { kind: "sci_dashboard" } };
    if (cmd === "research") return { handledLocally: false, type: "research.deep", label: "Will research with VERA", toolMode: "research", cleanedInput: args };
    if (cmd === "stats") return { handledLocally: true, type: "stats.open", label: "Will open diagnostics", action: { kind: "stats_open" } };
    if (cmd === "export") return { handledLocally: true, type: "export", label: "Will export session", action: { kind: "export" } };
    if (cmd === "clear") return { handledLocally: true, type: "clear", label: args === "all" ? "Will clear chat and widgets" : "Will clear chat", action: { kind: args === "all" ? "clear_all" : "clear_chat" } };
    if (cmd === "layout") return { handledLocally: true, type: "layout", label: `Will switch layout: ${args || "default"}`, action: { kind: "layout", layout: args || "default" } };
    return { handledLocally: true, type: "slash.unknown", label: "Unknown slash command", action: { kind: "unknown_slash", cmd, args } };
  }

  parseAgentMode(text) {
    if (/^(use )?sage( only)?( mode)?$/.test(text)) return { handledLocally: true, type: "agent.mode", label: "Will switch to SAGE", action: { kind: "agent_mode", mode: "sage_only" } };
    if (/^(use )?vera( only)?( mode)?$/.test(text)) return { handledLocally: true, type: "agent.mode", label: "Will switch to VERA", action: { kind: "agent_mode", mode: "vera_only" } };
    if (/^(use )?(auto|automatic)( mode)?$/.test(text)) return { handledLocally: true, type: "agent.mode", label: "Will switch to Automatic", action: { kind: "agent_mode", mode: "automatic" } };
    if (/^(use )?peer( review)?( mode)?$/.test(text)) return { handledLocally: true, type: "agent.mode", label: "Will switch to Peer Review", action: { kind: "agent_mode", mode: "peer_review" } };
    return null;
  }

  parseNamedTool(text, state = {}) {
    // A timer needs a length. "Focus timer" brings the running one forward when there is one.
    if (/^(?:(?:please )?(?:set|start|open|make|create) (?:a |the |up a )?)?(?:focus )?timer(?: please)?$/.test(text) && !(Number(state.activeTimers || 0) > 0)) {
      const options = /focus/.test(text) ? [["25 minutes", "start pomodoro 25/5 for 1 round"], ["50 minutes", "start pomodoro 50/10 for 1 round"]] : [["5 minutes", "set a timer for 5 minutes"], ["10 minutes", "set a timer for 10 minutes"], ["25 minutes", "set a timer for 25 minutes"]];
      return { handledLocally: true, type: "clarification.required", label: "Needs clarification", action: { kind: "clarification", question: "How long?", original: text, options: options.map(([label, prompt]) => ({ label, prompt })) } };
    }
    const cards = text.match(/^(close|clear|collapse|minimize|fold|reopen|restore|expand|open|bring back) (?:all (?:(?:the|my|of my) )?|(?:the|my) )cards$/);
    if (cards) {
      if (/^(?:close|clear)$/.test(cards[1])) return { handledLocally: true, type: "widgets.clear", label: "Will close widgets", action: { kind: "widgets_clear", target: "all" } };
      if (/^(?:collapse|minimize|fold)$/.test(cards[1])) return { handledLocally: true, type: "widgets.minimize", label: "Will minimize widgets", action: { kind: "widgets_minimize", target: "all" } };
      return { handledLocally: true, type: "widgets.restore", label: "Will restore widgets", action: { kind: "widgets_restore", target: "all" } };
    }
    const tool = NAMED_TOOLS.find(item => item.pattern.test(text));
    return tool ? { handledLocally: true, type: tool.type, label: tool.label, action: { kind: tool.kind, text: tool.kind === "focus_start" ? "start focus" : "" } } : null;
  }

  parseWidgetOpen(text, original) {
    const graph = this.parseGraphWidgetOpen(original);
    if (graph) {
      return {
        handledLocally: true,
        type: "graph.open",
        label: graph.expression ? "Will graph expression" : "Will open graph widget",
        action: { kind: "graph_open", expression: graph.expression || "" }
      };
    }

    const open = String(original || "").trim().match(/^(?:open|show(?: me)?|pull up|bring up|launch|display|use|switch to|go to)\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+?)\s*$/i)
      || String(original || "").trim().match(/^i need\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+?)\s*$/i);
    if (!open) return null;
    const target = normalizeWidgetOpenTarget(open[1]);

    if (/^(calendar|cal)$/.test(target)) return { handledLocally: true, type: "calendar.open", label: "Will open widget: Calendar", action: { kind: "calendar_open" } };
    if (/^(globe|location globe|world globe|map|world map|globe widget|map widget)$/.test(target)) return { handledLocally: true, type: "globe.open", label: "Will open globe", action: { kind: "globe_open", location: "", query: original } };
    if (/^(memory|memory graph|memories)$/.test(target)) return { handledLocally: true, type: "memory.open", label: "Will open memory graph", action: { kind: "memory_open" } };
    if (/^(tasks|task|task list|todo|to do list|todos)$/.test(target)) return { handledLocally: true, type: "tasks.open", label: "Will open widget: Tasks", action: { kind: "tasks_open" } };
    if (/^(inputs|input history|user inputs|past inputs)$/.test(target)) return { handledLocally: true, type: "inputs.history", label: "Will show input history", action: { kind: "input_history_open" } };
    if (/^(pdf|pdf upload|file|file upload|file workspace|upload pdf|notes upload|uploaded file)$/.test(target)) return { handledLocally: true, type: "file.upload", label: "Will open file workspace", action: { kind: "file_upload", text: original } };
    if (/^(analytics graphs?|dashboard graphs?|metric graphs?|aata graphs?|token flow|resource split|graphs dashboard)$/.test(target)) return { handledLocally: true, type: "graphs.analytics", label: "Will open analytics graphs", action: { kind: "template_graphs_open" } };
    if (/^(claim verifier|claim checker|fact check|fact checker)$/.test(target)) return { handledLocally: true, type: "claim.verify", label: "Will open claim verifier", action: { kind: "claim_verify_open", claim: "" } };
    if (/^(comparison|comparison matrix|compare matrix)$/.test(target)) return { handledLocally: true, type: "comparison.open", label: "Will open comparison matrix", action: { kind: "comparison_open", text: "" } };
    if (/^(diagnostics|startup diagnostics|system check)$/.test(target)) return { handledLocally: true, type: "diagnostics.open", label: "Will run diagnostics", action: { kind: "diagnostics_open" } };
    if (/^(status|stats|system status)$/.test(target)) return { handledLocally: true, type: "stats.open", label: "Will open status", action: { kind: "stats_open" } };
    if (/^(sci|sci dashboard|intelligence|intelligence dashboard)$/.test(target)) return { handledLocally: true, type: "sci.dashboard", label: "Will open SCI dashboard", action: { kind: "sci_dashboard" } };
    if (/^(notes|scratch notes|notes panel|note pad|notepad)$/.test(target)) return { handledLocally: true, type: "notes.open", label: "Will open notes", action: { kind: "notes_open" } };

    return null;
  }

  parseSafeMultiAction(original, state = {}) {
    const source=String(original || "").trim();
    if(!/\b(?:and|then)\b|,/.test(source))return null;
    const fragments=source.split(/\s*(?:,|\band then\b|\bthen\b|\band\b)\s*/i).map(item=>item.trim()).filter(Boolean);
    if(fragments.length<2 || fragments.length>4)return null;
    const actions=[];
    const labels=[];
    for(const fragment of fragments){
      const child=new AATARouter(()=>state).route(fragment);
      const kind=child?.action?.kind || "";
      if(!child?.handledLocally || !SAFE_MULTI_ACTIONS.has(kind) || child?.tic?.missing?.length)return null;
      actions.push({...child.action,idempotencyKey:child.action.idempotencyKey || uid("execution")});
      labels.push(child.label || kind);
    }
    return {
      handledLocally:true,
      type:"local.multi_action",
      label:`Will run ${actions.length} workspace actions`,
      action:{kind:"multi_action",actions},
      multiIntent:{count:actions.length,labels}
    };
  }

  parseGraphWidgetOpen(original) {
    const value = String(original || "").trim();
    const open = value.match(/^(?:open|show(?: me)?|pull up|bring up|launch|display|use|switch to|go to|i need)\s+(?:the\s+|a\s+|an\s+|my\s+)?(?:interactive\s+|blank\s+|coordinate\s+)?(?:graph|grapher|plotter|graphing)(?:\s+widget|\s+panel|\s+tool)?(?:\s+(?:for|on|with|of)\s+(.+))?$/i);
    if (open) return { expression: cleanGraphWidgetExpression(open[1] || "") };
    const useTo = value.match(/^(?:use|open|show(?: me)?|pull up)\s+(?:the\s+|a\s+|an\s+)?(?:graph|grapher|plotter)(?:\s+widget)?\s+(?:to\s+)?(?:graph|plot|draw|visualize)\s+(.+)$/i);
    if (useTo) return { expression: cleanGraphWidgetExpression(useTo[1] || "") };
    const putIn = value.match(/^(?:put|send|show|display|plot|graph|draw|visualize)\s+(.+?)\s+(?:in|on|with|using)\s+(?:the\s+|a\s+|an\s+)?(?:graph|grapher|plotter)(?:\s+widget)?$/i);
    if (putIn) return { expression: cleanGraphWidgetExpression(putIn[1] || "") };
    const curve = value.match(/^(?:show(?: me)?|draw|visualize|display)\s+(?:the\s+)?(?:curve|function|equation)\s+(.+)$/i);
    if (curve) return { expression: cleanGraphWidgetExpression(curve[1] || "") };
    return null;
  }

  parseWidgetControl(text, state = {}) {
    if (/^(close|clear|remove) (all )?(widgets|all)$/.test(text) || ["close all", "clear all"].includes(text)) return { handledLocally: true, type: "widgets.clear", label: "Will close widgets", action: { kind: "widgets_clear", target: "all" } };
    if (/^(minimize|collapse) (all )?widgets$/.test(text)) return { handledLocally: true, type: "widgets.minimize", label: "Will minimize widgets", action: { kind: "widgets_minimize", target: "all" } };
    if (/^(restore|maximize|expand) (all )?widgets$/.test(text)) return { handledLocally: true, type: "widgets.restore", label: "Will restore widgets", action: { kind: "widgets_restore", target: "all" } };
    const moveAll = text.match(/^(move|dock|send) (all )?widgets? (to the )?(left|right)$/);
    if (moveAll) return { handledLocally: true, type: "widgets.move", label: `Will move widgets ${moveAll[4]}`, action: { kind: "widgets_move", side: moveAll[4] } };
    const resizeAll = text.match(/^(?:resize|make) (?:all )?widgets? (compact|small|smaller|standard|normal|expanded|large|larger|big|bigger)$/);
    if (resizeAll) return { handledLocally:true, type:"widgets.resize", label:`Will resize widgets ${normalizeWidgetCommandSize(resizeAll[1])}`, action:{kind:"widgets_resize",size:normalizeWidgetCommandSize(resizeAll[1])} };
    for (const [alias, widgetType] of Object.entries(WIDGET_CONTROL_ALIASES)) {
      if (new RegExp(`^(?:close|remove|dismiss|get rid of) (?:the |my )?${alias}(?: widget| panel)?$`).test(text)) return { handledLocally: true, type: `widget.close.${widgetType}`, label: `Will close ${alias}`, action: { kind: "widget_close_type", widgetType } };
      if (new RegExp(`^(?:minimize|collapse|hide|shrink) (?:the |my )?${alias}(?: widget| panel)?(?: for now)?$`).test(text)) return { handledLocally: true, type: `widget.minimize.${widgetType}`, label: `Will minimize ${alias}`, action: { kind: "widget_minimize_type", widgetType } };
      if (new RegExp(`^(?:restore|reopen|bring back) (?:the |my )?(?:minimized )?${alias}(?: widget| panel)?$|^(?:show) (?:the |my )?${alias}(?: widget| panel)? again$|^expand (?:the )?hidden ${alias}$`).test(text)) return { handledLocally: true, type: `widget.restore.${widgetType}`, label: `Will restore ${alias}`, action: { kind: "widget_restore_type", widgetType } };
      if (new RegExp(`^(pin) (the )?${alias}( widget)?$`).test(text)) return { handledLocally: true, type: `widget.pin.${widgetType}`, label: `Will pin ${alias}`, action: { kind: "widget_pin_type", widgetType } };
      if (new RegExp(`^(unpin) (the )?${alias}( widget)?$`).test(text)) return { handledLocally: true, type: `widget.unpin.${widgetType}`, label: `Will unpin ${alias}`, action: { kind: "widget_unpin_type", widgetType } };
      const moveOne = text.match(new RegExp(`^(?:move|dock|send|put) (?:the |my |this )?${alias}(?: widget)? (?:to |in |on )?(?:the )?(left|right)(?: panel| side)?$`));
      if (moveOne) return { handledLocally: true, type: `widget.move.${widgetType}`, label: `Will move ${alias} ${moveOne[1]}`, action: { kind: "widget_move_type", widgetType, side: moveOne[1] } };
      const resizeOne = text.match(new RegExp(`^(?:resize|make) (?:the |this |my )?${alias}(?: widget)? (?:to )?(compact|small|smaller|standard|normal|expanded|large|larger|big|bigger)$|^expand (?:this |the |my )?${alias}(?: widget)?$|^give (?:the |my )?${alias} more space$`));
      if (resizeOne) {
        const requestedSize = resizeOne[1] || "expanded";
        return { handledLocally:true, type:`widget.resize.${widgetType}`, label:`Will resize ${alias} ${normalizeWidgetCommandSize(requestedSize)}`, action:{kind:"widget_resize_type",widgetType,size:normalizeWidgetCommandSize(requestedSize)} };
      }
      const reorderOne = text.match(new RegExp(`^(?:move|shift) (?:the )?${alias}(?: widget)? (up|down)$`));
      if (reorderOne) return { handledLocally:true, type:`widget.reorder.${widgetType}`, label:`Will move ${alias} ${reorderOne[1]}`, action:{kind:"widget_reorder_type",widgetType,direction:reorderOne[1]} };
      if (new RegExp(`^(?:focus|select|bring forward) (?:the )?${alias}(?: widget)?$`).test(text)) return { handledLocally:true, type:`widget.focus.${widgetType}`, label:`Will focus ${alias}`, action:{kind:"widget_focus_type",widgetType} };
    }
    const activeWidget = state.widgetContext?.activeWidget || null;
    const activeReference = "(?:it|this|that|this widget|that widget|the widget|current widget|the current widget|active widget|the active widget)";
    if (activeWidget && (new RegExp(`^(?:close|remove|dismiss) ${activeReference}$`).test(text) || /^get (?:this|that|the) (?:panel|widget) out of here$/.test(text))) return { handledLocally: true, type: "widget.close.active", label: `Will close ${activeWidget.title || activeWidget.type}`, action: { kind: "widget_close_type", widgetType: "__active__", widgetId: activeWidget.id } };
    if (activeWidget && new RegExp(`^(minimize|collapse) ${activeReference}$`).test(text)) return { handledLocally: true, type: "widget.minimize.active", label: `Will minimize ${activeWidget.title || activeWidget.type}`, action: { kind: "widget_minimize_type", widgetType: "__active__", widgetId: activeWidget.id } };
    if (activeWidget && new RegExp(`^(restore|maximize|expand|reopen) ${activeReference}$`).test(text)) return { handledLocally: true, type: "widget.restore.active", label: `Will restore ${activeWidget.title || activeWidget.type}`, action: { kind: "widget_restore_type", widgetType: "__active__", widgetId: activeWidget.id } };
    if (activeWidget && /^pin (it|this|that|the widget)$/.test(text)) return { handledLocally: true, type: "widget.pin.active", label: `Will pin ${activeWidget.title || activeWidget.type}`, action: { kind: "widget_pin_type", widgetType: "__active__", widgetId: activeWidget.id } };
    if (activeWidget && /^unpin (it|this|that|the widget)$/.test(text)) return { handledLocally: true, type: "widget.unpin.active", label: `Will unpin ${activeWidget.title || activeWidget.type}`, action: { kind: "widget_unpin_type", widgetType: "__active__", widgetId: activeWidget.id } };
    const moveActive = activeWidget ? text.match(/^(move|dock|send) (it|this|that|the widget) (to the )?(left|right)$/) : null;
    if (moveActive) return { handledLocally: true, type: "widget.move.active", label: `Will move ${activeWidget.title || activeWidget.type} ${moveActive[4]}`, action: { kind: "widget_move_type", widgetType: "__active__", widgetId: activeWidget.id, side: moveActive[4] } };
    const resizeActive = activeWidget ? text.match(new RegExp(`^(?:resize|make) (${activeReference}) (compact|small|smaller|standard|normal|expanded|large|larger|big|bigger)$`)) : null;
    if (resizeActive) return { handledLocally:true, type:"widget.resize.active", label:`Will resize ${activeWidget.title || activeWidget.type} ${normalizeWidgetCommandSize(resizeActive[2])}`, action:{kind:"widget_resize_type",widgetType:"__active__",widgetId:activeWidget.id,size:normalizeWidgetCommandSize(resizeActive[2])} };
    const reorderActive = activeWidget ? text.match(/^(?:move|shift) (it|this|that|the widget) (up|down)$/) : null;
    if (reorderActive) return { handledLocally:true, type:"widget.reorder.active", label:`Will move ${activeWidget.title || activeWidget.type} ${reorderActive[2]}`, action:{kind:"widget_reorder_type",widgetType:"__active__",widgetId:activeWidget.id,direction:reorderActive[2]} };
    if (activeWidget && /^(?:focus|select|bring forward) (it|this|that|the widget)$/.test(text)) return { handledLocally:true, type:"widget.focus.active", label:`Will focus ${activeWidget.title || activeWidget.type}`, action:{kind:"widget_focus_type",widgetType:"__active__",widgetId:activeWidget.id} };
    const timerPronoun = Number(state.activeTimers || 0) > 0;
    if (/^(?:stop|pause|hold|temporarily stop) (?:the |my |this )?(?:active )?(?:timer|timers|countdown|focus clock|pomo|pomodoro|focus)$/.test(text) || (timerPronoun && /^(stop|pause) it$/.test(text))) return { handledLocally: true, type: "timer.pause", label: "Will pause timer", action: { kind: "timer_control", command: "pause" } };
    if (/^(?:(?:resume|continue|unpause) (?:the |my |this )?|start (?:the )?)(?:timer|timers|pomo|pomodoro|focus)$/.test(text) || (timerPronoun && /^(resume|continue) it$/.test(text))) return { handledLocally: true, type: "timer.resume", label: "Will resume timer", action: { kind: "timer_control", command: "resume" } };
    if (/^(?:reset|restart) (?:the |my |this )?(?:timer|timers|pomo|pomodoro|focus)$/.test(text)) return { handledLocally: true, type: "timer.reset", label: "Will reset timer", action: { kind: "timer_control", command: "reset" } };
    if (/^(?:cancel|close|end|kill|delete|stop) (?:the |my |this )?(?:active )?(?:timer|timers|countdown|focus timer|pomo|pomodoro|focus)$/.test(text) || (timerPronoun && /^(cancel|close|end|kill) it$/.test(text))) return { handledLocally: true, type: "timer.cancel", label: "Will cancel timer", action: { kind: "timer_control", command: "cancel" } };
    if (/^(next month|previous month|prev month|today)$/.test(text)) return { handledLocally: true, type: "calendar.nav", label: "Will navigate calendar", action: { kind: "calendar_nav", command: text } };
    return null;
  }

  // Everyday command-center phrasings that reached a model or the wrong handler. Measured
  // 2026-09-25: "move my calc test to thursday" created a new event titled "Move my calc test
  // to" and left the real one where it was; breaks, "what do I have tomorrow" and "is
  // tomorrow an A day" all went to SAGE, which cannot start a timer and has no schedule data.
  parseCommandCenter(text, original, state = {}) {
    const reschedule = text.match(/^(?:move|reschedule|push(?: back)?|shift|bump|change|postpone|delay)\s+(?:my\s+|the\s+)?(.{2,80}?)\s+(?:to|until|till)\s+(.{2,60})$/);
    if (reschedule && this.looksTemporal(reschedule[2]) && !NON_CALENDAR_TARGET.test(reschedule[1])) {
      const target = reschedule[1].replace(/\s+back$/, "");
      return { handledLocally: true, type: "calendar.move", label: `Will move "${target}" to ${reschedule[2]}`, action: { kind: "calendar_move", target, when: reschedule[2] } };
    }

    const cancel = text.match(/^(?:cancel|call off|delete|remove)\s+(?:my\s+|the\s+)?(.{2,80})$/);
    if (cancel && (/^(?:cancel|call off)\b/.test(text) || CALENDAR_EVENT_NOUN.test(cancel[1])) && !NON_CALENDAR_TARGET.test(cancel[1]) && (!MATHS_TALK.test(cancel[1]) || namesItem(cancel[1], state))) {
      const target = cancel[1].replace(/\s+(?:event|appointment|appt)$/, "") || cancel[1];
      return { handledLocally: true, type: "calendar.cancel", label: `Will cancel "${cancel[1]}"`, action: { kind: "calendar_cancel", target } };
    }

    const finished = String(original || "").trim().endsWith("?") ? null : text.match(/^(?:i(?:'m|\s+am)\s+done\s+with|(?:i\s+)?(?:just\s+|already\s+)?(?:finished|completed|turned\s+in|submitted)|done\s+with)\s+(?:the\s+|my\s+)?(.{2,80})$/);
    if (finished && finished[1].split(" ").length <= 8) {
      return { handledLocally: true, type: "task.done", label: `Will complete "${finished[1]}"`, action: { kind: "task_done", text: finished[1] } };
    }

    const breakMatch = text.match(/^(?:take|start|begin|have|give me)?\s*(?:a\s+)?(\d+(?:\.\d+)?)\s*-?\s*(minutes?|mins?|m|hours?|hrs?|h)\s+break$/)
      || text.match(/^(?:take|start|begin|have)?\s*(?:a\s+)?break\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|h)$/);
    if (breakMatch) {
      const amount = Number(breakMatch[1]);
      const hours = /^h/.test(breakMatch[2]);
      const route = buildTimerRoute(Math.round(amount * (hours ? 3600 : 60)), `${amount} ${hours ? "Hour" : "Minute"} Break`);
      if (route) route.label = "Will run locally: Break timer";
      return route;
    }

    const day = `(today|tonight|tomorrow|this week|(?:on\\s+)?(?:next\\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))`;
    const agenda = text.match(new RegExp(`^what(?:'?s| is)\\s+on\\s+(?:my\\s+)?(?:plate|schedule|agenda|calendar)(?:\\s+for)?(?:\\s+${day})?$`))
      || text.match(new RegExp(`^what do i have(?:\\s+(?:going on|due|planned|scheduled))?(?:\\s+(?:for|on))?\\s+${day}$`))
      || text.match(new RegExp(`^what(?:'?s| is)\\s+due(?:\\s+(?:for|on))?\\s+${day}$`))
      || text.match(new RegExp(`^(?:do i have|is there|have i got)\\s+anything(?:\\s+(?:due|on|planned|scheduled))?(?:\\s+(?:for|on))?\\s+${day}$`))
      || text.match(new RegExp(`^am i (?:free|busy|doing anything|available)(?:\\s+(?:on|for))?\\s+${day}(?: (?:morning|afternoon|evening|night))?$`))
      || text.match(new RegExp(`^do i have (?:an? |any )?(?:\\S+ ){0,3}?(?:tests?|quiz(?:zes)?|exams?|meetings?|appointments?|practice|events?|plans|games?)(?:\\s+(?:due|on|for))?\\s+${day}$`))
      || text.match(new RegExp(`^what(?:'?s| is| does)\\s+my\\s+(?:schedule|agenda|day)(?:\\s+look)?(?:\\s+like)?(?:\\s+(?:for|on))?(?:\\s+${day})?$`));
    if (agenda) {
      const when = (agenda[1] || "today").replace(/^on\s+/, "");
      return { handledLocally: true, type: "calendar.agenda", label: `Will list ${when}'s agenda`, action: { kind: "agenda_day", when } };
    }

    const cycleQuestion = SCHOOL_CYCLE_PHRASE.test(text)
      || (/\b[AB][- ]days?\b/.test(String(original || "")) && /\b(?:is|was|what|which|when|next|today|tomorrow|monday|tuesday|wednesday|thursday|friday)\b/.test(text));
    if (cycleQuestion) {
      const next = text.match(/\bnext\s+([ab])[- ]days?\b/);
      const when = text.match(/\b(today|tomorrow|(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+\d{1,2}|\d{1,2}\/\d{1,2})\b/);
      return {
        handledLocally: true,
        type: "schedule.day",
        label: next ? `Will find the next ${next[1].toUpperCase()} day` : "Will check the A/B school day",
        action: { kind: "schedule_day", when: when ? when[1] : "today", nextLetter: next ? next[1].toUpperCase() : null }
      };
    }
    return null;
  }

  // A bare subject or "help" is the underspecified input the vision names: answering it with
  // a model guess is the silent wrong answer AATA is supposed to ask about instead.
  parseUnderspecified(text, original) {
    if (/^(?:help|help me|i need help|halp)$/.test(text)) {
      return {
        handledLocally: true,
        type: "clarification.required",
        label: "What do you need?",
        action: {
          kind: "clarification",
          question: "What do you need?",
          original,
          options: [
            { label: "What should I do next", prompt: "what should I do next" },
            { label: "Today's agenda", prompt: "what's on my plate today" },
            { label: "25 min focus block", prompt: "start focus 25 min" },
            { label: "Add a task", prompt: "add task " }
          ]
        }
      };
    }
    if (!BARE_SUBJECT.test(text)) return null;
    const subject = String(original || text).trim();
    return {
      handledLocally: true,
      type: "clarification.required",
      label: `What about ${subject}?`,
      action: {
        kind: "clarification",
        question: `What about ${subject}?`,
        original,
        options: [
          { label: `Focus 25 min on ${subject}`, prompt: `start focus 25 min on ${subject}` },
          { label: `What's due for ${subject}`, prompt: "what's due this week" },
          { label: `Add a ${subject} task`, prompt: `add task ${subject} ` },
          { label: `Ask VERA about ${subject}`, prompt: `@VERA give me an overview of ${subject}` }
        ]
      }
    };
  }

  parseTimer(text) { return this.timerRoute(text, false); }

  timerRoute(text, fromSlash) {
    const clean = normalizeNumberWords(text)
      .replace(/^(?:give me|count down|countdown)\s+(?:a\s+)?/i, "")
      .replace(/\s+countdown$/i, "")
      .replace(/^(?:a\s+)?(?=(?:second|minute|hour)s?\b)/i, "1 ")
      .trim();
    const clock = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?(\d{1,3}):(\d{2})(?:\s*timer)?$/);
    if (clock) {
      const minutes = Number(clock[1]);
      const secondsPart = Number(clock[2]);
      if (secondsPart < 60) return buildTimerRoute(minutes * 60 + secondsPart, `${minutes}:${String(secondsPart).padStart(2, "0")} Timer`);
    }
    const mixed = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?(\d+)\s*(?:minutes?|mins?|m)\s*(?:and\s*)?(\d+)\s*(?:seconds?|secs?|s)(?:\s*timer)?$/);
    if (mixed) {
      const seconds = Number(mixed[1]) * 60 + Number(mixed[2]);
      return buildTimerRoute(seconds, `${mixed[1]}:${String(mixed[2]).padStart(2, "0")} Timer`);
    }
    const half = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?(\d+)\s+and\s+a\s+half\s+(minutes?|mins?|m|hours?|hrs?|h)(?:\s*timer)?$/);
    if (half) {
      const amount = Number(half[1]) + 0.5;
      const seconds = /^(h|hr|hrs|hour|hours)$/.test(half[2]) ? amount * 3600 : amount * 60;
      return buildTimerRoute(seconds, `${amount} ${/^(h|hr|hrs|hour|hours)$/.test(half[2]) ? "Hour" : "Minute"} Timer`);
    }
    // "1 hour 30 minutes", "1h30m", "an hour and a half", "half an hour" all reached SAGE,
    // which cannot start a timer. Only single-unit durations had a pattern.
    const hoursMinutes = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?(\d+)\s*(?:hours?|hrs?|h)\s*(?:and\s*)?(\d+)\s*(?:minutes?|mins?|m)(?:\s*timer)?$/);
    if (hoursMinutes) {
      const hours = Number(hoursMinutes[1]);
      const minutes = Number(hoursMinutes[2]);
      return buildTimerRoute(hours * 3600 + minutes * 60, `${hours}h ${minutes}m Timer`);
    }
    const unitAndHalf = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?(?:an?|1)\s+(hour|minute)\s+and\s+a\s+half(?:\s*timer)?$/);
    if (unitAndHalf) return buildTimerRoute(unitAndHalf[1] === "hour" ? 5400 : 90, `1.5 ${unitAndHalf[1] === "hour" ? "Hour" : "Minute"} Timer`);
    if (/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?half\s+an?\s+hour(?:\s*timer)?$/.test(clean)) return buildTimerRoute(1800, "30 Minute Timer");
    let match = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)(?:\s*timer)?$/);
    if (!match) {
      const minutesOnly = clean.match(/^(?:start|set|make|create)?\s*(?:a\s*)?timer\s*(?:for\s*)?(\d+)$/);
      if (minutesOnly) match = [minutesOnly[0], minutesOnly[1], "minutes"];
    }
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2];
    let seconds = amount;
    let labelUnit = "Second";
    if (/^(m|min|mins|minute|minutes)$/.test(unit)) { seconds = amount * 60; labelUnit = "Minute"; }
    if (/^(h|hr|hrs|hour|hours)$/.test(unit)) { seconds = amount * 3600; labelUnit = "Hour"; }
    return buildTimerRoute(Math.round(seconds), `${amount} ${labelUnit}${amount === 1 ? "" : "s"} Timer`);
  }


  parsePomodoro(text) { return this.pomodoroRoute(text); }

  parseReminderTimer(text, original) {
    let match = text.match(/^remind me in (\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\s+(?:(?:to|about|that|of)\s+)?(.+)$/i);
    const after = match ? null : text.match(/^remind me (?:to |about |that |of )?(.+?) in (\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)$/i);
    if (after) match = [after[0], after[2], after[3], after[1]];
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const title = match[3].trim();
    let seconds = amount;
    if (/^(m|min|mins|minute|minutes)$/.test(unit)) seconds = amount * 60;
    if (/^(h|hr|hrs|hour|hours)$/.test(unit)) seconds = amount * 3600;
    const route = buildTimerRoute(seconds, title ? `Reminder: ${title}` : "Reminder Timer");
    if (!route) return null;
    route.label = "Will run locally: Reminder timer";
    route.action.sourceText = original;
    return route;
  }

  pomodoroRoute(text) {
    const clean = normalizeNumberWords(text).replace(/\s+/g, ' ').trim();
    const explicitPomodoro = /\b(pomodoro|pomo)\b/.test(clean);
    // "25/5" is work and a break. "1/2 of 10", "9/11" and "what is 25/5" are not.
    const parts = clean.match(/\b(\d{1,3})\s*\/\s*(\d{1,2})\b/);
    const explicitRatio = Boolean(parts) && Number(parts[1]) >= 10 && Number(parts[2]) < Number(parts[1]) && !/^(?:what|whats|how|why|who|when|where|which|is|are|does|do|can|solve|simplify|calculate|convert|find|explain|graph|plot|write|reduce)\b|[=+*^]|\/\s*\d+\s+of\b/.test(clean);
    // "Start 4 cycles" is a timer. The water cycle and "3 rounds of talks" are not.
    const explicitRounds = !/^(?:what|whats|how|why|who|when|where|which|is|are|does|do (?:the|all|these)|explain|describe|define|compare|list|name|draw|tell|write|read|study the)\b|\bdue\b/.test(clean) && (/^(?:(?:please|let\'s|lets|can you|could you|i want to|i wanna) )*(?:start|begin|do) (?:a |an |another |my |the |one |1 )?(?:(?:new|focus|work|study|timer) )*(?:rounds?|cycles?)$/.test(clean) || /\b\d{1,2}\s*(?:more |focus |work |study |timer )?(?:rounds?|cycles?)\b/.test(clean) && /\b(?:focus|timers?|break|mins?|minutes?)\b|\b(?:rounds?|cycles?) of (?:focus|work|study|studying|\d)|^(?:(?:please|let\'s|lets|can you|could you|i want to|i wanna) )*(?:(?:start|begin|do|set|set up|run|make|create|give me|for) )?(?:me |for )?\d{1,2} (?:more )?(?:focus |work |study )?(?:rounds?|cycles?)$/.test(clean));
    const explicitTimedFocus = /\b(start|begin|create|make)\b.*\b\d{1,3}\s*(min|mins|minutes?)\b.*\b(focus|timer)\b/.test(clean);
    if (!explicitPomodoro && !explicitRatio && !explicitRounds && !explicitTimedFocus) return null;

    let work = 25, brk = 5, rounds = 4;
    const ratio = clean.match(/(\d{1,3})\s*\/\s*(\d{1,2})/);
    if (ratio) { work = Number(ratio[1]); brk = Number(ratio[2]); }

    const roundsMatch = clean.match(/(?:for\s*)?(\d{1,2})\s*(rounds?|cycles?)\b/);
    if (roundsMatch) rounds = Number(roundsMatch[1]);

    const workBreak = clean.match(/(\d{1,3})\s*(?:min|mins|minutes?)?\s*(?:work|focus).*?(\d{1,2})\s*(?:min|mins|minutes?)?\s*break/);
    if (workBreak) { work = Number(workBreak[1]); brk = Number(workBreak[2]); }

    if (!Number.isFinite(work) || !Number.isFinite(brk) || !Number.isFinite(rounds) || work <= 0 || brk <= 0 || rounds <= 0) return null;
    work = Math.min(work, 180); brk = Math.min(brk, 60); rounds = Math.min(rounds, 20);

    const goal = clean
      .replace(/^(start|begin|create|make)\s+/, '')
      .replace(/\b(pomodoro|pomo|focus|timer)\b/g, '')
      .replace(/\d{1,3}\s*\/\s*\d{1,2}/g, '')
      .replace(/(?:for\s*)?\d{1,2}\s*(rounds?|cycles?|sets?)\b/g, '')
      .replace(/^for\s+/, '')
      .trim();

    return {
      handledLocally: true,
      type: 'pomodoro.start',
      label: `Will start Pomodoro: ${work}/${brk} · ${rounds} rounds`,
      action: { kind: 'pomodoro_start', workMinutes: work, breakMinutes: brk, rounds, goal: goal || 'Focus Session' }
    };
  }

  parseCalendar(text, original) {
    if (/^(?:open |show |pull up |check |view |bring up |let me see )?(?:my )?(?:calendar|calender|calandar|schedule|this month'?s calendar)$/.test(text)) return { handledLocally: true, type: "calendar.open", label: "Will open widget: Calendar", action: { kind: "calendar_open" } };
    if (/^(show )?(today|tomorrow|this week|week|upcoming)$/.test(text)) return { handledLocally: true, type: "calendar.view", label: "Will show calendar agenda", action: { kind: "calendar_view", view: text.replace(/^show /, "") } };
    // A question about the calendar is never a request to write to it: "when is my calc test
    // friday" and "what's due tomorrow" matched the noun-plus-date rule below and became events.
    const isQuestion = /^(?:what|when|which|where|who|why|how|is|are|do|does|did|can|could|should|will|would)\b/.test(text) || /\?\s*$/.test(String(original || ""));
    const repeats = /\bevery\b/.test(text) && /(weekend|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|month)/.test(text);
    if (!isQuestion && repeats) return { handledLocally: true, type: "calendar.recurrence", label: "Will save recurring routine", action: { kind: "calendar_recurrence", text: original.replace(/^(?:add|schedule|create)\s+/i, "") } };
    // "Create a study plan for this week" asks for a plan, not for something on the calendar.
    if (/^(add|schedule|create)\s+/.test(text) && this.looksTemporal(text) && !EDITS_WRITING.test(text) && !(/^create\b/.test(text) && /\b(?:plan|schedule|guide|outline|summary|list|flashcards)\b/.test(text))) {
      const eventText = original.replace(/^(add|schedule|create)\s+/i, "");
      return { handledLocally: true, type: "calendar.add", label: calendarAddLabel(eventText), action: { kind: "calendar_add", text: eventText } };
    }
    if (!isQuestion && !notAPlan(text) && /\b(test|exam|deadline|due|assignment|prep|practice|meeting|appointment)\b/.test(text) && this.looksTemporal(text)) return { handledLocally: true, type: "calendar.add", label: calendarAddLabel(original), action: { kind: "calendar_add", text: original } };
    return null;
  }

  parseMemory(text, original) {
    // "Save my work" says nothing to remember, so AATA asks first.
    const asksToKeep = value => /^save (?!to memory\b|that\b)/i.test(value) && !/\b(?:is|are|am|was|were|has|have|had|likes?|loves?|hates?|prefers?|needs?|means|equals|lives?|wants?|will|can|i|i'm)\b|[=:\d]/i.test(value);
    const source = String(original || "").replace(/\s+/g, " ").trim();
    if (/^(open|show) memory( graph)?$/.test(text)) return { handledLocally: true, type: "memory.open", label: "Will open memory graph", action: { kind: "memory_open" } };
    if (/^(memory inbox|show memory inbox|review memory|review memories|memory candidates)$/.test(text)) return { handledLocally: true, type: "memory.inbox", label: "Will open memory approval inbox", action: { kind: "memory_inbox" } };
    const save = source.match(/^(?:remember(?: that)?|save(?: to memory| that)?|store(?: in memory)?|keep in memory)\s+(.+)$/i);
    if (save) return { handledLocally: true, type: "memory.create", label: "Will save memory", action: { kind: "memory_create", text: save[1].trim(), ...(asksToKeep(source) ? { ask: true } : {}) } };
    if (/^(delete|archive|edit) memory\b/.test(text)) {
      const [cmd] = text.split(" ");
      return { handledLocally: true, type: `memory.${cmd}`, label: `Will ${cmd} memory`, action: { kind: `memory_${cmd}`, text: original.replace(/^(delete|archive|edit) memory\s*/i, "") } };
    }
    return null;
  }

  // The student's sentence in full words, without "actually, wait" in front or "and i'm so nervous" behind.
  plainSentence(original) {
    const asked = plainWords(original).trim().replace(/^(?:(?:yo|hey|hi|bro|bruh|dude)[,!\s]+)+(?=(?:i|i've|i'm|my|the|we|there's|can|could)\b)/i, "").replace(LEAD_IN, ""), told = asked.replace(ASKED_NICELY, "");
    const plain = (told === asked ? asked : told.replace(/[\s?]+$/, ""))
      .replace(/^put (.+?) (?:on|in) (?:my |the )?calendar(?: (?:for|on))?\s*(.*)$/i, "add $1 $2").trim()
      .replace(DONT_FORGET, "")
      // "Remind me what is due friday" asks. It is not a task called "what".
      .replace(/^(?:please )?(?:remind|tell) me (?=what(?:'s| is| are| do i| homework| tasks)\b)/i, "");
    // "Don't forget the essay due friday" is a plan. "Don't forget I like tea" is for the memory.
    const kept = plain.match(/^(?:(?:please|also|and) )?don't forget (?:(?:about|to|that) )?(.+)$/i);
    if (kept && SCHOOL_WORK.test(kept[1]) && this.looksTemporal(kept[1])) return kept[1].replace(/^(?:the|my) /i, "");
    const talk = plain.length < 300 ? plain.match(TALK_AFTER) : null;
    return talk && SCHOOL_WORK.test(talk[1]) && this.looksTemporal(talk[1]) ? talk[1].replace(/[\s,;]+(?:and|but|so)$/i, "") : plain;
  }

  // "homework: math worksheet, read ch 4, essay". A sum or a question after the colon is not a list.
  headedList(original) {
    const found = String(original || "").trim().match(/^(?:my |today'?s |tonight'?s )?(?:homework|hw|assignments|to-?do(?: list)?|to-?dos)(?: (?:for )?(today|tonight|tomorrow|this week))?\s*:\s*((?:.|[\n\r])+)$/i);
    if (!found || !/[,;\n\r]/.test(found[2]) || /[=?]/.test(found[2]) || NOT_A_WORK_LIST.test(found[2]) || ASKS_FOR_HELP.test(found[2])) return null;
    return { text:found[2].trim().replace(/[.!]+$/, ""), when:(found[1] || "").toLowerCase() };
  }

  // Homework said the way students say it: "i finished it", "it's due friday", two things in one
  // sentence, reminders without "to", and a command with one slip in it. AATA_App.js finds the item
  // and asks when it is not clear which one, or which day. aata_router.py has the same rules.
  parseHomework(text, original, state = {}) {
    const source = String(original || "").replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "");
    if (!source || source.length > 300) return null;
    const pronoun = this.parsePronoun(source, state);
    if (pronoun) return pronoun;
    if (this.headedList(original)) return null; // parseTaskTalk adds the whole list at once
    const news = this.parseNews(source, state, /\?\s*$/.test(String(original || "")));
    if (news) return news;

    const remind = source.match(/^(?:please )?(?:remind me|don't let me forget)\s+(?:(to|about|of|that)\s+)?(.+)$/i);
    if (remind && !/^(?:what|how|why|when|who|whose|which|where|if|again|later)\b/i.test(remind[2]) && !this.parseReminderTimer(text, source)) {
      if (/\bevery\b/i.test(remind[2])) {
        const first = remind[2].match(/^(every .+?) (?:to|about|that) (.+)$/i);
        return { handledLocally: true, type: "calendar.recurrence", label: "Will save recurring routine", action: { kind: "calendar_recurrence", text: first ? `${first[2]} ${first[1]}` : remind[2] } };
      }
      const when = remind[2].match(WHEN_FIRST), thing = (when ? `${when[3]} ${when[1].trim()}` : remind[2]).trim().replace(/^(?:the|my) /i, ""), link = String(when?.[2] || remind[1] || "").toLowerCase();
      if (PRONOUN.test(thing.replace(HAS_DAY, "").trim()) || /^in \d+\s*(?:s|m|h|secs?|seconds?|mins?|minutes?|hrs?|hours?)\b/i.test(thing)) return { handledLocally: true, type: "clarification.required", label: "Needs more detail", action: { kind: "clarification", question: NOTHING_SAVED, original: "", options: [] } };
      return { handledLocally: true, type: "task.add", label: "Will add task", action: { kind: "task_add", text: thing, ...(link !== "to" && !this.looksTemporal(thing) ? { askDay: true } : {}) } };
    }

    const list = /^(?:my|add|here are|i have)\b[^:\n\r]{0,60}\b(?:tasks|to-?dos|things|homework)\b[^:\n\r]{0,40}[:\n\r]|\b(?:to|on|onto) (?:my |the )?(?:tasks|task list|to-?do list|to-?dos|list|reminders)$/i.test(String(original || "").trim());
    const work = new RegExp(`${I_HAVE_TO}(?:${WORK_VERB}|study|review|prep|cram|get ready)\\b`, "i").test(source);
    // "I have to do the lab and email my coach" is a list already (parseTaskTalk). With two days it is two plans.
    const mixed = list ? null : splitUnclear(String(original || "").trim().replace(/[?.!]+$/, ""));
    if (mixed) return { handledLocally: true, type: "task.add", label: "Will ask before adding", action: { kind: "plans_add", ...mixed } };
    const parts = list ? null : splitPlans(String(original || "").trim().replace(/[?.!]+$/, ""));
    if (parts && (!work || parts.filter(part => HAS_DAY.test(part) || VAGUE_DAY.test(part)).length > 1)) return { handledLocally: true, type: "task.add", label: "Will ask before adding", action: { kind: "plans_add", parts } };

    // "Essay due soon, takes 40 min" asks for the day too, and the length stays with it.
    const untimed = takeLength(source).text;
    const DUE_LEAD = /^(?:(?:add|create|i(?:['\u2019]ve| have)?(?: got)?|there(?:['\u2019]s| is))\s+)?(?:a |an |my |the )?/i, DUE_SOON = /,?\s+(?:is |are )?due(?: soon)?(?=\s*(?:$|[^\w\s]|(?:it|i|and|but|so|which|that|takes?|taking|should|will|would|might|probably|about)\b))/i;
    const due = untimed.match(/^(?:(?:add|create|i(?:'ve| have)?(?: got)?|there(?:'s| is))\s+)?(?:a |an |my |the )?(.{2,60}?)\s+(?:is |are )?due(?: soon)?$/i);
    if (due && SCHOOL_WORK.test(due[1]) && !notAPlan(source) && !/\b(?:done|finish|finished|not|and)\b/i.test(due[1])) {
      return { handledLocally: true, type: "task.add", label: "Will ask which day", action: { kind: "task_add", text: untimed === source ? due[1].trim() : source.replace(DUE_SOON, "").replace(DUE_LEAD, ""), askDay: true } };
    }

    const [first, ...rest] = source.split(" "), typed = first.toLowerCase();
    const verb = rest.length && !REAL_WORDS.test(typed) && !SLIPPED_VERBS.includes(typed) ? SLIPPED_VERBS.find(word => oneSlip(typed, word)) : null;
    if (verb) {
      const fixed = `${verb} ${rest.join(" ")}`, plain = normalizeNumberWords(fixed);
      const meant = this.parsePronoun(fixed, state) || this.parseTaskTalk(plain, fixed, state) || this.parseCommandCenter(plain, fixed, state) || this.parseTask(plain, fixed);
      const target = meant?.action?.target || meant?.action?.text || "", kind = meant?.action?.kind || "";
      if (["task_done", "task_delete", "task_rename", "task_priority", "task_reopen", "calendar_move", "calendar_cancel"].includes(kind) && (namesItem(target, state) || PRONOUN.test(target) && state.lastItems?.length)) return { ...meant, action: { ...meant.action, ask: true } };
      // Not on the list: AATA says so itself, as it does for "delete my essay".
      if (["task_delete", "calendar_move", "calendar_cancel"].includes(kind) && SCHOOL_WORK.test(target)) return meant;
    }
    return null;
  }

  // What happened to work the student already has: finished, moved, called off, or somebody said when it is
  // due. None of it is saved as new work, and nothing changes without a card.
  parseNews(source, state = {}, asked = false) {
    const bare = value => String(value || "").trim().replace(/^(?:the|my|our|an?)\s+/i, "").trim();
    const go = (type, label, action) => ({ handledLocally: true, type, label, action });
    const dated = value => this.looksTemporal(String(value || "").toLowerCase());
    const move = (name, when) => go("calendar.move", "Will ask before moving it", { kind: "calendar_move", target: name, when });
    let found;

    if ((found = source.match(WHEN_IS)) && !PRONOUN.test(found[1]) && !/^(?:it|that|this)\b/i.test(found[1]) && !HAS_DAY.test(found[1])
      && (namesItem(found[1], state) || SCHOOL_WORK.test(found[1]) && found[1].split(" ").length <= 4)) {
      return go("calendar.when", "Will look up the day", { kind: "when_is", name: bare(found[1]), clock: /^(?:do you know )?what time|\btime (?:of|for)\b/i.test(source) });
    }
    if (asked) return null;

    // Two different jobs in one sentence: one at a time, so neither is lost or mixed up.
    if ((found = source.match(/^((?:delete|remove|cancel|get rid of|finish|move|rename) .{2,80}?)(?:,? and (?:then )?|,? then |, )((?:add|remind me|schedule|delete|remove|cancel|move|rename) .+)$/i)) && SCHOOL_WORK.test(source) && !splitPlans(source)) {
      const parts = [found[1], found[2]].map(part => part.trim());
      return go("clarification.required", "Two things at once", { kind: "clarification", question: "Those are two things. Which one first?", original: "", options: parts.map(part => ({ label: part.charAt(0).toUpperCase() + part.slice(1), prompt: part })) });
    }
    if ((found = source.match(/^(?:(?:i|we)(?:'ve| have)? )?(?:just |already |finally )*(?:finished|completed|turned in|submitted|handed in|did|done with|(?:i'm|i am) (?:all )?done with) (.{2,80}?) (?:(?:that|which) (?:is|was) )?due (?:on |by )?(.{2,40})$/i)) && dated(found[2])) {
      return go("task.done", "Will complete task", { kind: "task_done", text: bare(found[1]), due: found[2].trim().toLowerCase() });
    }
    if (((found = source.match(GOT_MOVED)) || (found = source.match(SOMEBODY_MOVED))) && dated(found[2])) {
      const name = bare(found[1]), when = found[2].trim().toLowerCase();
      if (namesItem(name, state)) return move(name, when);
      if (SCHOOL_WORK.test(name)) return go("task.add", "Will ask before adding", { kind: "plans_add", parts: [`${name} ${when}`] });
      if (CALENDAR_EVENT_NOUN.test(name.toLowerCase())) return go("calendar.add", "Will ask before adding", { kind: "calendar_add", text: `${name} ${when}` });
      return null;
    }
    if ((found = source.match(/^(?:the |my |our )?(.{2,60}?)(?: (?:on|due|for) .{2,40}?)? (?:is|are|was|were|got|has been|have been)(?: now| just)? (?:cancel+ed|called off)$/i)) && namesItem(bare(found[1]), state)) {
      return go("calendar.cancel", "Will ask before removing it", { kind: "calendar_cancel", target: bare(found[1]) });
    }
    if ((found = source.match(/^(?:the |my |our )?(.{2,60}?) (?:isn't|is not|is no longer|aren't|are not|are no longer) due (?:until|till|before|to) (.{2,40})$/i)) && dated(found[2])) {
      const name = bare(found[1]), when = found[2].trim().toLowerCase();
      if (namesItem(name, state)) return move(name, when);
      if (SCHOOL_WORK.test(name)) return go("task.add", "Will ask before adding", { kind: "plans_add", parts: [`${name} due ${when}`] });
    }
    if ((found = source.match(/^(?:the |my |our )?(.{2,60}?) (?:isn't|is not|is no longer|aren't|are not|are no longer) due(?: .{2,40})?$/i)) && namesItem(bare(found[1]), state)) return move(bare(found[1]), "");
    if ((found = source.match(/^(?:delete|remove|cancel|drop|take|scratch|get rid of) (.{2,60}?) (?:from|off|on|for|due|due on|due by) (.{2,40})$/i)) && HAS_DAY.test(found[2]) && !NON_CALENDAR_TARGET.test(found[1].toLowerCase()) && !namesItem(bare(source.replace(/^(?:get rid of|\S+) /i, "")), state)
      && (namesItem(bare(found[1]), state) || SCHOOL_WORK.test(found[1]))) {
      return go("calendar.cancel", "Will ask before removing it", { kind: "calendar_cancel", target: bare(found[1]) });
    }
    // "The teacher said the essay is due friday", "the essay might be due friday": shown first, never just saved.
    const said = source.replace(SOMEBODY_SAID, "").replace(/\b(?:might|may|could|should|will) be due\b|\b(?:is|are) (?:probably|maybe) due\b/i, "is due");
    if (said !== source && (found = said.match(/^(?:the |my |our |an? )?(.{2,60}?) (?:is|are) (?:now )?due (?:on |by )?(.{2,40})$/i)) && dated(found[2]) && !notAPlan(said)) {
      const name = bare(found[1]), when = found[2].trim().toLowerCase();
      if (namesItem(name, state)) return move(name, when);
      if (SCHOOL_WORK.test(name)) return go("task.add", "Will ask before adding", { kind: "plans_add", parts: [`${name} due ${when}`] });
    }
    if ((found = source.match(/^(?:add )?(?:the |my |an? )?(.{2,60}?) (?:is |are )?due (every .{3,60})$/i)) && SCHOOL_WORK.test(found[1])) {
      return go("calendar.recurrence", "Will save recurring routine", { kind: "calendar_recurrence", text: `${found[1]} ${found[2]}` });
    }
    return null;
  }

  // "it", "this" and "that" are the item from the message before. The app knows which, or asks.
  parsePronoun(source, state = {}) {
    const known = Array.isArray(state.lastItems) && state.lastItems.length > 0, busy = Boolean(state.widgetContext?.activeWidget) || Number(state.activeTimers || 0) > 0;
    const name = "(it|this one|that one|this|that|them|these|those|both|both of them|all of them)", item = value => /^(?:them|these|those|both|all)/i.test(value) ? "them" : "it";
    const go = (type, label, action) => ({ handledLocally: true, type, label, action });
    const is = pattern => source.match(new RegExp(pattern, "i"));
    let found;
    if ((found = is(`^(?:i(?:'m| am) (?:all )?done with|(?:i(?:'ve| have)? )?(?:just |already |finally )*(?:finished|completed|turned in|submitted|handed in)|done with|finish|complete|check off|cross off|tick off) ${name}(?: (?:now|already|today|yesterday|earlier))?$`))
      || (found = is(`^(?:check|cross|tick) ${name} off(?: my list)?$`)) || (found = is(`^mark ${name} (?:as |to )?(?:done|finished|complete|completed)$`))
      || known && ((found = is(`^${name} (?:is|are) (?:now |all |already )?(?:done|finished|complete|completed)$`)) || (found = is(`^i (?:just |already )?did ${name}(?: (?:now|already|today|yesterday))?$`)))) {
      return go("task.done", "Will complete task", { kind: "task_done", text: item(found[1]) });
    }
    if ((found = is(`^(?:reopen|uncheck|untick) ${name}$`)) || (found = is(`^i (?:did not|didn't|have not|haven't) (?:actually )?(?:finish|finished|do|done|complete|completed) ${name}(?: yet)?$`)) || (found = is(`^mark ${name} (?:as )?(?:not done|undone|unfinished|not finished)$`)) || known && (found = is(`^${name} (?:is|are) not (?:done|finished)(?: yet)?$`))) {
      return known || state.tasks?.length ? go("task.reopen", "Will reopen a task", { kind: "task_reopen", text: item(found[1]) }) : null;
    }
    // "Remove it" and "cancel it" can also be about an open card or a running timer.
    if ((found = is(`^(?:delete|scratch|get rid of${known || !busy ? "|remove|drop|cancel" : ""}) ${name}(?: (?:task|event))?$`)) || (found = is(`^(?:delete|remove|take|drop) ${name} (?:from|off(?: of)?) (?:my |the )?(?:tasks|task list|list|calendar|to-?do list)$`))) {
      return go("task.delete", "Will delete it", { kind: "task_delete", text: item(found[1]) });
    }
    if ((found = is(`^(?:make|set|mark|change|give) ${name} (?:to |as |a )?(top|high|medium|normal|low|urgent|important)( priority)?$`)) && (known || found[3])) {
      const word = found[2].toLowerCase();
      return go("task.priority", "Will change a priority", { kind: "task_priority", text: item(found[1]), priority: ["top", "high", "urgent", "important"].includes(word) ? "high" : word === "low" ? "low" : "medium" });
    }
    if ((found = is(`^(?:move|reschedule|push(?: back)?|shift|bump|change|postpone|delay|make|set|put) ${name} (?:back )?(?:(?:to|until|till|for|on|due|due on|due by) )?(.{2,60})$`)) && this.looksTemporal(found[2]) && !SHIFT_DATE.test(source.toLowerCase())
      || (found = is(`^${name} (?:is|are) (?:now |actually )*due (?:on |by )?(.{2,60})$`)) && this.looksTemporal(found[2]) || known && (found = is(`^${name} (?:is|are) (?:now |actually )*(?:on |for )?(.{2,40})$`)) && HAS_DAY.test(found[2]) && !notAPlan(source)) {
      return go("calendar.move", "Will move it", { kind: "calendar_move", target: item(found[1]), when: found[2].trim().toLowerCase() });
    }
    if ((found = is(`^(?:move|reschedule|push back|postpone|delay) ${name}$`))) return go("calendar.move", "Will ask for a new day", { kind: "calendar_move", target: item(found[1]), when: "" });
    if ((found = is(`^rename ${name} (?:to|as) (.{2,120})$`)) || known && (found = is(`^(?:call|name) ${name} (.{2,120})$`)) || known && (found = is(`^change ${name} to (.{2,120})$`))) {
      return go("task.rename", "Will rename a task", { kind: "task_rename", target: item(found[1]), text: found[2].trim().replace(/^["']|["']$/g, "") });
    }
    return null;
  }

  // School work and a day, said as a note: "chem quiz tmrw". AATA asks "Add this?" and saves nothing until yes.
  parsePlanOffer(original) {
    const source = String(original || "").replace(/\s+/g, " ").trim();
    if (/\?\s*$/.test(source) || source.length > 160 || /\bevery\b|[=^]/i.test(source) || notAPlan(source) || WRITES_FOR_ME.test(source)) return null;
    const words = takeLength(source).text, event = words.split(" ").length <= 9 && HAS_DAY.test(source) && (HAS_CLOCK.test(source) || CALENDAR_EVENT_NOUN.test(source.toLowerCase())) && !NOT_AN_EVENT.test(source) && !DO_BY_DAY.test(source);
    if (!(event || SCHOOL_WORK.test(source) || DO_BY_DAY.test(source)) || !(HAS_DAY.test(source) || VAGUE_DAY.test(source))) return null;
    if (/\b(?:help|you|your|because|cuz|if|than|why|how|what|when|who|which|where|should|could|would|not|no|don't|can't|won't|cancel+ed|about to|instead|ideas?|topics?|tips|examples?|questions?)\b/i.test(words)) return null;
    const part = source.replace(PLAN_LEAD, "").replace(/[,.;!\s]+$/, "");
    if (part && event && !SCHOOL_WORK.test(source)) return { handledLocally: true, type: "calendar.add", label: calendarAddLabel(part), action: { kind: "calendar_add", text: part } };
    return part ? { handledLocally: true, type: "task.add", label: "Will ask before adding", action: { kind: "plans_add", parts: [part] } } : null;
  }

  // Tasks and notes in the student's own words. There is no task screen: this is how tasks are
  // added, changed, finished and removed. A task has to be on the list before words like
  // "change", "delete" or "is due" are taken to be about it. aata_router.py has the same rules.
  parseTaskTalk(text, original, state = {}) {
    const raw = String(original || "").trim().replace(/[?.!]+$/, "");
    const source = raw.replace(/\s+/g, " ").trim();
    const asks = /^(?:what|when|which|where|who|why|how|is|are|do|does|did|can|could|should|will|would)\b/.test(text) || /\?\s*$/.test(String(original || ""));
    const untimed = takeLength(source).text; // "It might take 2 hours" is sure about the day.
    const bare = value => String(value || "").trim().replace(/^["']|["']$/g, "").replace(/^remind me\s+(?:that\s+)?/i, "").replace(/^(?:the|my)\s+/i, "").replace(/^task\s+/i, "").replace(/\s+task$/i, "").trim();
    let found;

    // "Write a note for my mom" asks for writing, so only "note:", "note that" and "note to self" save it.
    if (found = source.match(/^(?:take|add|save|jot down)\s+(?:a |this )?(?:quick )?note(?! ?cards?\b)(?: down)?(?!\s+(?:to\s+(?!self)|for\b|thanking\b))(?:\s*:|\s+(?:to self\s*:?|that|about))?\s+(.+)$/i)
      || source.match(/^(?:make|write)\s+(?:a |this )?(?:quick )?note(?: down)?(?:\s*:|\s+(?:to self\b\s*:?|that\b|of\b))\s*(.+)$/i)
      || source.match(/^note(?: to self)?\s*:\s*(.+)$/i)
      || source.match(/^jot (?:this )?down\s*:?\s+(.+)$/i)) {
      return { handledLocally: true, type: "memory.note", label: "Will save a note in Memory", action: { kind: "memory_note", text: found[1].trim() } };
    }
    if ((found = source.match(/^(?:please )?forget (?:that |about |what i (?:said|told you) about )?(.{3,})$/i)) && !/^(?:it|this|that|them|everything|all(?: of it)?|about it)$/i.test(found[1])) {
      return { handledLocally: true, type: "memory.delete", label: "Will remove a memory", action: { kind: "memory_delete", text: found[1].trim() } };
    }
    if (/^(?:edit|update|change) (?:my |the )?memory(?: file)?$/.test(text)) return { handledLocally: true, type: "memory.open", label: "Will open Memory", action: { kind: "memory_open" } };

    if (/^(?:(?:what(?:'s| is| are)|show(?: me)?|list|tell me|read me|see) (?:all )?(?:of )?(?:my |the )(?:open |current |remaining |unfinished )?(?:tasks?|to-?dos?|to-?do list|task list|homework)|(?:show(?: me)?|list) (?:all )?(?:open |current |remaining |unfinished )?(?:tasks|to-?dos))(?: (?:right now|now|left))?$|^what do i (?:still )?(?:have|need) (?:left )?to (?:do|finish)$|^what(?:'s| is) left to do$/.test(text)) {
      return { handledLocally: true, type: "tasks.open", label: "Will list your tasks", action: { kind: "tasks_open" } };
    }
    if (found = text.match(/^what (?:tasks )?do i (?:still )?(?:have|need) to (?:do|finish) (today|tonight|tomorrow|this week)$|^(?:what (?:are|is) my (?:tasks|homework) (?:for )?|anything (?:else )?due )(today|tonight|tomorrow|this week)$/)) {
      return { handledLocally: true, type: "calendar.agenda", label: "Will list what is due", action: { kind: "agenda_day", when: found[1] || found[2] } };
    }
    if (LEFT_TO_DO.test(text)) return { handledLocally: true, type: "tasks.open", label: "Will list your tasks", action: { kind: "tasks_open" } };
    if (found = text.match(DUE_ON)) return { handledLocally: true, type: "calendar.agenda", label: "Will list what is due", action: { kind: "agenda_day", when: found[1] || found[2] || found[3] } };
    if (UNDO_LAST.test(text)) return { handledLocally: true, type: "task.undo", label: "Will undo the last change", action: { kind: "undo_last" } };
    if (ALL_TASKS.test(text)) return { handledLocally: true, type: "task.clear_all", label: "Will delete every task", action: { kind: "tasks_clear_all" } };
    if (/^(?:clear|remove|delete|hide) (?:all )?(?:of )?(?:my |the )?(?:completed|finished|done)(?: tasks?| ones| items)?$/.test(text)) {
      return { handledLocally: true, type: "task.clear_completed", label: "Will clear completed tasks", action: { kind: "tasks_clear_completed" } };
    }
    // "My homework is hard" is talk. It is a list after a colon or a new line, or when it names work.
    if ((found = raw.match(/^(my (?:tasks|to-?dos|homework)(?: for (?:today|tonight|tomorrow|this week))? (?:are|is)|(?:add|i have|here are) (?:these|the following|my) (?:tasks|to-?dos|things)(?: to do| to my list)?|add tasks|tasks)(\s*:|[ \t]*[\n\r]|\s)\s*((?:.|[\n\r])+)$/i)) && (/[:\n\r]/.test(found[2]) || /^add/i.test(found[1]) || WORK_LIST.test(found[3]) && !NOT_A_WORK_LIST.test(found[3]))) {
      const when = (raw.match(/^my \S+ for (today|tonight|tomorrow|this week)\b/i) || [])[1];
      return { handledLocally: true, type: "task.add", label: "Will add tasks", action: { kind: "tasks_add", text: found[3].trim(), when: when ? when.toLowerCase() : "" } };
    }
    // "homework: math worksheet, read ch 4, essay" is a list too.
    if (found = this.headedList(original)) return { handledLocally: true, type: "task.add", label: "Will add tasks", action: { kind: "tasks_add", text: found.text, when: found.when } };
    if ((found = source.match(/^add\s+(.+?)\s+(?:to|on|onto) (?:(?:my|the) (?:tasks|task list|to-?do list|to-?dos|list|reminders)|(?:tasks|task list|to-?do list|reminders))$/i)) && !/^[\d\s,.]+$/.test(found[1])) {
      return { handledLocally: true, type: "task.add", label: "Will add task", action: /[,;]|\band\b/i.test(found[1]) ? { kind: "tasks_add", text: found[1].trim(), when: "" } : { kind: "task_add", text: found[1].trim() } };
    }

    // "I have to finish the lab report and email my coach": said to AATA, that is work to put on the list.
    // Asking for help with it, or for maths, is not. "I need to ... by Friday" is read by parseTask.
    if (!asks && (found = raw.match(new RegExp(`${I_HAVE_TO}(${WORK_VERB}\\s+(?:.|[\\n\\r])+)$`, "i"))) && !(this.looksTemporal(text) && /^(?:i )?need to\b/.test(text)) && !ASKS_FOR_HELP.test(found[1]) && !NOT_WORK_TO_DO.test(found[1])
      || !asks && (found = raw.match(new RegExp(`${I_HAVE_TO}((?:study|review|prep|prepare|cram|get ready) for\\s+.+)$`, "i"))) && !ASKS_FOR_HELP.test(found[1])) {
      return { handledLocally: true, type: "task.add", label: "Will add tasks", action: { kind: "tasks_add", text: found[1].trim(), when: "" } };
    }
    if (!asks && !/\bevery\b/.test(text) && !ASKS_FOR_HELP.test(source) && !notAPlan(source) && ((found = source.match(TEST_DAY)) && this.looksTemporal(found[1].toLowerCase()) || (found = source.match(TEST_IS)) && this.looksTemporal(found[2].toLowerCase()) && !/\bdue\b/i.test(found[2]))) {
      const event = found[2] ? `${found[1]} ${found[2]}` : found[1];
      return { handledLocally: true, type: "calendar.add", label: calendarAddLabel(event), action: { kind: "calendar_add", text: event.trim() } };
    }

    if (found = source.match(/^mark\s+(.+?)\s+(?:as\s+)?(?:not (?:done|finished|complete|completed)|undone|unfinished|incomplete)$/i)) {
      return { handledLocally: true, type: "task.reopen", label: "Will reopen a task", action: { kind: "task_reopen", text: bare(found[1]) } };
    }
    if ((found = source.match(/^(?:reopen|undo|uncheck|untick|un-?complete|restore|bring back)\s+(.+)$/i)
      || source.match(/^(?:(?:actually|wait|oh|no|oops|sorry|hmm)[, ]+)*i (?:did not|didn['\u2019]?t|have not|haven['\u2019]?t) (?:actually )?(?:finish(?:ed)?|do|done|completed?)\s+(.+?)(?: yet)?$/i)
      || source.match(/^(?:(?:actually|wait|oh|no|oops|sorry|hmm)[, ]+)*i(?:['\u2019]m| am) not (?:done|finished) with\s+(.+?)(?: yet)?$/i)) && (namesTask(bare(found[1]), state, true) || namesTask(bare(found[1]), state))) {
      return { handledLocally: true, type: "task.reopen", label: "Will reopen a task", action: { kind: "task_reopen", text: bare(found[1]) } };
    }
    if (found = source.match(/^mark\s+(.+?)\s+as\s+(?:done|finished|completed?)$/i)) {
      return { handledLocally: true, type: "task.done", label: "Will complete task", action: { kind: "task_done", text: bare(found[1]) } };
    }
    if (!asks && (found = source.match(/^(?:check|tick|cross)\s+off\s+(.+?)(?:\s+(?:from|on)\s+(?:my|the)\s+list|\s+item)?$/i))) {
      return { handledLocally: true, type: "task.done", label: "Will complete task", action: { kind: "task_done", text: bare(found[1]) } };
    }
    if (!asks && (found = source.match(/^(?:check|tick|cross)\s+(.+?)\s+off(?: my list)?$/i) || source.match(/^(.+?)\s+(?:is|are)\s+(?:all |now )?(?:done|finished|completed?)$/i)) && namesTask(bare(found[1]), state)) {
      return { handledLocally: true, type: "task.done", label: "Will complete task", action: { kind: "task_done", text: bare(found[1]) } };
    }

    if (((found = source.match(/^rename\s+(.+?)\s+(?:to|as)\s+(.+)$/i)) && !/\b(?:variable|function|method|column|file|folder)\b/i.test(found[1])) || ((found = source.match(/^change\s+(.+?)\s+to\s+(.+)$/i)) && namesTask(bare(found[1]), state) && !this.looksTemporal(found[2].toLowerCase()) && !/\bpriority$/i.test(found[2]))) {
      return { handledLocally: true, type: "task.rename", label: "Will rename a task", action: { kind: "task_rename", target: bare(found[1]), text: found[2].trim().replace(/^["']|["']$/g, "") } };
    }
    if ((found = source.match(/^(?:set|change|make)\s+(?:the )?priority (?:of|for|on)\s+(.+?)\s+(?:to |as )?(top|high|medium|normal|low|urgent)$/i)
      || source.match(/^(?:make|set|mark|change|give)\s+(.+?)\s+(?:to |as |a )?(top|high|medium|normal|low|urgent|important)(?: priority)?$/i))
      && (/\bpriority\b/i.test(source) || namesTask(bare(found[1]), state)) && namesTask(bare(found[1]).replace(/\s+(?:to|as)$/i, ""), state)) {
      const word = found[2].toLowerCase();
      return { handledLocally: true, type: "task.priority", label: "Will change a priority", action: { kind: "task_priority", text: bare(found[1]).replace(/\s+(?:to|as)$/i, ""), priority: ["top", "high", "urgent", "important"].includes(word) ? "high" : word === "low" ? "low" : "medium" } };
    }
    if ((found = text.match(SHIFT_DATE)) && !NON_CALENDAR_TARGET.test(bare(found[1]))) {
      const sooner = found[2] === "up" || /^(?:earlier|sooner)$/.test(found[5] || ""), count = /^an?$/.test(found[3]) ? 1 : Number(found[3]);
      return { handledLocally: true, type: "calendar.move", label: "Will move it", action: { kind: "calendar_move", target: bare(found[1]).replace(/\s+back$/, ""), when: `${count} ${found[4]}${count === 1 ? "" : "s"} ${sooner ? "earlier" : "later"}` } };
    }
    if ((found = source.match(/^(?:move|reschedule|push(?: back)?|shift|bump|postpone|delay)\s+(.+?)\s+(?:back\s+)?(?:to|until|till)\s+(.+)$/i)) && this.looksTemporal(found[2].toLowerCase()) && namesTask(bare(found[1]), state)) {
      return { handledLocally: true, type: "calendar.move", label: "Will move a task", action: { kind: "calendar_move", target: bare(found[1]), when: found[2].trim().toLowerCase() } };
    }
    if ((found = source.match(/^(?:push back|postpone|delay|reschedule)\s+(.{2,80})$/i)) && namesTask(bare(found[1]), state)) {
      return { handledLocally: true, type: "calendar.move", label: "Will ask for a new day", action: { kind: "calendar_move", target: bare(found[1]), when: "" } };
    }
    if (found = source.match(/^(?:change|move|set)\s+(?:the )?(?:due date|deadline|date)\s+(?:of|for)\s+(.+?)\s+to\s+(.+)$/i)) {
      return { handledLocally: true, type: "calendar.move", label: "Will change a due date", action: { kind: "calendar_move", target: bare(found[1]), when: found[2].trim() } };
    }
    if (!asks && !notAPlan(source) && !UNSURE.test(untimed) && (found = source.match(/^(.{2,80}?)\s+(?:is|are)\s+(?:now\s+|actually\s+)?due\s+(?:on |by )?(.+)$/i)) && this.looksTemporal(found[2].toLowerCase())) {
      if (namesTask(bare(found[1]), state)) return { handledLocally: true, type: "calendar.move", label: "Will change a due date", action: { kind: "calendar_move", target: bare(found[1]), when: found[2].trim() } };
      return { handledLocally: true, type: "task.add", label: "Will add task", action: { kind: "task_add", text: `${bare(found[1])} due ${found[2].trim()}` } };
    }
    if (!asks && !notAPlan(source) && !UNSURE.test(untimed) && (found = source.match(/^(?:(?:add|create|schedule|i(?:'ve| have)?(?: got)?|there(?:'s| is))\s+)?(?:a |an |some |my |the )?(.{2,80}?)\s+due\s+(?:on |by )?(?!to\b)(.+)$/i)) && this.looksTemporal(found[2].toLowerCase()) && !CALENDAR_EVENT_NOUN.test(found[1].toLowerCase()) && !/^(?:remind|remember|put|make|move|change(?!\s+(?:and|&)\s)|show|set|task|tasks|note|todo|new|list|need|plan|anything|something|nothing|everything)\b/i.test(found[1])) {
      const task = `${bare(found[1])} due ${found[2].trim()}`;
      return { handledLocally: true, type: "task.add", label: "Will add task", action: { kind: "task_add", text: task } };
    }

    if ((found = source.match(/^(?:delete|remove|drop|take|scratch)\s+(.+?)\s+(?:from|off(?: of)?) (?:my |the )?(?:tasks|task list|list|to-?dos?|to-?do list)$/i))
      || ((found = source.match(/^(?:delete|remove|drop|get rid of|scratch)\s+(.+)$/i)) && !/^(?:memory|memories|note)\b/i.test(bare(found[1])) && namesTask(bare(found[1]), state) && !CALENDAR_EVENT_NOUN.test(found[1].toLowerCase()))) {
      return { handledLocally: true, type: "task.delete", label: "Will delete task", action: { kind: "task_delete", text: bare(found[1]) } };
    }
    // Named like work but not on the list: AATA says so itself, or a small model answers as if it had deleted it.
    if ((found = source.match(UNKNOWN_WORK)) && !NOT_ABOUT_TASKS.test(found[1]) && !CALENDAR_EVENT_NOUN.test(found[1].toLowerCase())) {
      return { handledLocally: true, type: "task.delete", label: "Will delete task", action: { kind: "task_delete", text: bare(found[1]) } };
    }
    if (found = text.match(/^(?:open |show )?(?:me )?(?:my |the )?(week|month) view$/)) {
      return { handledLocally: true, type: "calendar.open", label: "Will open Calendar", action: { kind: "calendar_open", view: found[1] } };
    }
    return null;
  }

  // An ordinary question about the world, which Wikipedia can answer better than a small model.
  // Not about the student, not maths, code, writing, tasks or chat. Only asked when Web is on.
  // "Hoover Dam history": a topic and nothing else. With Web turned on, that is something to look up.
  isTopic(text) { return /^(?!(?:(?:hi|hello|hey|yo|thanks?|thank you|thx|ok(?:ay)?|lol|cool|nice|good|great|bye|yes|yeah|no|nope|maybe|sorry|help|please|write|solve|make|give|fix|translate|explain|define|describe|simplify|rewrite|check|show|tell|teach|quiz|open|what|whats|what's|who|whom|whose|when|where|which|has|have|add|start|stop|calculate|convert|factor|graph|plot|try|again|more|shorter|longer|simpler|why|how|can|could|should|would|will|do|does|did|is|are|am|was|were|let'?s)\b))(?=.*[a-z]{4})(?!.*\b(?:story|poem|song|joke|riddle|essay|homework|hw|code|loops?|i|i'?m|me|my|mine|you|your|we|us|our|it|that|this|them)\b)(?!.*[=+*^<>\/])(?:[\w'.,-]+ ?){1,6}$/i.test(text); }

  isFactualQuestion(text) {
    const asked = text.replace(/\u2019/g, "'").replace(/^(?:hey |ok |okay |so |and |please )+/, "").replace(/^(?:can|could|would) you (?:please )?(?:tell me|explain)(?: to me)?\s+/, "tell me ").replace(/^(?:do you know|i want to know|i wonder)\s+/, "").trim();
    if (!/^(?:who|whom|whose|what|when|where|which|why|how|is|are|was|were|did|does|do|has|have|define|describe|explain|tell me)\b|^(?:the )?(?:capital|population|history|causes?|meaning|definition|difference|inventor|founder|purpose|effects?|discovery) (?:of|between)\b/.test(asked) || asked.split(" ").length < (/^(?:define|describe|explain)\b/.test(asked) ? 2 : 3) || asked.split(" ").length > 30) return false;
    const about = asked.replace(/^tell me (?:some |a )?(?:facts? |more |something )?(?:about )?/, "").replace(/^explain (?:to me )?/, "").replace(/\bthe us\b|\bus(?= (?:president|presidents|vice president|government|civil war|constitution|history|senate|congress|supreme court|army|navy|military|states?|economy|population|dollar|capital|flag|revolution|declaration|treasury|bill of rights)\b)/g, "united states");
    if (/\b(?:mom|mommy|mum|dad|daddy|grandma|grandpa|granny|aunt|uncle(?! (?:sam|tom))|cousin|boyfriend|girlfriend|bf|gf|roommate|stepmom|stepdad|coach|classmate|teacher|counsell?or)\b|\b(?:brother|sister|mother|father)\b(?! (?:of|teresa|earth|nature|tongue))|\b(?:mr|mrs|ms)\b/.test(about) || /\b(?:pregnant|ignoring|avoiding|dating|jealous|crush|cheating on|mad at|angry (?:at|with)|upset|broke up with|break(?:ing)? up with|ghosting|gossiping|flirting|in love with|friends with|talking to|fighting with|annoyed|annoying|grounded)\b|^(?:is|are|was|why is|why are|why was) (?:\S+ ){1,2}(?:mad|angry|sad|ok|okay|sick|single|mean|absent|home|here|crying|lying|weird|cute|rude|coming|leaving)$|\bdoing$|\b(?:in|at) (?:class|practice|lunch)$/.test(about) || /^(?:(?:short|bedtime|scary|funny|fun|quick) )*(?:story|riddle|tale)\b|\bstory (?:about|where|with)\b/.test(about) || /\d\s*(?:times|over|x|squared|cubed|to the power)\b|\b(?:hundred|thousand|million) times\b|\b(?:what(?:'s| is)|find|value of) [a-z] (?:if|when|in|for)\b|\b\d*[a-z] is \d|\b(?:slope|factorial|hypotenuse|midpoint|perimeter|[xy]-intercept|gcf|lcm|greatest common factor|least common multiple|remainder when)\b|\barea of (?:a|an|the) (?:circle|triangle|square|rectangle|sphere|cylinder|trapezoid)\b|\(\s*-?\d+\s*,/.test(about) || /\b(?:for|while|infinite|nested) loops?\b|\bpointers?\b|\b(?:linked list|hash ?(?:map|table)|binary search|stack overflow|data type|if statement|boolean|syntax error)\b|^(?:what(?:'s| is| are) |define |explain )?(?:an? )?(?:variable|loop|array|string|function|class|object|integer|float|method)s?$/.test(about)) return false;
    if (/\b(?:i|i'm|i've|me|my|mine|we|our|us|you|your|yours|aata|sage|vera)\b/.test(about)) return false;
    if (/\b(?:it|he|she|they|him|them|these|those|this|that)$|^(?:(?:what|who|why|how|where|when)(?:'s| is| was| are| were| did| does| do)?|is|are|was|were|did|does|do)\s+(?:it|he|she|they|this|that|these|those|there)\b|^(?:it|this|that|these|those)\b/.test(about)) return false;
    if (/[=^]|\d\s*[-+*\/\u00d7\u00f7]\s*\d|\d\s*%|\b(?:solve|simplify|factor|integrate|differentiate|calculate|evaluate|convert|equation|plus|minus|multiplied|divided|square root|cube root|derivative|integral|percent of|how many (?:\w+ )?(?:in|are in) (?:a |an |one |\d))\b/.test(about)) return false;
    if (/\b(?:code|coding|program|programming|python|javascript|typescript|java|html|css|sql|api|regex|compiler|bug|debug|github|git|script|recursion|algorithm)\b|c\+\+/.test(about)) return false;
    if (/\b(?:write|rewrite|draft|compose|brainstorm|pretend|imagine|translate|proofread|poem|haiku|lyrics|joke|slogan|caption|outline)\b/.test(about)) return false;
    if (/\b(?:tasks?|to-?dos?|homework|calendar|schedule|reminders?|timer|deadline|due|today|tonight|tomorrow|yesterday|this (?:week|morning|evening|weekend)|right now)\b/.test(about)) return false;
    if (/^how to\b|\b(?:should|best way|better|advice|tips|recommend|feel|feeling)\b|^(?:what's|what is|how's|how is) (?:up|new|good|wrong|going|life|everything)\b/.test(about)) return false;
    return !lookupLimit(text);
  }

  parseTask(text, original) {
    const source = String(original || "").replace(/\s+/g, " ").trim();
    if (/^(?:open |show |bring up )?(?:my )?(?:tasks|task list|to-?do list|task queue)$|^what is on my to-?do list$/.test(text)) return { handledLocally: true, type: "tasks.open", label: "Will open widget: Tasks", action: { kind: "tasks_open" } };
    const add = source.match(/^(?:add task:?|task:?|new task:?|create a task called)\s+(.+)$/i)
      || source.match(/^add\s+(.+?)\s+to (?:my )?(?:tasks|task list|reminders)$/i)
      // "add a task to buy milk" — task-first phrasing, at least as common as the
      // object-first form above. Without this, every such request fell through to
      // parseCalendar's `/^add\b/` + any date word catch-all and silently became a
      // calendar event instead, since parseTask returning null is what let it through.
      || source.match(/^(?:add|create|make)\s+(?:a\s+)?(?:new\s+)?task(?:\s*:)?\s+(?:to\s+)?(.+)$/i)
      || source.match(/^(?:put)\s+(.+?)\s+on (?:my )?(?:list|task list)$/i)
      || source.match(/^(?:remind me to|remember to|make a reminder to|don'?t let me forget to)\s+(.+)$/i);
    if (add) return { handledLocally: true, type: "task.add", label: "Will add task", action: { kind: "task_add", text: add[1].trim() } };
    if (/^(i need to|need to)\b/.test(text) && (this.looksTemporal(text) || /\bby\b/.test(text))) return { handledLocally: true, type: "task.add", label: "Will add task", action: { kind: "task_add", text: original.replace(/^(i need to|need to)\s*/i, "") } };
    const complete = source.match(/^(?:done|complete|mark done|mark complete)\s+(.+)$/i)
      || source.match(/^mark\s+(.+?)\s+(?:done|complete)$/i)
      || source.match(/^(?:finish|check off)\s+(.+?)(?:\s+item)?$/i);
    if (complete && !/^(?:complete|finish)\s+(?:the|this)\s+(?:square|sentence|equation|pattern|sequence|phrase|analogy|quote|lyrics?)\b/i.test(source)) return { handledLocally: true, type: "task.done", label: "Will complete task", action: { kind: "task_done", text: complete[1].trim() } };
    if (/^(delete|remove) task\b/.test(text)) return { handledLocally: true, type: "task.delete", label: "Will delete task", action: { kind: "task_delete", text: original.replace(/^(delete|remove) task\s*/i, "") } };
    // "delete the task about the lab", "remove my essay task" - the task named by what it is about.
    const deleteNamed = text.match(/^(?:delete|remove)\s+(?:the|my)\s+task\s+(?:about|called|named|for|on)?\s*(.{2,80})$/)
      || text.match(/^(?:delete|remove)\s+(?:the|my)\s+(.{2,80}?)\s+task$/);
    if (deleteNamed) return { handledLocally: true, type: "task.delete", label: `Will delete task "${deleteNamed[1].replace(/^the\s+/, "")}"`, action: { kind: "task_delete", text: deleteNamed[1].replace(/^the\s+/, "") } };
    if (/^clear completed$/.test(text)) return { handledLocally: true, type: "task.clear_completed", label: "Will clear completed tasks", action: { kind: "tasks_clear_completed" } };
    return null;
  }

  parseFocus(text, original) {
    if (/^(?:focus mode|start focus|start deep work|focus for\s+\d+\s+minutes?|(?:start|begin) (?:a )?\d+[- ]minute focus (?:timer|block)|i need \d+ minutes? of focus)\b/.test(text)) return { handledLocally: true, type: "focus.start", label: "Will start focus workspace", action: { kind: "focus_start", text: original } };
    if (/^(pause|stop) focus$/.test(text)) return { handledLocally: true, type: "focus.pause", label: "Will pause focus", action: { kind: "focus_pause" } };
    if (/^(resume|continue) focus$/.test(text)) return { handledLocally: true, type: "focus.resume", label: "Will resume focus", action: { kind: "focus_resume" } };
    if (/^(end|finish|stop) focus$/.test(text)) return { handledLocally: true, type: "focus.end", label: "Will end focus", action: { kind: "focus_end" } };
    return null;
  }

  parseBrowserRead(text, original, state = {}) {
    const hasUrl = /\bhttps?:\/\/\S+|\bwww\.[^\s]+/i.test(original);
    const asksRead = /\b(read|fetch|load|summarize|summarise|explain|teach me from|quiz me (?:from|on)|use this site|use this page)\b|^(?:(?:please|can you|could you)\s+)*(?:look ?up|search(?: for)?)\s+(?:https?:\/\/|www\.)/i.test(original);
    return hasUrl && asksRead ? this.browserReadRoute(original, state) : null;
  }

  browserReadRoute(original, state = {}) {
    if (!state.webMode) {
      return { handledLocally: true, type: "live_data.required", label: "Web required: browser read", action: { kind: "web_required", query: original, reason: "browser_read" }, cleanedInput: original };
    }
    return { handledLocally: false, type: "browser.read", label: "Will read webpage", toolMode: "browser_read", cleanedInput: original };
  }

  parseWeather(text, original, state = {}, webEnabledForRequest = false) {
    if (!this.isWeatherRequest(text)) return null;
    const webEnabled = Boolean(state.webMode || webEnabledForRequest);
    if (!webEnabled) {
      return { handledLocally: true, type: "live_data.required", label: "Web required: weather", action: { kind: "web_required", query: original, reason: "weather" } };
    }
    const location = this.extractWeatherLocation(text) || state.defaultWeatherLocation || null;
    if (!location) {
      return { handledLocally: true, type: "weather.location_required", label: "Weather needs location", action: { kind: "weather_location_required", query: original } };
    }
    const inlineLocation = this.extractWeatherLocation(text);
    const cleanedInput = inlineLocation ? original : `${original} in ${location}`;
    return { handledLocally: false, type: "web.weather", label: `Will get weather${location ? `: ${location}` : ""}`, toolMode: "weather", cleanedInput };
  }

  // Words that say when: a day, a part of the calendar that leaves the day open, or a clock time.
  looksTemporal(text) {
    const plain = plainWords(text);
    return HAS_DAY.test(plain) || VAGUE_DAY.test(plain) || HAS_CLOCK.test(plain);
  }

  isExplicitWebRequest(text) {
    return /^(search|google|look up|lookup|find sources|find me|find a|find an|find|show me|give me|recommend|suggest|pull up|open|play|watch|web search)\b/.test(text)
      && (/\b(website|websites|site|sites|resource|resources|source|sources|search|look up|lookup|news|price|score|weather|practice|prep)\b/.test(text) || RESOURCE_REQUEST_PATTERN.test(text) || MEDIA_SEARCH_PATTERN.test(text));
  }
  isAcademicDomainRequest(text) { return ACADEMIC_DOMAIN_PATTERN.test(text); }
  // "Make me a study guide" asks the AI to write one, not to find one.
  isAcademicResourceRequest(text) { return !/^(?:(?:can|could|will|would) (?:you|u) |please |pls )*(?:make|write|create|build|generate|draft)(?: me| us)? (?:a |an |some |my )?(?:\w+ )?(?:study guide|study notes|practice (?:questions?|problems?|test|quiz))\b/i.test(text) && ACADEMIC_DOMAIN_PATTERN.test(text) && !this.isGeneralKnowledgeFraming(text) && (RESOURCE_REQUEST_PATTERN.test(text) || ACADEMIC_RESOURCE_CONTEXT_PATTERN.test(text)); }
  isAcademicLiveDataRequest(text) { return ACADEMIC_LIVE_DOMAIN_PATTERN.test(text) && ACADEMIC_LIVE_INFO_PATTERN.test(text); }
  extractAcademicDomain(text) { const match = text.match(ACADEMIC_DOMAIN_PATTERN); return match ? match[0].replace(/\s+/g, " ").toUpperCase() : ""; }
  isLockInRequest(text) {
    if (this.isGeneralKnowledgeFraming(text)) return false;
    return LOCKIN_PATTERN.test(text)
      || /\b(help me|i need to|lets|let's|get me|put me in|start)\b.*\block\s*in\b/.test(text)
      || /\block\s*in\b.*\b(for|on)\b/.test(text);
  }
  extractLockInTopic(text) {
    return String(text || "")
      .replace(/^(help me|i need to|lets|let's|get me|put me in)\s+/i, "")
      .replace(/^(start\s+)?/i, "")
      .replace(/\block\s*in(?:\s+mode)?(?:\s+(?:for|on))?\b/i, "")
      .replace(/\bacademic\b/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  isSCINextActionRequest(text) { return SCI_NEXT_ACTION_PATTERN.test(text); }
  isVagueLearningRequest(text) { return VAGUE_LEARNING_PATTERN.test(text); }
  hasFileReference(text, allowContextualThis = false) { return FILE_REFERENCE_PATTERN.test(text) || (allowContextualThis && /\b(this|it|that)\b/.test(text)); }
  isFileStudyRequest(text, allowContextualThis = false) { return this.hasFileReference(text, allowContextualThis) && (FILE_TEACH_PATTERN.test(text) || FILE_QUIZ_PATTERN.test(text) || FILE_PLAN_PATTERN.test(text)); }
  isFileTeachRequest(text, allowContextualThis = false) { return this.hasFileReference(text, allowContextualThis) && FILE_TEACH_PATTERN.test(text); }
  isFileQuizRequest(text, allowContextualThis = false) { return this.hasFileReference(text, allowContextualThis) && FILE_QUIZ_PATTERN.test(text); }
  isFilePlanRequest(text, allowContextualThis = false) { return this.hasFileReference(text, allowContextualThis) && FILE_PLAN_PATTERN.test(text); }
  fileStudyAction(text) {
    if (this.isFileQuizRequest(text)) return "quiz";
    if (this.isFilePlanRequest(text)) return "plan";
    if (this.isFileTeachRequest(text)) return "teach";
    return "review";
  }
  isWeatherRequest(text) {
    // "The temperature of the sun" and "how does temperature affect enzymes" are science, not a forecast.
    if (aboutHeat(text)) return false;
    if (!/\b(weather|temperature|forecast|rain|raining|snow|snowing|humidity|wind|aqi)\b/.test(text)) return false;
    if (/\b(?:poem|haiku|story|song|joke|essay|paragraph|lyrics|metaphor)\b/.test(text)) return false;
    if (/^(?:what causes|why does|why do|how does|how do|explain|define|what (?:is|are)) (?:it )?(?:the )?(?:rain|raining|snow|snowing|wind|acid rain)\b(?!.*\b(?:today|tonight|tomorrow|now|forecast|in|at)\b)/.test(text)) return false;
    const hasLiveCue = /\b(today|tomorrow|now|right now|forecast|temperature|rain|raining|snow|snowing|humidity|wind|aqi)\b/.test(text) || /\b(?:in|for|at)\s+[a-z][a-z\s,.'-]{1,80}[?.!]?$/.test(text);
    if (this.isGeneralKnowledgeFraming(text) && !hasLiveCue) return false;
    return true;
  }
  unsupportedDeviceCapability(text) {
    if (/\b(bluetooth)\b/.test(text) && /\b(turn|toggle|enable|disable|connect|disconnect)\b/.test(text)) return "Bluetooth control";
    if (/\b(brightness|screen brightness)\b/.test(text) && /\b(set|change|raise|lower|increase|decrease|turn)\b/.test(text)) return "display brightness";
    if (/\b(spotify|music)\b/.test(text) && /\b(play|pause|skip|next|previous|open|launch)\b/.test(text)) return "media app control";
    if (/\b(window|app window)\b/.test(text) && /\b(move|resize|send|minimize|maximize)\b/.test(text)) return "desktop window control";
    for (const [pattern, label] of UNSUPPORTED_CONTROL_RULES) if (pattern.test(text)) return label;
    return "";
  }
  extractWeatherLocation(text) {
    const match = text.match(/\b(?:in|for|at)\s+([a-z][a-z\s,.'-]{1,80})[?.!]?$/i);
    if (!match) return "";
    return match[1].replace(/\b(today|tomorrow|now|right now|forecast|weather|temperature)\b/gi, "").replace(/[?.!]+$/g, "").replace(/\s+/g, " ").trim();
  }
  isCodeRequest(text) {
    return /\b(write|build|create|make|implement|code)\b.*\b(code|script|program|app|website|html|css|javascript|typescript|python|java|c\+\+|function|class|algorithm|linked list|utility|component|tests?)\b/.test(text);
  }
  isLiveDataRequest(text) {
    if (this.isAcademicLiveDataRequest(text)) return true;
    if (this.isGeneralKnowledgeFraming(text)) return false;
    if (/\b(weather|temperature|forecast|humidity|wind|aqi)\b/.test(text) && !aboutHeat(text)) return true;
    if (/\b(latest|breaking news|news today|today's news)\b/.test(text)) return true;
    if (/\b(news|stock|stocks|crypto|score|sports score)\b/.test(text) && /\b(current|latest|today|now|right now)\b/.test(text)) return true;
    if (/\b(stock price|crypto price|price of|sports score|score today)\b/.test(text)) return true;
    if (/\b(price)\b/.test(text) && /\b(current|latest|today|now|right now|bitcoin|btc|ethereum|eth|aapl|tsla|nvda|googl|msft)\b/.test(text)) return true;
    if (/\bcurrent\b.*\b(president|prime minister|governor|mayor|ceo|office holder)\b|\bwho (?:is|are) the current\b/.test(text)) return true;
    return false;
  }
  isStudyRequest(text) { return /\b(quiz me|test me|make me a quiz|create a quiz|generate a quiz|active recall|flashcards?|help me study|prepare me|prep me|sat prep|psat prep|gpa planning|review uploaded notes|review uploaded file|teach this|teach me|walk me through|teach me the uploaded|teach me this file|practice questions|ap csa|study guide|study plan|uploaded file|uploaded notes|this pdf|the pdf)\b/.test(text) || /\b(explain this|review this|break down this)\b/.test(text); }
  studySubtype(text) {
    if (/\b(quiz me|test me|make me a quiz|create a quiz|generate a quiz|practice questions|give me questions|quiz on|quiz about)\b/.test(text)) return { subtype: "quiz", topic: cleanStudyTopic(text, /\b(quiz me on|quiz me|test me on|test me|make me a quiz on|make me a quiz|create a quiz on|create a quiz|generate a quiz on|generate a quiz|practice questions on|give me questions on|quiz on|quiz about)\b/i) };
    if (/\b(active recall|flashcards?|flashcard me|make flashcards|create flashcards|what should i remember)\b/.test(text)) return { subtype: "recall", topic: cleanStudyTopic(text, /\b(active recall on|active recall|flashcards? for|flashcards? on|flashcard me on|flashcard me|make flashcards for|create flashcards for|what should i remember about)\b/i) };
    if (/\b(study plan|plan my study|study schedule|how should i study|prepare me for|prep me for|help me prepare|roadmap for)\b/.test(text)) return { subtype: "plan", topic: cleanStudyTopic(text, /\b(study plan for|plan my study session for|plan my study|study schedule for|how should i study for|prepare me for|prep me for|help me prepare for|roadmap for)\b/i) };
    if (/\b(review my weak topics|what should i review|review uploaded notes|review uploaded file|review this|review this pdf|review the pdf|analyze this pdf|analyze uploaded file|break down this pdf|break down this file)\b/.test(text)) return { subtype: "review", topic: cleanStudyTopic(text, /\b(review my weak topics|what should i review|review uploaded notes|review uploaded file|review this pdf|review the pdf|review this|analyze this pdf|analyze uploaded file|break down this pdf|break down this file)\b/i) };
    if (/\b(teach me|teach this|walk me through)\b/.test(text)) return { subtype: "explain", topic: cleanStudyTopic(text, /\b(teach me about|teach me|teach this|walk me through)\b/i) };
    if (/\b(explain|what is|what are)\b/.test(text) && /\b(ap csa|sat|psat|calculus|algebra|biology|chemistry|physics|history|study|homework|assignment|test|exam|concept|uploaded file|uploaded notes|this file|this pdf|the pdf)\b/.test(text)) return { subtype: "explain", topic: cleanStudyTopic(text, /\b(explain|what is|what are)\b/i) };
    if (this.isStudyRequest(text)) return { subtype: "explain", topic: text };
    return null;
  }
  isPlanningRequest(text) { return /\b(plan my|plan the|plan this|schedule my|make a plan|draft a plan|build a plan|create a plan|roadmap|catch up plan|deadline plan)\b/.test(text); }
  isDeepRequest(text) { return /\b(explain|analyze|compare|evaluate|develop|argue|why|how|plan|strategy|architecture|debug|review|derive|prove|tradeoffs?|nuanced)\b/.test(text); }
  isGeneralKnowledgeFraming(text) { return /^(what causes|why does|why do|how does|how do|explain|what is|what are|define)\b/.test(text); }
}

function activeFileFromState(state = {}) {
  const fromSci = state.sci?.activeFile || null;
  const fromRoot = state.activeFile || null;
  const sciList = Array.isArray(state.sci?.activeFiles) ? state.sci.activeFiles : [];
  const rootList = Array.isArray(state.activeFiles) ? state.activeFiles : [];
  const file = fromSci || fromRoot || sciList.find(f => f?.fileId || f?.id || f?.fileName) || rootList.find(f => f?.fileId || f?.id || f?.fileName) || null;
  return file ? { ...file, fileId: file.fileId || file.id || null, fileName: file.fileName || file.name || "uploaded file" } : null;
}

function fileStudyScopeFromText(value = "") {
  const text = normalizeNumberWords(String(value || "").trim());
  const scope = {};
  const pages = text.match(/\b(?:pages?|pp\.?)\s*(\d{1,4})(?:\s*(?:-|to|through)\s*(?:pages?\s*)?(\d{1,4}))?/i);
  if (pages) {
    const first = Number(pages[1]);
    const second = Number(pages[2] || pages[1]);
    scope.pageStart = Math.min(first, second);
    scope.pageEnd = Math.max(first, second);
  }
  const chapter = text.match(/\bchapter\s+([a-z0-9]+(?:[.-][a-z0-9]+)*)/i);
  if (chapter) scope.chapter = chapter[1];
  const section = text.match(/\bsection\s+([a-z0-9]+(?:[.-][a-z0-9]+)*)/i);
  if (section) scope.section = section[1];
    const topic = text.match(/^(?:quiz|test) me (?:specifically )?(?:on|about)\s+(.+?)[?.!]*$/i)
    || text.match(/^test my understanding of\s+(.+?)\s+from (?:this|the|my) (?:document|pdf|file|notes)[?.!]*$/i)
    || text.match(/^questions? about\s+(.+?)\s+in (?:this|the|my) (?:document|pdf|file|notes)[?.!]*$/i)
    || text.match(/^make (?:a )?(.+?) quiz using (?:this|the|my) (?:document|pdf|file|notes)[?.!]*$/i)
    || text.match(/^(?:summari[sz]e|give me (?:a )?summary of)\s+(.+?)\s+(?:from|in|according to)\s+(?:(?:this|the)\s+)?(?:document|pdf|file)[?.!]*$/i);
  const genericSource = /^(?:(?:this|that|it)(?:\s+(?:document|pdf|file|upload|notes?))?|(?:the|my|uploaded|active)\s+(?:document|pdf|file|upload|notes?)|what i (?:just )?read)$/i;
  if (topic && !pages && !chapter && !section && !genericSource.test(topic[1].trim())) scope.topic = topic[1].trim();
  return Object.keys(scope).length ? scope : null;
}

function recentAssistantText(state = {}) {
  const messages = Array.isArray(state.recentMessages)
    ? state.recentMessages
    : Array.isArray(state.history)
      ? state.history
      : [];
  const message = [...messages].reverse().find(item => {
    const role = String(item?.role || "").toLowerCase();
    return role === "assistant" && String(item?.content || item?.text || "").trim();
  });
  return String(message?.content || message?.text || "").trim();
}

function activeTasksFromState(state = {}) {
  const direct = Array.isArray(state.tasks) ? state.tasks : state.tasks?.tasks;
  const sciTasks = state.sci?.tasks;
  const tasks = Array.isArray(direct) ? direct : Array.isArray(sciTasks) ? sciTasks : [];
  return tasks.filter(task => task && !["completed", "archived", "deleted"].includes(String(task.status || "").toLowerCase()));
}

function taskMatchesTopic(task = {}, topic = "") {
  const haystack = `${task.title || ""} ${task.subject || ""} ${task.tags || ""}`.toLowerCase();
  const needle = String(topic || "").toLowerCase().trim();
  if (!needle) return false;
  if (haystack.includes(needle)) return true;
  const ignored = new Set(["the", "my", "task", "item", "work"]);
  const terms = needle.split(/\s+/).filter(term => term.length > 2 && !ignored.has(term));
  return terms.length > 0 && terms.every(term => haystack.includes(term));
}

function extractSuggestedTaskFromContext(state = {}) {
  const recent = recentAssistantText(state);
  if (!recent) return "";
  const quoted = recent.match(/["']([^"'\n]{3,160})["']/);
  if (quoted) return quoted[1].trim();
  const suggestion = recent.match(/(?:suggest|recommend)(?:ed|s|ing)?(?:\s+(?:that you|you|adding|to))?\s+([^\n.!?]{3,160})/i);
  return suggestion ? suggestion[1].trim().replace(/^(?:should|could)\s+/i, "") : "";
}

function mathExpressionFromContext(state = {}) {
  const recent = recentAssistantText(state);
  if (!recent) return "";
  const matches = [...recent.matchAll(/(?:^|[\s`(])(?:y|f\s*\(\s*x\s*\))\s*=\s*([^\n,;!?`]{1,120})/gi)];
  if (!matches.length) return "";
  return String(matches[matches.length - 1][1] || "")
    .replace(/[.)]+$/g, "")
    .trim();
}

function normalizeWidgetOpenTarget(value = "") {
  return String(value || "")
    .toLowerCase()
    .replace(/\baata\b/g, "")
    .replace(/\bwidget\b/g, "")
    .replace(/\bpanel\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanGraphWidgetExpression(value = "") {
  const clean = String(value || "")
    .replace(/^(graph|plot|draw|visualize)\s+/i, "")
    .replace(/^(it|this|that)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean;
}

function buildContextFlags(route = {}, intent = null, routeTarget = "", category = "") {
  const type = String(route.type || "");
  const kind = String(route.action?.kind || "");
  const toolMode = String(route.toolMode || "none");
  const agentMode = String(route.agentMode || "");
  const target = String(routeTarget || "");
  const cat = String(category || intent?.category || "");
  const isAI = !route.handledLocally || ["SAGE_RESPONSE", "VERA_RESPONSE"].includes(target);
  const isStudy = cat.startsWith("study.") || type.startsWith("study.");
  const isPlanning = cat.includes("plan") || type.includes("plan") || target === "VERA_RESPONSE";
  const isWeb = cat.startsWith("web.") || type.startsWith("web.") || type === "live_data.required" || toolMode.startsWith("web") || toolMode === "research" || target === "WEB_REQUEST";
  const isFile = cat === "file.workspace" || type.startsWith("file.") || type.startsWith("study.file") || kind.startsWith("file_");
  const isGraph = cat === "local.graph" || type === "graph.open" || kind === "graph_open";
  const isTask = cat.startsWith("local.task") || target === "TASK_ACTION" || /^tasks?_/.test(kind);
  const isCalendar = cat.startsWith("local.calendar") || ["calendar_open", "calendar_view", "calendar_add", "calendar_nav", "calendar_recurrence", "calendar_move", "calendar_cancel", "agenda_day", "when_is", "schedule_day"].includes(kind);
  const isTimer = target === "FOCUS_SESSION" || /^(timer|focus|pomodoro)/.test(type) || /^(timer|focus|pomodoro)/.test(kind);
  const isWidgetControl = type.startsWith("widget.") || type.startsWith("widgets.") || cat === "widget.command";
  const isFollowUp = Boolean(intent?.subtype === "contextual_followup" || route.contextual);
  // "What is my locker number?" can only be answered from what the student saved.
  const aboutStudent = /\b(?:i|i'm|me|my|mine|myself)\b/i.test(String(route.originalInput || "").replace(/\u2019/g, "'"));
  return {
    contractVersion: ROUTE_CONTRACT_VERSION,
    authority: ROUTE_AUTHORITY,
    includeHistory: Boolean(isAI),
    includeJournal: Boolean(isAI && isFollowUp),
    includeTasks: Boolean(isTask || isPlanning || cat.startsWith("sci.") || isStudy),
    includeCalendar: Boolean(isCalendar || isPlanning || cat.startsWith("sci.")),
    includeMemory: Boolean(cat === "system.memory" || cat === "query.memory" || type === "memory.query" || isStudy || agentMode === "vera_only" || target === "VERA_RESPONSE" || (isAI && aboutStudent)),
    includeActiveFile: Boolean(isFile || isStudy),
    includeGraph: Boolean(isGraph),
    includeTimer: Boolean(isTimer),
    includeWidgets: Boolean(isWidgetControl || isGraph || isFile || (isAI && isFollowUp)),
    includeWebResults: Boolean(isWeb),
    requiresWeb: Boolean(isWeb),
    isFollowUp,
    isLocalAction: Boolean(route.handledLocally),
    isAIRequest: Boolean(isAI)
  };
}

function buildRouteAlternates(route = {}, intent = null, category = "") {
  const source = [
    route.cleanedInput,
    route.action?.query,
    route.action?.text,
    route.action?.expression,
    intent?.params?.query,
    intent?.params?.topic,
    intent?.params?.expression,
    intent?.params?.args
  ].filter(Boolean).join(" ").toLowerCase();
  const current = String(category || intent?.category || route.type || "");
  const alternates = [];
  const add = (candidate, confidence, reason) => {
    if (!candidate || candidate === current || alternates.some(item => item.category === candidate)) return;
    alternates.push({ category: candidate, confidence, reason });
  };
  if (/\b(graph|plot|curve|function)\b/.test(source)) add("local.graph", 0.54, "mentions graph or plot");
  if (/\b(pdf|file|document|uploaded|upload|notes?)\b/.test(source)) add("file.workspace", 0.58, "mentions file or upload context");
  if (/\b(quiz|teach|study|review|analyze|analyse|break down|flashcards?|active recall|practice questions)\b/.test(source)) add("study.explain", 0.56, "mentions study workflow");
  if (/\b(timer|minutes?|mins?|pomodoro|focus)\b/.test(source)) add("local.timer", 0.52, "mentions time or focus");
  if (/\b(task|todo|remind me|assignment|done|complete)\b/.test(source)) add("local.task.add", 0.52, "mentions task or reminder");
  if (/\b(latest|current|today|weather|stock|price|news|score|youtube|website|search|look up)\b/.test(source)) add("web.search", 0.5, "may require live or external data");
  return alternates
    .filter(item => item.category !== current)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 3);
}

function buildRouteMetadata(route = {}, intent = null, routeTarget = "", confidence = 0.7, category = "", contextFlags = {}, alternates = []) {
  const actionKind = route.action?.kind || "";
  const agentMode =
    route.agentMode ||
    (routeTarget === "VERA_RESPONSE" ? "vera_only" : routeTarget === "SAGE_RESPONSE" ? "sage_only" : null);
  const input =
    route.cleanedInput ||
    route.action?.query ||
    route.action?.text ||
    intent?.params?.query ||
    intent?.params?.topic ||
    intent?.params?.args ||
    "";
  return {
    contractVersion: ROUTE_CONTRACT_VERSION,
    authority: ROUTE_AUTHORITY,
    type: route.type || "unknown",
    category: category || intent?.category || "unknown",
    intent: intent?.category || category || route.type || "unknown",
    subtype: intent?.subtype || route.type || "route",
    action: actionKind || (route.handledLocally ? "local" : "ai_request"),
    actionParams: route.action && typeof route.action === "object" ? { ...route.action } : {},
    originalInput: input,
    userInput: route.originalInput || input,
    normalizedInput: normalizeNumberWords(input || ""),
    handledLocally: Boolean(route.handledLocally),
    routeTarget,
    agentMode,
    toolMode: route.toolMode || "none",
    confidence: Math.max(0, Math.min(1, Number(confidence || 0))),
    confidenceReason: route.label || intent?.subtype || route.type || "router decision",
    alternates,
    contextFlags,
    fallbackAllowed: !route.handledLocally,
    reason: route.label || "",
    routerVersion: "3.5.0",
    timestamp: Date.now(),
    executionId: route.executionId || route.action?.idempotencyKey || uid("execution"),
    agentOverride: Boolean(route.agentOverride),
    complexity: route.complexity || scoreTaskComplexity(route.originalInput || input, intent)
  };
}

export const TIC_CONTRACT_VERSION = 1;
export const TIC_AUTHORITY = "frontend";

export function buildUnderstandingPlan(rawInput = "", normalizedInput = "", state = {}) {
  const raw = String(rawInput || "").trim();
  const normalized = normalizeNumberWords(normalizedInput || raw);
  const source = normalized.toLowerCase();
  const widgetContext = state?.widgetContext || null;
  const activeWidget = widgetContext?.activeWidget || null;
  const activeFile = activeFileFromState(state) || null;
  const requests = [];
  const addRequest = value => { if (value && !requests.includes(value)) requests.push(value); };
  if (/\b(quiz|test me|practice questions?|active recall)\b/.test(source)) addRequest("quiz");
  if (/\b(teach|explain|break down|walk me through|help me understand)\b/.test(source)) addRequest("teach");
  if (/\b(graph|plot|curve)\b/.test(source)) addRequest("graph");
  if (/\b(search|find|look up|latest|current|today|news|weather|price|score)\b/.test(source)) addRequest("live_lookup");
  if (/\b(open|show|close|minimize|restore|move|resize|pin|unpin)\b/.test(source)) addRequest("workspace_control");
  if (/\b(add|create|save|delete|remove|archive|complete|schedule|remind)\b/.test(source)) addRequest("state_change");

  const requestedOutput = /\b(quiz|test me|practice questions?)\b/.test(source) ? "quiz"
    : /\b(graph|plot|curve)\b/.test(source) ? "graph"
      : /\b(table|matrix|compare)\b/.test(source) ? "structured"
        : /\b(teach|explain|break down)\b/.test(source) ? "teaching"
          : "adaptive";
  const constraints = [];
  const sentenceCount = source.match(/\b(?:exactly\s+)?(\d+)\s+sentences?\b/);
  const wordCount = source.match(/\b(?:under|at most|exactly)\s+(\d+)\s+words?\b/);
  if (sentenceCount) constraints.push({ type:"sentence_count", value:Number(sentenceCount[1]) });
  if (wordCount) constraints.push({ type:"word_count", value:Number(wordCount[1]) });
  if (/\b(no web|offline|local only|do not search)\b/.test(source)) constraints.push({ type:"web", value:"forbidden" });
  if (/\b(use (?:the )?web|search online|latest|current|today)\b/.test(source)) constraints.push({ type:"web", value:"required" });

  const unresolvedReferences = [];
  const hasDeicticReference = /\b(this|that|it|them|those|these)\b/.test(source);
  if (hasDeicticReference && !activeWidget && !activeFile && !state?.lastRouteContext) unresolvedReferences.push("context_reference");
  if (/\b(this|the|uploaded|my)\s+(pdf|file|document)\b/.test(source) && !activeFile) unresolvedReferences.push("file");
  return {
    version: 1,
    authority: "deterministic_pre_route",
    rawInput: raw.slice(0, 2000),
    normalizedInput: normalized.slice(0, 2000),
    requests,
    requestedOutput,
    constraints,
    references: {
      activeFileId: activeFile?.fileId || activeFile?.id || null,
      activeFileName: activeFile?.fileName || null,
      activeWidgetId: activeWidget?.id || null,
      activeWidgetType: activeWidget?.type || null,
      hasRecentRoute: Boolean(state?.lastRouteContext)
    },
    unresolvedReferences,
    needsLiveData: requests.includes("live_lookup") && !constraints.some(item => item.type === "web" && item.value === "forbidden")
  };
}

export function buildTIC(routeResult = {}, intent = null, state = {}) {
  const rawInput = String(routeResult.originalInput || routeResult.userInput || routeResult.normalizedInput || intent?.params?.query || "");
  const requiredAction = actionKindFromRoute(routeResult);
  const requiredTool = routeResult.toolMode || "none";
  const routeTarget = routeResult.routeTarget || routeTargetFor(routeResult, intent);
  const requiredCapability = inferCapability(requiredTool, routeResult.type || intent?.category || "");
  const riskLevel = computeRiskLevel(routeResult.type || intent?.category || "", requiredAction);
  const entities = extractTICEntities(routeResult, intent, state);
  const missing = [];
  if (routeTarget === "FILE_ACTION" && requiredAction !== "file_upload" && !entities.fileName && !entities.fileId) missing.push("file");
  if (routeTarget === "TASK_ACTION" && requiredAction === "task_add" && !entities.taskTitle) missing.push("taskTitle");
  if (["task_done", "task_delete", "task_reopen", "task_rename", "task_priority"].includes(requiredAction) && !entities.taskTarget) missing.push("taskTarget");
  if (["memory_delete", "memory_archive", "memory_edit"].includes(requiredAction) && !entities.memoryTarget) missing.push("memoryTarget");
  if (requiredAction === "memory_create" && !entities.memoryText) missing.push("memoryText");
  if (["calendar_add", "calendar_recurrence"].includes(requiredAction)) {
    if (entities.dateTimeValid === false) missing.push("validDateTime");
  }
  if (requiredAction === "calendar_add") {
    if (!entities.eventTitle) missing.push("eventTitle");
  }
  if ((routeTarget === "WEB_REQUEST" || routeTarget === "WEATHER_REQUEST") && !entities.query) missing.push("query");
  const lifecycleEffect = widgetLifecycleEffect(requiredAction, routeResult.actionParams || {});
  if (lifecycleEffect?.widgetType && !widgetContextHasTarget(state.widgetContext, lifecycleEffect.widgetType, lifecycleEffect.widgetId)) missing.push("widget");
  const risks = [];
  if (routeResult.type === "live_data.required" || routeResult.action === "web_required" || routeTarget === "WEB_REQUEST" || routeTarget === "WEATHER_REQUEST") risks.push("web_required");
  if (/\b(delete|clear all|remove everything|reset)\b/i.test(rawInput)) risks.push("destructive_action");
  const blockingMissing = missing.filter(item => item !== "widget");
  const requiresConfirmation = ["medium", "high", "critical"].includes(riskLevel) || risks.includes("destructive_action") || blockingMissing.length > 0 || routeTarget === "CLARIFICATION";
  return {
    contractVersion: TIC_CONTRACT_VERSION,
    authority: TIC_AUTHORITY,
    rawInput,
    cleanedInput: String(routeResult.normalizedInput || rawInput || "").trim(),
    intent: String(routeResult.intent || intent?.category || routeResult.category || routeResult.type || "unknown"),
    subtype: String(routeResult.subtype || intent?.subtype || "route"),
    confidence: Math.max(0, Math.min(1, Number(routeResult.confidence || intent?.confidence || 0))),
    entities,
    understanding: routeResult.understanding || null,
    missing,
    risks,
    routeTarget,
    requiredAction,
    requiredTool,
    requiredCapability,
    riskLevel,
    toolProviderHint: null,
    requiresConfirmation,
    requiredWidget: widgetForAction(requiredAction, routeTarget),
    requiredEvidence: widgetForAction(requiredAction, routeTarget) ? { type:"widget", widgetType:widgetForAction(requiredAction, routeTarget) } : { type:"response" },
    widgetEffect: lifecycleEffect,
    agentMode: routeResult.agentMode || (routeTarget === "VERA_RESPONSE" ? "vera_only" : routeTarget === "SAGE_RESPONSE" ? "sage_only" : "automatic"),
    needsConfirmation: requiresConfirmation,
    needsWeb: risks.includes("web_required") || requiredTool.startsWith("web") || requiredTool === "weather",
    executionReady: missing.length === 0,
    explanation: routeResult.reason || routeResult.confidenceReason || "router decision",
    idempotencyKey: routeResult.executionId || routeResult.actionParams?.idempotencyKey || null
  };
}

export function validateTICContract(route = {}, options = {}) {
  const metadata = route?.routeMetadata && typeof route.routeMetadata === "object" ? route.routeMetadata : route;
  const tic = route?.tic && typeof route.tic === "object" ? route.tic : metadata?.tic;
  const errors = [];
  if (!tic || typeof tic !== "object") return { ok:false, errors:["TIC_REQUIRED"], missing:[] };
  if (tic.contractVersion !== TIC_CONTRACT_VERSION || tic.authority !== TIC_AUTHORITY) errors.push("TIC_CONTRACT_VERSION_MISMATCH");
  const routeTarget = String(route?.routeTarget || metadata?.routeTarget || "");
  const toolMode = String(route?.toolMode || metadata?.toolMode || "none");
  const action = route?.action ?? metadata?.action;
  const actionKind = typeof action === "string" ? action : action?.kind || (metadata?.handledLocally ? "local" : "ai_request");
  const executionId = String(route?.executionId || metadata?.executionId || route?.action?.idempotencyKey || "");
  if (!routeTarget || String(tic.routeTarget || "") !== routeTarget) errors.push("TIC_ROUTE_TARGET_MISMATCH");
  if (String(tic.requiredTool || "none") !== toolMode) errors.push("TIC_TOOL_MISMATCH");
  if (String(tic.requiredAction || "") !== String(actionKind || "")) errors.push("TIC_ACTION_MISMATCH");
  if (!executionId || String(tic.idempotencyKey || "") !== executionId) errors.push("TIC_EXECUTION_MISMATCH");
  const missing = Array.isArray(tic.missing) ? tic.missing.filter(Boolean) : [];
  if (tic.executionReady === false || missing.length) errors.push("TIC_INPUT_INCOMPLETE");
  if (metadata?.handledLocally === true && options.allowLocal === false) errors.push("LOCAL_ROUTE_REJECTED");
  return { ok:errors.length === 0, errors:[...new Set(errors)], missing, requiresConfirmation:Boolean(tic.requiresConfirmation) };
}

export function computeRiskLevel(routeType = "", actionKind = "") {
  const type = String(routeType || "");
  const kind = String(actionKind || "");
  if (kind === "web_required") return "low";
  if (["web.search", "web.factual", "web.news", "web.stocks", "web.sports", "web.weather"].includes(type)) return "low";
  if (type === "browser.read" || kind === "browser_read") return "medium";
  if (["memory_delete", "task_delete", "tasks_clear_completed", "tasks_clear_all", "clear_all", "calendar_cancel"].includes(kind)) return "high";
  if (["calendar_add", "calendar_recurrence", "calendar_move", "memory_archive"].includes(kind)) return "medium";
  if (["purchase", "email_send", "download"].includes(kind)) return "critical";
  return "low";
}

export function inferCapability(toolMode = "none", routeType = "") {
  const mode = String(toolMode || "none");
  const type = String(routeType || "");
  if (mode === "weather") return "weather_read";
  if (mode.startsWith("web_")) return "web_search";
  if (mode === "research") return "research_read";
  if (mode === "browser_read") return "dom_read";
  return "none";
}

function actionKindFromRoute(route = {}) {
  const action = route.action;
  if (typeof action === "string") return action;
  if (action && typeof action === "object") return action.kind || "local";
  return route.handledLocally ? "local" : "ai_request";
}

function extractTICEntities(route = {}, intent = null, state = {}) {
  const text = String(route.originalInput || route.normalizedInput || "");
  const activeFile = state?.sci?.activeFile || state?.sci?.activeFiles?.[0] || state?.activeFile || state?.activeFiles?.[0] || {};
  const actionKind = actionKindFromRoute(route);
  const actionText = String(route.actionParams?.text || route.action?.text || "").trim();
  const calendarParse = ["calendar_add", "calendar_recurrence"].includes(actionKind) ? parseDateTimeFromText(actionText || text, { defaultToNext:actionKind === "calendar_recurrence" }) : null;
  const calendarTitle = calendarParse ? cleanTitle(actionText || text, calendarParse.matchedPhrases || []) : "";
  return {
    fileId: intent?.params?.fileId || activeFile.fileId || activeFile.id || undefined,
    fileName: intent?.params?.fileName || intent?.params?.topic || activeFile.fileName || undefined,
    taskTitle: actionKind === "task_add" ? (actionText || text.replace(/^(add|create|new)\s+(task|todo)\s*/i, "").trim()) || undefined : undefined,
    taskTarget: ["task_done", "task_delete", "task_reopen", "task_rename", "task_priority"].includes(actionKind) ? actionText || undefined : undefined,
    memoryText: actionKind === "memory_create" ? actionText || undefined : undefined,
    memoryTarget: ["memory_delete", "memory_archive", "memory_edit"].includes(actionKind) ? actionText || undefined : undefined,
    eventTitle: calendarTitle || undefined,
    dateTimeValid: calendarParse ? calendarParse.valid : undefined,
    dateTimeErrors: calendarParse?.errors || [],
    date: text.match(/\b(today|tomorrow|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)?.[0],
    query: route.actionParams?.query || route.action?.query || intent?.params?.query || (route.routeTarget === "WEB_REQUEST" || route.routeTarget === "WEATHER_REQUEST" ? text : undefined),
    expression: route.actionParams?.expression || route.action?.expression || intent?.params?.expression || undefined,
    location: route.actionParams?.location || route.action?.location || intent?.params?.location || undefined,
    widgetType: route.actionParams?.widgetType || undefined,
    widgetId: route.actionParams?.widgetId || undefined
  };
}

function widgetLifecycleEffect(actionKind = "", actionParams = {}) {
  const effects = {
    widgets_clear: "closed",
    widgets_minimize: "minimized",
    widgets_restore: "visible",
    widgets_move: actionParams.side === "left" ? "left" : "right",
    widget_close_type: "closed",
    widget_minimize_type: "minimized",
    widget_restore_type: "visible",
    widget_pin_type: "pinned",
    widget_unpin_type: "unpinned",
    widget_move_type: actionParams.side === "left" ? "left" : "right",
    widgets_resize: actionParams.size || "standard",
    widget_resize_type: actionParams.size || "standard",
    widget_reorder_type: actionParams.direction || "up",
    widget_focus_type: "active",
    multi_action: "completed"
  };
  if (!effects[actionKind]) return null;
  return {
    operation: actionKind,
    widgetType: actionParams.widgetType || (actionKind.startsWith("widgets_") ? "__all__" : null),
    widgetId: actionParams.widgetId || null,
    expectedState: effects[actionKind]
  };
}

function normalizeWidgetCommandSize(value = "standard") {
  if (/^(compact|small|smaller)$/.test(String(value))) return "compact";
  if (/^(expanded|large|larger|big|bigger)$/.test(String(value))) return "expanded";
  return "standard";
}

function widgetContextHasTarget(widgetContext = {}, widgetType = "", widgetId = "") {
  const widgets = Array.isArray(widgetContext?.widgetIndex) ? widgetContext.widgetIndex : Array.isArray(widgetContext?.widgets) ? widgetContext.widgets : [];
  if (widgetType === "__all__") return widgets.length > 0;
  if (widgetId) return widgets.some(widget => widget.id === widgetId);
  if (widgetType === "__active__") return Boolean(widgetContext?.activeWidget?.id);
  const types = WIDGET_CONTROL_TYPE_GROUPS[widgetType] || [widgetType];
  return widgets.some(widget => types.includes(widget.type));
}

function widgetForAction(actionKind = "", routeTarget = "") {
  const map = {
    task_add: "task_added",
    tasks_open: "tasks",
    calendar_open: "calendar",
    globe_open: "location_globe",
    file_teach: "file_teach",
    file_quiz: "file_quiz",
    file_quiz_next: "file_quiz",
    file_query: "file_answer",
    file_diagnostic_quiz: "file_quiz",
    file_plan: "study_route",
    file_perfection_selector: "file_mastery",
    graph_open: "graph_widget",
    timer_start: "timer",
    pomodoro_start: "pomodoro",
    memory_create: "memory_saved",
    memory_inbox: "memory_inbox",
    web_required: "web_required"
  };
  if (map[actionKind]) return map[actionKind];
  if (routeTarget === "WIDGET_RENDER") return "study_result";
  return "none";
}

function routeCategory(type = "") {
  if (type === "standby.open") return "local.standby";
  if (type === "clarification.required") return "ambiguous";
  if (type === "live_data.required") return "live_data.required";
  if (type.startsWith("web.")) return type;
  if (type.startsWith("file.")) return "file.workspace";
  if (type === "research.deep") return "research.deep";
  if (type.startsWith("weather.")) return "web.weather";
  if (type === "study.request") return "study.explain";
  if (type.startsWith("study.")) return type;
  if (type.startsWith("sci.")) return type;
  if (type === "inputs.history") return "local.input_history";
  if (type === "graph.open") return "local.graph";
  if (type === "globe.open") return "local.globe";
  if (type === "graphs.analytics") return "local.template_graphs";
  if (type === "claim.verify") return "local.claim_verify";
  if (type === "comparison.open") return "local.comparison";
  if (type === "planning.request") return "query.deep";
  if (type.startsWith("timer.")) return "local.timer";
  if (type.startsWith("pomodoro.")) return "local.focus.start";
  if (type.startsWith("calendar.")) return "local.calendar.open";
  if (type === "task.add") return "local.task.add";
  if (type === "task.done") return "local.task.complete";
  if (type === "task.delete") return "local.task.delete";
  if (type.startsWith("task.") || type.startsWith("tasks.")) return "local.task.list";
  if (type.startsWith("memory.")) return "system.memory";
  if (type === "focus.pause") return "local.focus.pause";
  if (type === "focus.resume") return "local.focus.resume";
  if (type.startsWith("focus.")) return "local.focus.start";
  if (type.startsWith("widget.") || type.startsWith("widgets.")) return "widget.command";
  if (type === "stats.open") return "system.status";
  if (type.startsWith("settings.")) return "system.settings";
  if (type === "agent.vera") return "query.deep";
  if (type.startsWith("agent.")) return "query.simple";
  if (type === "slash.unknown") return "unknown";
  return "local.command";
}

function routeTargetFor(route = {}, intent = null) {
  const type = route.type || "";
  const category = intent?.category || routeCategory(type);
  const kind = route.action?.kind || "";
  if (type === "clarification.required" || category === "ambiguous") return "CLARIFICATION";
  if (kind === "web_required" || type === "live_data.required") return "WEB_REQUEST";
  if (type.startsWith("browser.") || category.startsWith("browser.")) return "BROWSER_ACTION";
  if (type === "code.review" || category === "code.review") return "CODE_ACTION";
  if (type === "web.weather" || category === "web.weather") return "WEATHER_REQUEST";
  if (type.startsWith("sci.") || category.startsWith("sci.")) return "WIDGET_RENDER";
  if (type.startsWith("study.") || category.startsWith("study.")) return type === "study.lockin" ? "FOCUS_SESSION" : "WIDGET_RENDER";
  if (type.startsWith("web.") || category.startsWith("web.")) return "WIDGET_RENDER";
  if (kind.startsWith("timer") || type.startsWith("timer.") || type.startsWith("pomodoro.") || type.startsWith("focus.")) return "FOCUS_SESSION";
  if (kind.startsWith("task") || type.startsWith("task") || type.startsWith("tasks.")) return "TASK_ACTION";
  if (kind === "file_upload" || type.startsWith("file.")) return "FILE_ACTION";
  if (kind === "memory_create") return "MEMORY_ACTION";
  if (kind.startsWith("memory")) return "MEMORY_CANDIDATE";
  if (type.startsWith("widget.") || type.startsWith("widgets.")) return "LOCAL_ACTION";
  if (["diagnostics_open", "input_history_open"].includes(kind) || type.startsWith("diagnostics.") || type === "inputs.history") return "CARD_RENDER";
  if (kind === "graph_open" || type === "graph.open") return "WIDGET_RENDER";
  if (kind === "globe_open" || type === "globe.open" || category === "local.globe") return "WIDGET_RENDER";
  if (["template_graphs_open", "claim_verify_open", "comparison_open"].includes(kind) || ["graphs.analytics", "claim.verify", "comparison.open"].includes(type)) return "WIDGET_RENDER";
  if (["derivative_concept", "file_diagnostic_quiz", "file_quiz", "file_perfection_selector", "priority_focus", "strict_day_plan"].includes(kind)) return "WIDGET_RENDER";
  if (!route.handledLocally && route.agentOverride && route.agentMode === "sage_only") return "SAGE_RESPONSE";
  if (!route.handledLocally && route.agentOverride && ["vera_only", "peer_review"].includes(route.agentMode)) return "VERA_RESPONSE";
  if (!route.handledLocally && (route.agentMode === "vera_only" || route.agentMode === "peer_review" || type.includes("research"))) return "VERA_RESPONSE";
  if (!route.handledLocally) return "SAGE_RESPONSE";
  return "LOCAL_ACTION";
}

function extractMentionContext(text = "") {
  const value = String(text || "");
  const file = value.match(/@file(?:\:|\s+)?([a-z0-9_. -]{1,80})/i)?.[1]?.trim() || null;
  const task = value.match(/@task(?:\:|\s+)?([a-z0-9_. -]{1,80})/i)?.[1]?.trim() || null;
  const goal = value.match(/@goal(?:\:|\s+)?([a-z0-9_. -]{1,80})/i)?.[1]?.trim() || null;
  return { file, task, goal };
}

function cleanLocationEntity(value = "") {
  return String(value || "")
    .replace(/\b(?:located|found)\??$/i, "")
    .replace(/^(?:the\s+)(?=(?:city|country|state|region|continent)\s+of\b)/i, "")
    .replace(/^(?:city|country|state|region|continent)\s+of\s+/i, "")
    .replace(/[?.!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function extractGlobeCommand(input = "") {
  const value = String(input || "").trim();
  if (/^(?:open|show|launch|display|pull up|bring up|use)?\s*(?:the\s+|an?\s+)?(?:interactive\s+)?(?:world\s+)?(?:globe|map)(?:\s+widget)?[?.!]*$/i.test(value)) return "";
  const match = value.match(/^(?:show|locate|display|find|open|point to)\s+(.+?)\s+(?:on|in)\s+(?:the\s+)?(?:globe|world map|map)[?.!]*$/i);
  return match ? cleanLocationEntity(match[1]) : null;
}

export function extractLocationEntity(input = "") {
  const value = String(input || "").trim().replace(/[?.!]+$/g, "");
  const patterns = [
    /^(?:where\s+(?:exactly\s+)?is|where's|locate|show\s+me\s+where)\s+(.+)$/i,
    /^(?:give\s+me|tell\s+me|show\s+me)\s+(?:some\s+)?facts?\s+about\s+(.+)$/i,
    /^(?:what\s+is|what's)\s+(.+?)\s+(?:best\s+)?(?:known|famous)\s+for$/i,
    /^(?:what|which)\s+(?:country|continent|state|province|region|city)\s+is\s+(.+?)\s+in$/i,
    /^(?:what\s+is|what's)\s+the\s+(?:population|capital|location)\s+of\s+(.+)$/i,
    /^(?:tell\s+me\s+about)\s+(?:the\s+)?(?:city|country|state|region|continent)\s+(?:of\s+)?(.+)$/i
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) return cleanLocationEntity(match[1]);
  }
  return "";
}

function stripWakeAddressPrefix(input) {
  const value = String(input || "").trim();
  if (/^(aata|hey\s+aata|yo\s+aata|ok\s+aata|okay\s+aata)$/i.test(value)) return "";
  return value.replace(/^(?:(?:hey|yo|ok|okay)\s+)?aata(?:\s*[,:\-]\s*|\s+)/i, "").trim();
}

function extractAgentOverride(input = "") {
  const match = String(input || "").trim().match(/^@(sage|vera|both|peer)\b[\s,:-]*(.*)$/i);
  if (!match) return null;
  const mode = match[1].toLowerCase() === "sage" ? "sage_only" : match[1].toLowerCase() === "vera" ? "vera_only" : "peer_review";
  return { mode, input: match[2].trim() };
}

export function scoreTaskComplexity(input = "", intent = null, state = {}) {
  const text = String(input || "").trim();
  const normalized = text.toLowerCase().replace(/\s+/g, " ");
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const reasons = [];
  let score = 0.08;
  const add = (amount, reason) => { score += amount; reasons.push(reason); };
  if (/\b(analy[sz]e|compare|design|architect|implications?|tradeoffs?|evaluate|develop|argue|nuanced|derive|prove|debug|audit|review)\b/.test(normalized)) add(0.3, "deep reasoning");
  if (/\b(security|vulnerabilit|database schema|system design|historical context|philosoph|theorem|optimization)\b/.test(normalized)) add(0.18, "specialized reasoning");
  if (/\b(given|across|while also|constraints?|proper error handling|step by step|multiple|pros and cons)\b/.test(normalized)) add(0.16, "multiple constraints");
  if (intent?.category?.startsWith("study.") || intent?.category === "query.deep" && /\b(study|teach|quiz|lesson|master)\b/.test(normalized)) add(0.24, "study depth");
  if (/\b(write|build|implement|refactor|create)\b.*\b(code|function|program|app|schema|api|algorithm)\b/.test(normalized)) add(0.34, "code generation");
  if (wordCount >= 30) add(0.14, "long prompt");
  if (wordCount >= 90) add(0.18, "large context");
  if (state?.sci?.activeFile?.textWordCount > 1200 || state?.activeFile?.textWordCount > 1200) add(0.1, "large active file");
  if (wordCount <= 16 && /^(what is|what are|define|translate|how do i|how to|what'?s|who is|when is|where is)\b/.test(normalized) && !/\b(analy[sz]e|compare|implications?|tradeoffs?|security|design)\b/.test(normalized)) {
    score -= 0.22;
    reasons.push("short direct question");
  }
  score = clamp(score, 0, 1);
  return { score: Math.round(score * 100) / 100, recommendedMode: score >= 0.38 ? "vera_only" : "sage_only", reasons, wordCount };
}

function selectAgentMode(input = "", intent = null, state = {}) {
  const configured = String(state.agentMode || "automatic");
  if (["sage_only", "vera_only", "peer_review"].includes(configured)) return configured;
  return scoreTaskComplexity(input, intent, state).recommendedMode;
}

function mergeFollowUpQuery(previousQuery, followUp) {
  const previous = String(previousQuery || "").replace(/[?.!]+$/g, "").trim();
  const extra = String(followUp || "").replace(/[?.!]+$/g, "").trim();
  if (!extra || /^(yes|yeah|yep|that|do that|do it)$/i.test(extra)) return previous;

  const academic = buildAcademicIntent(previous);
  if (academic.domain || academic.subject || academic.taskType === "academic_resource") {
    applyAcademicFollowUp(academic, extra);
    const query = academicIntentToQuery(academic);
    if (query) return query;
  }

  if (/^to\s+/i.test(extra)) return `${previous} ${extra}`;
  return `${previous} for ${extra}`;
}

function buildAcademicIntent(text) {
  const value = String(text || "").toLowerCase();
  const intent = {
    domain: "",
    subject: "",
    taskType: ACADEMIC_RESOURCE_CONTEXT_PATTERN.test(value) || RESOURCE_REQUEST_PATTERN.test(value) ? "academic_resource" : "",
    constraints: [],
    purpose: ""
  };
  if (/\bfree\b/.test(value)) intent.constraints.push("free");
  if (/\bofficial\b|\bcollege board\b/.test(value)) intent.constraints.push("official");
  if (/\bsat\b/.test(value)) intent.domain = "SAT prep";
  else if (/\bact\b/.test(value)) intent.domain = "ACT prep";
  else if (/\bpsat\b/.test(value)) intent.domain = "PSAT prep";
  else if (/\bap\s*csa\b/.test(value)) intent.domain = "AP CSA";
  else if (/\bap\b/.test(value)) intent.domain = "AP/Classwork";
  if (/\bsat\s+math\b|\bmath\b/.test(value) && intent.domain?.startsWith("SAT")) intent.subject = "SAT math";
  if (/\b(reading|english)\b/.test(value) && intent.domain?.startsWith("SAT")) intent.subject = "SAT reading";
  if (/\bwriting\b/.test(value) && intent.domain?.startsWith("SAT")) intent.subject = "SAT writing";
  if (/\bpractice\b|\bquestions?\b/.test(value)) intent.purpose = "practice questions";
  if (/\blearn|study\b/.test(value)) intent.purpose = intent.domain?.startsWith("SAT") ? "learning SAT material" : "learning material";
  return intent;
}

function applyAcademicFollowUp(intent, followUp) {
  const value = String(followUp || "").toLowerCase();
  if (/\bfree\b/.test(value) && !intent.constraints.includes("free")) intent.constraints.push("free");
  if (/\bofficial\b/.test(value) && !intent.constraints.includes("official")) intent.constraints.push("official");
  if (/\bmath\b/.test(value) && intent.domain?.startsWith("SAT")) intent.subject = "SAT math";
  if (/\breading|english\b/.test(value) && intent.domain?.startsWith("SAT")) intent.subject = "SAT reading";
  if (/\bwriting\b/.test(value) && intent.domain?.startsWith("SAT")) intent.subject = "SAT writing";
  if (/\bpractice\b/.test(value)) intent.purpose = "practice questions";
  if (/\blearn|study\b/.test(value)) intent.purpose = intent.domain?.startsWith("SAT") ? "learning SAT material" : "learning material";
}

function academicIntentToQuery(intent) {
  const base = intent.subject || intent.domain;
  if (!base) return "";
  const parts = [...new Set(intent.constraints || [])];
  parts.push(base);
  parts.push("resources");
  if (intent.purpose) parts.push(`for ${intent.purpose}`);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function routeToIntent(route = {}) {
  const category = routeCategory(route.type || "");
  const confidence = Number(route.confidence || (String(route.type || "").endsWith(".active") ? 0.92 : route.handledLocally ? 0.97 : 0.7));
  return { category, subtype: route.type || "route", confidence, params: {}, requiresAI: !route.handledLocally, requiresWeb: category.startsWith("web.") || category === "live_data.required" };
}

function toolModeForWebIntent(category = "") {
  if (category === "web.weather") return "weather";
  if (category === "web.news") return "web_news";
  if (category === "web.stocks") return "web_stocks";
  if (category === "web.sports") return "web_sports";
  if (category === "web.research") return "research";
  return "web_search";
}

function cleanStudyTopic(text, prefixPattern) {
  return String(text || "").replace(prefixPattern, "").replace(/\s+/g, " ").trim() || "this topic";
}


// ---- AATA_Calendar.js ----

export const EVENT_TYPES = ["study", "test", "assignment", "deadline", "focus", "routine", "personal", "event", "class"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
// iCalendar day codes (as produced by schedule_ingest.py) -> the full weekday names ruleMatchesDate expects.
const ICAL_DAY_TO_WEEKDAY = { MO: "monday", TU: "tuesday", WE: "wednesday", TH: "thursday", FR: "friday", SA: "saturday", SU: "sunday" };

export function emptyCalendar() {
  return { version: 2, events: [], recurrenceRules: [], selectedDate: dateKey(new Date()), view: "month" };
}

export class AATACalendar {
  constructor(calendarData = emptyCalendar(), memoryApi = null) {
    this.data = this.normalize(calendarData);
    this.memoryApi = memoryApi;
  }

  normalize(data) {
    return {
      version: 2,
      events: Array.isArray(data?.events) ? data.events : [],
      recurrenceRules: Array.isArray(data?.recurrenceRules) ? data.recurrenceRules : [],
      selectedDate: data?.selectedDate || dateKey(new Date()),
      view: data?.view || "month"
    };
  }

  setData(data) { this.data = this.normalize(data); }
  getData() { return this.data; }

  cleanup(today = new Date()) {
    const todayKey = dateKey(today);
    for (const event of this.data.events) {
      if (event.status === "active" && event.date < todayKey && event.type !== "routine") {
        event.status = event.completed ? "completed" : "archived";
        event.archivedAt = nowIso();
      }
      if (event.status === "active" && event.date < todayKey && event.generatedFromRuleId) {
        event.status = "archived";
        event.archivedAt = nowIso();
      }
    }
    this.generateUpcomingRecurrences(today, 12);
    return this.data;
  }

  generateUpcomingRecurrences(startDate = new Date(), horizonWeeks = 12) {
    const horizon = addDays(startDate, horizonWeeks * 7);
    const existingKeys = new Set(this.data.events.filter(e => e.generatedFromRuleId).map(e => `${e.generatedFromRuleId}:${e.date}:${e.title}`));

    for (const rule of this.data.recurrenceRules.filter(r => r.status === "active")) {
      let cursor = parseDateKey(rule.startDate || dateKey(startDate));
      const start = new Date(startDate);
      if (cursor < start) cursor = start;
      const end = rule.endDate ? parseDateKey(rule.endDate) : horizon;
      const final = end < horizon ? end : horizon;

      while (cursor <= final) {
        if (this.ruleMatchesDate(rule, cursor)) {
          const dkey = dateKey(cursor);
          const key = `${rule.id}:${dkey}:${rule.title}`;
          if (!existingKeys.has(key)) {
            this.data.events.push({
              id: uid("event"), title: rule.title, type: rule.type || "routine", date: dkey, time: rule.time || null,
              durationMinutes: rule.durationMinutes || null, status: "active", completed: false, source: "recurrence",
              location: rule.location || null, teacher: rule.teacher || null,
              memoryNodeId: rule.memoryNodeId || null, taskId: null, focusSessionId: null, generatedFromRuleId: rule.id,
              createdAt: nowIso(), updatedAt: nowIso(), archivedAt: null
            });
            existingKeys.add(key);
          }
        }
        cursor = addDays(cursor, 1);
      }
      rule.generatedThrough = dateKey(final);
      rule.updatedAt = nowIso();
    }
  }

  ruleMatchesDate(rule, date) {
    const dayName = WEEKDAYS[date.getDay()];
    const start = parseDateKey(rule.startDate || dateKey(new Date()));
    const diffDays = Math.floor((dateKey(date) === dateKey(start) ? 0 : (parseDateKey(dateKey(date)) - parseDateKey(dateKey(start))) / 86400000));
    if (rule.frequency === "daily") return true;
    if (rule.frequency === "weekly") return (rule.daysOfWeek || []).includes(dayName);
    if (rule.frequency === "weekday") return date.getDay() >= 1 && date.getDay() <= 5;
    if (rule.frequency === "weekend") return date.getDay() === 0 || date.getDay() === 6;
    if (rule.frequency === "biweekly") {
      const weekIndex = Math.floor(Math.max(0, diffDays) / 7);
      return weekIndex % 2 === 0 && (rule.daysOfWeek || []).includes(dayName);
    }
    if (rule.frequency === "monthly") return date.getDate() === start.getDate();
    return false;
  }

  // `day` is a day the student picked. "none" means the title only, for work without a day.
  parseEventText(text, eventTypeOverride = null, day = null) {
    const length = takeLength(text);
    text = length.text;
    const read = parseDateTimeFromText(text), parsed = day ? { ...read, date: day === "none" ? null : day, errors: [] } : read;
    const title = cleanTitle(text, parsed.matchedPhrases || []);
    const type = eventTypeOverride || inferEventType(plainWords(text));
    const errors = [...(parsed.errors || [])];
    if (!parsed.date && !errors.length && day !== "none") errors.push("Which day is it?");
    if (!title) errors.push("Event title is required.");
    return { title, type, date: parsed.date, time: parsed.time, durationMinutes: parsed.durationMinutes || length.minutes, confidence: parsed.confidence, valid: errors.length === 0, errors };
  }

  addEventFromText(text, eventTypeOverride = null, links = {}, day = null) {
    const parsed = this.parseEventText(text, eventTypeOverride, day);
    if (!parsed.valid) {
      const error = new Error(parsed.errors.join(" ") || "Invalid calendar input.");
      error.code = "INVALID_CALENDAR_INPUT";
      error.details = parsed.errors;
      throw error;
    }
    const event = {
      id: uid("event"), title: parsed.title, type: parsed.type, date: parsed.date, time: parsed.time,
      durationMinutes: parsed.durationMinutes, status: "active", completed: false, source: "manual",
      memoryNodeId: links.memoryNodeId || null, taskId: links.taskId || null, focusSessionId: links.focusSessionId || null,
      createdAt: nowIso(), updatedAt: nowIso(), archivedAt: null
    };
    this.data.events.push(event);
    this.data.selectedDate = event.date;
    return event;
  }

  parseRecurrenceText(source) {
    const text = plainWords(source);
    const lower = text.toLowerCase();
    let title = text.replace(/^(i am|i'm|im|i will be|i will|i)\s+/i, "").trim();
    // Strip only a genuine recurrence tail ("every monday", "every 2 weeks"), not everything
    // after the first "every" — a greedy `.*$` would delete real title content like
    // "review every formula before the test".
    title = title.replace(/\bevery\s+(?:day|weekday|weekends?|morning|afternoon|evening|night|week|month|year|other\s+\w+|(?:first|second|third|fourth|fifth|last)\s+\w+|\d+\s+\w+|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b.*$/i, "").trim() || text;
    title = title.replace(/^(going|go)\s+/i, "Going ").trim();
    title = title.charAt(0).toUpperCase() + title.slice(1);

    let frequency = "weekly";
    let daysOfWeek = [];
    if (lower.includes("every other weekend") || lower.includes("alternate weekend")) { frequency = "biweekly"; daysOfWeek = ["saturday", "sunday"]; }
    else if (lower.includes("every weekend")) { frequency = "weekend"; daysOfWeek = ["saturday", "sunday"]; }
    else if (lower.includes("every weekday")) { frequency = "weekday"; daysOfWeek = ["monday", "tuesday", "wednesday", "thursday", "friday"]; }
    else if (lower.includes("every day") || lower.includes("daily")) { frequency = "daily"; daysOfWeek = [...WEEKDAYS]; }
    else if (lower.includes("every month") || lower.includes("monthly")) { frequency = "monthly"; }
    else {
      daysOfWeek = WEEKDAYS.filter(day => lower.includes(day));
      frequency = daysOfWeek.length ? "weekly" : "weekly";
      if (!daysOfWeek.length) daysOfWeek = [WEEKDAYS[new Date().getDay()]];
    }

    const dt = parseDateTimeFromText(text, { defaultToNext: true });
    const startDate = dt.date || nextDateForDays(daysOfWeek);
    return { title, type: "routine", frequency, daysOfWeek, startDate, endDate: null, time: dt.time || null, durationMinutes: dt.durationMinutes || null, valid:dt.valid, errors:dt.errors || [] };
  }

  addRecurrenceFromText(text, links = {}) {
    const parsed = this.parseRecurrenceText(text);
    if (!parsed.valid) {
      const error = new Error(parsed.errors.join(" ") || "Invalid recurring calendar input.");
      error.code = "INVALID_CALENDAR_INPUT";
      error.details = parsed.errors;
      throw error;
    }
    delete parsed.valid;
    delete parsed.errors;
    const rule = {
      id: uid("rule"), ...parsed, status: "active", memoryNodeId: links.memoryNodeId || null,
      generatedThrough: null, createdAt: nowIso(), updatedAt: nowIso()
    };
    this.data.recurrenceRules.push(rule);
    this.generateUpcomingRecurrences(new Date(), 12);
    return rule;
  }

  addFocusEvent(title, durationMinutes, links = {}) {
    const event = {
      id: uid("event"), title: `${title} Focus Session`, type: "focus", date: dateKey(new Date()),
      time: timeKey(new Date()), durationMinutes, status: "active", completed: false, source: "focus",
      memoryNodeId: links.memoryNodeId || null, taskId: null, focusSessionId: links.focusSessionId || null,
      createdAt: nowIso(), updatedAt: nowIso(), archivedAt: null
    };
    this.data.events.push(event);
    return event;
  }

  addClassRecurrence(candidate, links = {}) {
    const title = String(candidate?.title || "").trim();
    const daysOfWeek = [...new Set((candidate?.days || []).map(d => ICAL_DAY_TO_WEEKDAY[d]).filter(Boolean))];
    const startTime = String(candidate?.startTime || "");
    if (!title || !daysOfWeek.length || !/^\d{1,2}:\d{2}$/.test(startTime)) {
      const error = new Error("A class needs a title, at least one weekday, and a start time to go on the calendar.");
      error.code = "INVALID_CALENDAR_INPUT";
      throw error;
    }
    const [sh, sm] = startTime.split(":").map(Number);
    const endTime = String(candidate?.endTime || "");
    const endMatch = /^(\d{1,2}):(\d{2})$/.exec(endTime);
    const durationMinutes = endMatch ? Math.max(1, (Number(endMatch[1]) * 60 + Number(endMatch[2])) - (sh * 60 + sm)) : null;
    const rule = {
      id: uid("rule"), title, type: "class", frequency: "weekly", daysOfWeek,
      startDate: /^\d{4}-\d{2}-\d{2}$/.test(candidate?.termStart) ? candidate.termStart : dateKey(new Date()),
      endDate: /^\d{4}-\d{2}-\d{2}$/.test(candidate?.termEnd) ? candidate.termEnd : null,
      time: startTime, durationMinutes, location: String(candidate?.room || ""), teacher: String(candidate?.teacher || ""),
      status: "active", memoryNodeId: links.memoryNodeId || null,
      generatedThrough: null, createdAt: nowIso(), updatedAt: nowIso()
    };
    this.data.recurrenceRules.push(rule);
    this.generateUpcomingRecurrences(new Date(), 12);
    return rule;
  }

  markEventComplete(id) {
    const event = this.data.events.find(e => e.id === id);
    if (!event) return null;
    event.completed = true;
    event.status = "completed";
    event.completedAt = nowIso();
    event.updatedAt = nowIso();
    return event;
  }

  deleteEvent(id) {
    const before = this.data.events.length;
    this.data.events = this.data.events.filter(e => e.id !== id);
    return before !== this.data.events.length;
  }

  getEventsForDate(key, includeArchived = false) {
    return this.data.events.filter(e => e.date === key && (includeArchived || e.status === "active"));
  }

  getUpcoming(limit = 12, fromDate = new Date()) {
    const key = dateKey(fromDate);
    return this.data.events
      .filter(e => e.status === "active" && e.date >= key)
      .sort((a, b) => `${a.date} ${a.time || ""}`.localeCompare(`${b.date} ${b.time || ""}`))
      .slice(0, limit);
  }
}

// The day in the student's words, or none. A day nobody named is never filled in: `target` stays
// null, and `vague` holds words like "next week" that still leave the day open.
function readDay(lower, now, opts = {}) {
  const today = parseDateKey(dateKey(now)), found = [];
  const all = (pattern, read) => { for (const match of lower.matchAll(new RegExp(pattern, "g"))) { const day = read(match); if (day) found.push({ at:match.index, phrase:match[0].trim(), rank:found.length, ...day }); } };
  const amount = word => ({ a:1, an:1, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10 })[word] || Number(word);
  const later = (from, count, unit) => addDays(from, amount(count) * (unit === "week" ? 7 : 1));
  const weekday = (name, next = false) => { const delta = WEEKDAYS.indexOf(name) - today.getDay(); return addDays(today, delta < 0 || next || delta === 0 && opts.defaultToNext ? delta + 7 : delta); };
  // Weeks run from Monday here, so "Sunday next week" is not this Sunday.
  const nextWeek = name => addDays(today, 7 - (today.getDay() + 6) % 7 + (WEEKDAYS.indexOf(name) + 6) % 7);
  const dated = (year, month, day, phrase) => {
    let use = Number(year) || today.getFullYear();
    if (use < 100) use += 2000;
    // Feb 29 is a real date in the next leap year, not a mistake.
    if (!isValidCalendarDate(use, month, day)) return { error:`Invalid calendar date: ${phrase}.` };
    const target = new Date(use, month - 1, day);
    if (!year && target < today && !opts.allowPast) return isValidCalendarDate(use + 1, month, day) ? { target:new Date(use + 1, month - 1, day) } : { error:`Invalid calendar date: ${phrase}.` };
    return { target };
  };
  const month = name => MONTHS.indexOf(normalizeMonth(name)) + 1, named = `(?:(${WEEKDAY}),?\\s+(?:the\\s+)?)?`, th = "(?:st|nd|rd|th)";
  const check = (name, day) => day.target && name && WEEKDAYS[day.target.getDay()] !== name ? { error:`${formatDayWords(day.target)} is not a ${name.charAt(0).toUpperCase()}${name.slice(1)}. Which day is it?` } : day;

  // "The second Monday of January", "3 days before Friday".
  all(String.raw`\b(?:the )?(first|second|third|fourth|last|1st|2nd|3rd|4th) (${WEEKDAY}) (?:of|in) (?:(${MONTH_WORD})\b|(?:the |this )?month\b|(next month)\b)`, match => {
    const count = { first:0, "1st":0, second:1, "2nd":1, third:2, "3rd":2, fourth:3, "4th":3 }[match[1]], at = match[3] ? month(match[3]) - 1 : today.getMonth() + (match[4] ? 1 : 0);
    const nth = year => {
      const first = new Date(year, at, 1), day = 1 + (WEEKDAYS.indexOf(match[2]) - first.getDay() + 7) % 7;
      let target = new Date(year, at, day + 7 * (count ?? 4));
      if (count === undefined && target.getMonth() !== first.getMonth()) target = addDays(target, -7);
      return target;
    };
    const target = nth(today.getFullYear());
    return { target:match[3] && target < today ? nth(today.getFullYear() + 1) : target };
  });
  all(String.raw`\b(?:(${COUNT}|the) )?(day|week)s? (before|after) (tomorrow|${WEEKDAY})\b`, match => {
    const count = amount(!match[1] || match[1] === "the" ? "a" : match[1]) * (match[2] === "week" ? 7 : 1), from = match[4] === "tomorrow" ? addDays(today, 1) : weekday(match[4]);
    return { target:addDays(from, match[3] === "before" ? -count : count) };
  });
  all(String.raw`\b(?:the )?day after tomorrow\b`, () => ({ target:addDays(today, 2) }));
  all(String.raw`\b(?:end of (?:the |this )?day|this (?:morning|afternoon|evening)|today|tonight)(?:'s)?\b`, match => ({ target:today }));
  all(String.raw`\btomorrow(?:'s)?\b`, match => /day after $/.test(lower.slice(0, match.index)) || /from $/.test(lower.slice(0, match.index)) ? null : { target:addDays(today, 1) });
  all(String.raw`\byesterday(?:'s)?\b`, () => ({ target:addDays(today, -1) }));
  all(String.raw`\b(\d{4})-(\d{1,2})-(\d{1,2})\b`, match => dated(match[1], Number(match[2]), Number(match[3]), match[0]));
  all(String.raw`\b${named}(${MONTH_WORD})\.? (?:the )?(\d{1,2})${th}?\b(?!\s*(?:am|pm)\b)(?!:\d)(?:,? (\d{4})\b)?`, match => check(match[1], dated(match[4], month(match[2]), Number(match[3]), match[0])));
  all(String.raw`\b${named}(\d{1,2})${th}? (?:of )?(${MONTH_WORD})\b(?! \d)(?:,? (\d{4})\b)?`, match => check(match[1], dated(match[4], month(match[3]), Number(match[2]), match[0])));
  all(String.raw`\b${named}(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b(?!\s+of\b)`, match => match[0] === "24/7" ? null : check(match[1], dated(match[4], Number(match[2]), Number(match[3]), match[0])));
  all(String.raw`\b${COUNT} weeks? from (?:today|now|tomorrow|${WEEKDAY})\b|\b${COUNT} days? from (?:today|now|tomorrow|${WEEKDAY})\b`, match => {
    const [, count, unit, from] = match[0].match(/^(\S+) (day|week)s? from (\S+)$/);
    return { target:later(/^(?:today|now)$/.test(from) ? today : from === "tomorrow" ? addDays(today, 1) : weekday(from), count, unit) };
  });
  all(String.raw`\bin (${COUNT}) (day|week)s?\b(?! of\b)`, match => ({ target:later(today, match[1], match[2]) }));
  all(String.raw`\bnext week,? (?:on )?(${WEEKDAY})\b`, match => ({ target:nextWeek(match[1]) }));
  all(String.raw`\b(?:this )?(${WEEKDAY}),? (?:of )?next week\b`, match => ({ target:nextWeek(match[1]) }));
  // "Friday the 28th" is the 28th. If the 28th is another day, AATA asks instead of picking one.
  all(String.raw`\b(?:(${WEEKDAY}) the|(?:on|due|by|until|till|to|for) (?:the )?|the) ?(\d{1,2})${th}\b(?=\s*(?:$|[,.;!?)]|(?:at|and|by|morning|afternoon|evening|night)\b|\d))`, match => {
    const day = Number(match[2]);
    if (day < 1 || day > 31) return { error:`Invalid calendar date: ${match[0]}.` };
    let first = new Date(today.getFullYear(), today.getMonth() + (day < today.getDate() ? 1 : 0), 1);
    while (!isValidCalendarDate(first.getFullYear(), first.getMonth() + 1, day)) first = new Date(first.getFullYear(), first.getMonth() + 1, 1);
    return { ...check(match[1], { target:new Date(first.getFullYear(), first.getMonth(), day) }), phrase:match[0].replace(/^(?:on|due|by|until|till|to|for) /, "") };
  });
  all(String.raw`\blast (${WEEKDAY})\b`, match => { const delta = WEEKDAYS.indexOf(match[1]) - today.getDay(); return { target:addDays(today, delta >= 0 ? delta - 7 : delta) }; });
  all(String.raw`\b(next |this |this coming |coming )?(${WEEKDAY})(?:'s)?\b`, match => ({ target:weekday(match[2], match[1] === "next ") }));
  all(String.raw`\bend of (?:the |this )?month\b`, () => ({ target:new Date(today.getFullYear(), today.getMonth() + 1, 0) }));

  // The day after "due" or "by" is the one that counts: "yesterday's reading due friday".
  const due = found.filter(item => /\b(?:due|by)(?: on| by)? $/.test(lower.slice(0, item.at)) || /^(?:due|by)\b/.test(lower.slice(item.at)));
  const inside = item => found.some(other => other !== item && other.rank < item.rank && other.at <= item.at && other.at + other.phrase.length >= item.at + item.phrase.length);
  const best = due.find(item => !inside(item)) || found.find(item => !inside(item)) || null;
  return { best, vague: best ? "" : (lower.match(VAGUE_DAY) || [])[0] || "" };
}

function formatDayWords(date) { return date.toLocaleDateString(undefined, { month:"short", day:"numeric" }); }

// Days to offer when the words left the day open.
export function dayChoices(vague = "", now = new Date()) {
  const today = parseDateKey(dateKey(now)), words = String(vague || "").toLowerCase(), monday = addDays(today, 7 - (today.getDay() + 6) % 7);
  const some = (from, count) => Array.from({ length:count }, (_, index) => dateKey(addDays(from, index)));
  if (/weekend/.test(words)) { const saturday = /next/.test(words) ? addDays(monday, 5) : addDays(monday, -2); return some(saturday, 2).filter(key => key >= dateKey(today)); }
  if (/next week/.test(words) && !/end of/.test(words)) return some(monday, 5);
  if (/week/.test(words) && !/weeks|next/.test(words)) return some(today, 7).filter(key => key < dateKey(monday)).slice(0, 5);
  if (/end of/.test(words)) return some(addDays(monday, 4), 3);
  return /month|^in |few|couple/.test(words) ? [] : some(today, 2);
}

// "Friday or Monday", "between Monday and Friday", "Jan 4-6": more than one day, and one due date cannot hold them.
// Gives the words in front and the days that were named, so AATA can ask which one.
const ONE_DAY = String.raw`(?:today|tonight|tomorrow|${WEEKDAY}|${MONTH_WORD}\.? \d{1,2}(?:st|nd|rd|th)?|\d{1,2}\/\d{1,2})`;
const DAY_SPAN = new RegExp(String.raw`\bbetween ${ONE_DAY} and ${ONE_DAY}\b|\b${ONE_DAY}\s*(?:\bor\b|\band\b|\bto\b|\bthrough\b|\/|-|\u2013)\s*(?:on |by )?${ONE_DAY}\b|\b(${MONTH_WORD})\.? (\d{1,2})(?:st|nd|rd|th)?\s*(?:-|\u2013|\bto\b|\bor\b|\band\b|\bthrough\b)\s*(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?:am|pm)\b|:|\/)`, "i");
export function daySpan(text = "", now = new Date()) {
  const plain = plainWords(text), found = plain.match(DAY_SPAN), title = found ? cleanTitle(`${plain.slice(0, found.index)} \u0001`) : "";
  if (!title || PRONOUN.test(title)) return null;
  const named = found[1] ? [`${found[1]} ${found[2]}`, `${found[1]} ${found[3]}`] : found[0].match(new RegExp(ONE_DAY, "gi"));
  return { title, days:[...new Set(named.map(day => parseDateTimeFromText(day, { now }).date).filter(Boolean))] };
}

export function parseDateTimeFromText(text, opts = {}) {
  const lower = plainWords(text).toLowerCase();
  const now = opts.now instanceof Date ? new Date(opts.now) : new Date();
  const matchedPhrases = [], errors = [];
  const { best, vague } = readDay(lower, now, opts);
  if (best?.error) errors.push(best.error);
  if (best) matchedPhrases.push(best.phrase);
  const explicitDate = Boolean(best), confidence = best ? "high" : "low";
  if (vague) matchedPhrases.push(vague);

  let time = null, rangeMinutes = null;
  // "1pm-2pm", "1-2pm", "from 3 to 4:30pm": a start and a length.
  const range = lower.match(/(?:\b(?:from|at)\s+)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|\u2013|\u2014|\bto\b|\buntil\b|\btill\b)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  const minutesOf = (hour, minute, half) => Number(hour) >= 1 && Number(hour) <= 12 && Number(minute || 0) < 60 ? (Number(hour) % 12 + (half === "pm" ? 12 : 0)) * 60 + Number(minute || 0) : null;
  if (range) {
    const end = minutesOf(range[4], range[5], range[6]);
    let start = minutesOf(range[1], range[2], range[3] || range[6]);
    if (start !== null && end !== null && !range[3] && start >= end) start -= 720;  // "11-1pm" starts in the morning.
    if (start !== null && end !== null && start >= 0 && end !== start) {
      time = `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
      rangeMinutes = (end - start + 1440) % 1440;
      matchedPhrases.push(range[0].trim());
    }
  }
  const timeMatch = lower.match(/(?:\bat\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  const bareAt = lower.match(/(?:\bat\s+|@\s?)(\d{1,2})(?::(\d{2}))?\b(?!\/)/)
    || lower.match(new RegExp(String.raw`\bby (\d{1,2})(?::(\d{2}))?(?=\s*(?:$|[,.;!]|(?:and|today|tonight|tomorrow|on|${WEEKDAY})\b))`))
    || (explicitDate ? lower.match(/\b(\d{1,2}):(\d{2})\b/) : null);
  const tm = timeMatch || bareAt, partOfDay = lower.match(/\b(morning|afternoon|evening|tonight|night|noon|midnight)\b/);
  if (time) { /* already read as a range */ }
  else if (tm) {
    let hour = Number(tm[1]);
    const minute = tm[2] ? Number(tm[2]) : 0;
    const suffix = tm[3];
    const validHour = suffix ? hour >= 1 && hour <= 12 : hour >= 0 && hour <= 23;
    if (!validHour || minute < 0 || minute > 59) errors.push(`Invalid time: ${tm[0].trim()}.`);
    else {
      if (suffix === "pm" && hour !== 12) hour += 12;
      if (suffix === "am" && hour === 12) hour = 0;
      // A bare "at 8" is the morning, but not for a party or a movie.
      if (!suffix && (hour <= 7 || hour <= 11 && /\b(?:party|dinner|movies?|concert|prom|dance|sleepover|tonight|evening|night)\b/.test(lower) || hour === 8 && /\bgame\b/.test(lower) && !/\bmorning\b/.test(lower))) hour += 12;
      time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
    matchedPhrases.push(tm[0].trim());
  } else if (partOfDay) {
    // Work due at midnight is due at the end of that day.
    time = { morning:"09:00", afternoon:"14:00", evening:"18:00", tonight:"20:00", night:"20:00", noon:"12:00", midnight:"23:59" }[partOfDay[1]];
    if (partOfDay[1] !== "tonight") matchedPhrases.push(partOfDay[1]);
  }

  const durationMatch = lower.match(/for\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)/);
  let durationMinutes = rangeMinutes;
  if (durationMatch) {
    durationMinutes = Number(durationMatch[1]);
    if (durationMatch[2].startsWith("hour") || durationMatch[2].startsWith("hr")) durationMinutes *= 60;
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440) errors.push("Duration must be between 1 minute and 24 hours.");
    matchedPhrases.push(durationMatch[0]);
  }

  const clock = Boolean(time) && HAS_CLOCK.test(lower) || Boolean(bareAt && time);
  return { date: best?.target ? dateKey(best.target) : null, time, clock, vague, durationMinutes, matchedText: matchedPhrases.join(" "), matchedPhrases, confidence, explicitDate, valid: errors.length === 0, errors };
}

function isValidCalendarDate(year, month, day) {
  if (![year, month, day].every(Number.isInteger) || year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const candidate = new Date(year, month - 1, day);
  return candidate.getFullYear() === year && candidate.getMonth() === month - 1 && candidate.getDate() === day;
}

function normalizeMonth(name) {
  const n = name.toLowerCase();
  const map = { jan:"january", feb:"february", mar:"march", apr:"april", jun:"june", jul:"july", aug:"august", sep:"september", sept:"september", oct:"october", nov:"november", dec:"december" };
  return map[n] || n;
}

// The confirmation card shows the route label. "Will add calendar event" alone gave no way to
// see that the event about to be written was titled "Move my calc test to".
function calendarAddLabel(words) {
  const { text } = takeLength(words), parsed = parseDateTimeFromText(text);
  const title = cleanTitle(text, parsed.matchedPhrases || []);
  if (!title || !parsed.date || (parsed.errors || []).length) return "Will add calendar event";
  return `Will add calendar event "${title}" on ${parsed.date}${parsed.time ? ` at ${parsed.time}` : ""}`;
}

function cleanTitle(text, matchedPhrases = []) {
  let t = plainWords(text);
  t = t.replace(/^(add|schedule|create|event|deadline|cal add)\s+/i, "");
  for (const phrase of matchedPhrases) {
    const value = String(phrase || "").trim();
    if (value) t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`, "igu"), " \u0001 ");
  }
  // The small words that led up to the day go with it: "due by friday", "for monday".
  t = t.replace(/(?:\b(?:is|are|due|on|by|at|for|until|till|before|from)\s+)*\u0001/gi, " ");
  t = t.replace(/\b(?:on|at|by)\b(?=\s*(?:$|[,.;]))/gi, " ");
  t = t.replace(/^[,.;:\s-]+|[,.;:\s-]+$/g, "").replace(/\s+(?=[,;])/g, "").replace(/([,;])(?:\s*[,;])+/g, "$1");
  t = t.replace(/^(?:(?:ugh|omg|oh|so|ok|okay|well|hey|and|also|btw|fyi)[,\s]+)*(?:i (?:think|guess) )?(?:i have|i've got|i got|i've|we have|there is|there's)\s+(?:a |an |my |some |another |the )?/i, "").replace(/^(?:finsh|finsih|fnish|finihs)\b/i, "finish");
  // "Have a lab report due friday" and "need to finish the lab" are typed without the "i".
  if (SCHOOL_WORK.test(t)) t = t.trim().replace(/^(?:have|need to|have to|got to)\s+(?:(?:a|an|my|some|another|the)\s+)?(?=\S)/i, "");
  t = t.replace(/\s+/g, " ").trim().replace(/\s+(?:to|on|onto) (?:my|the) (?:tasks|task list|to-?do list|to-?dos|calendar|schedule|list)$/i, "").replace(/\s+(?:is |are )?due(?: on| by| at)?$/i, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function inferEventType(text) {
  const lower = text.toLowerCase();
  if (/\b(test|exam|quiz)\b/.test(lower)) return "test";
  if (/\b(assignment|homework|hw|due|submit|deadline)\b/.test(lower)) return "deadline";
  if (/\b(study|prep|practice|review)\b/.test(lower)) return "study";
  if (/\b(focus|lock in)\b/.test(lower)) return "focus";
  if (/\b(go out|outing|party|personal)\b/.test(lower)) return "personal";
  return "event";
}

function nextDateForDays(days) {
  const now = new Date();
  if (!days?.length) return dateKey(now);
  let best = 999;
  for (const day of days) {
    const idx = WEEKDAYS.indexOf(day);
    let delta = idx - now.getDay();
    if (delta < 0) delta += 7;
    if (delta < best) best = delta;
  }
  return dateKey(addDays(now, best));
}

export function resolveEntityReference(items = [], reference = "", options = {}) {
  const query = String(reference || "").trim().toLowerCase();
  if (!query) return { status: "missing", match: null, candidates: [], query };
  const fields = Array.isArray(options.fields) && options.fields.length ? options.fields : ["title"];
  const statuses = Array.isArray(options.statuses) ? new Set(options.statuses) : null;
  const idQuery = query.match(/^(?:id:)?([a-z][a-z0-9_-]{3,})$/i)?.[1] || "";
  const available = (Array.isArray(items) ? items : []).filter(item => {
    if (!item || typeof item !== "object") return false;
    return !statuses || statuses.has(String(item.status || "active"));
  });
  if (idQuery) {
    const idMatches = available.filter(item => String(item.id || "").toLowerCase() === idQuery);
    if (idMatches.length === 1) return { status: "resolved", match: idMatches[0], candidates: idMatches, query };
  }
  // "Chapter 9" is not "chapter 4", and "the chem worksheet" is the chem worksheet.
  // Words match from their start: "bio" finds "Biology lab", "it" does not find "Literature essay".
  const words = value => ` ${String(value || "").toLowerCase().replace(/\bhw\b/g, "homework").replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;
  if (PRONOUN.test(query)) return { status: "not_found", match: null, candidates: [], query };
  const bare = query.replace(/^(?:the|my)\s+/, ""), wanted = words(bare), numbers = query.match(/\d+/g) || [];
  const queryTerms = wanted.split(/\s+/).filter(term => term.length > 1);
  const scored = available.map(item => {
    const values = fields.map(field => String(item[field] || "").trim().toLowerCase()).filter(Boolean);
    const title = String(item.title || "").trim().toLowerCase();
    let score = 0;
    if (numbers.length) { const known = values.join(" ").match(/\d+/g) || []; if (numbers.some(number => !known.includes(number))) return { item, score }; }
    if (title === query) score = 100;
    else if (title === bare || words(title) === wanted) score = 95;
    else if (wanted.length < 2) score = title.includes(bare) ? 45 : 0;
    else if (words(title).startsWith(wanted)) score = 80;
    else if (words(title).includes(wanted)) score = 70;
    else if (values.some(value => words(value).includes(wanted))) score = 55;
    else if (queryTerms.length && values.some(value => queryTerms.every(term => words(value).includes(` ${term}`)))) score = 45;
    return { item, score };
  }).filter(entry => entry.score > 0);
  if (!scored.length) return { status: "not_found", match: null, candidates: [], query };
  const bestScore = Math.max(...scored.map(entry => entry.score));
  const candidates = scored.filter(entry => entry.score === bestScore).map(entry => entry.item).slice(0, 8);
  if (candidates.length !== 1) return { status: "ambiguous", match: null, candidates, query };
  return { status: "resolved", match: candidates[0], candidates, query };
}

function timeKey(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }


// ---- AATA_MemoryGraph.js ----

export function emptyMemory() { return { version: 2, nodes: [], edges: [] }; }

export function normalizeMemoryNode(node = {}) {
  const now = nowIso();
  const confidence = ["high", "medium", "low"].includes(node.confidence) ? node.confidence : "medium";
  const status = ["active", "pending", "archived"].includes(node.status) ? node.status : "active";
  return {
    ...node,
    id: node.id || uid("mem"),
    title: node.title || "Untitled Memory",
    type: node.type || inferMemoryType(`${node.title || ""} ${node.summary || ""}`),
    summary: node.summary || node.title || "",
    confidence,
    source: node.source || "manual",
    verified: typeof node.verified === "boolean" ? node.verified : ["manual", "user", "task", "calendar", "focus", "file"].includes(node.source || "manual"),
    provenance: node.provenance && typeof node.provenance === "object" ? node.provenance : {
      source: node.source || "manual",
      capturedAt: node.createdAt || now,
      confidence,
      verified: typeof node.verified === "boolean" ? node.verified : ["manual", "user", "task", "calendar", "focus", "file"].includes(node.source || "manual")
    },
    status,
    createdAt: node.createdAt || now,
    updatedAt: node.updatedAt || now,
    lastReinforcedAt: node.lastReinforcedAt || node.updatedAt || now,
    decayScore: typeof node.decayScore === "number" ? node.decayScore : 1.0
  };
}

export class AATAMemoryGraph {
  constructor(memoryData = emptyMemory()) { this.data = this.normalize(memoryData); this.selectedId = null; }
  normalize(data) { return { text: "", revision: "", readOnly: false, warning: "", ...(data || {}), version: 3, nodes: Array.isArray(data?.nodes) ? data.nodes.map(normalizeMemoryNode) : [], edges: Array.isArray(data?.edges) ? data.edges : [] }; }
  setData(data) { this.data = this.normalize(data); }
  getData() { return this.data; }

  createNode({ title, type = null, summary = null, importance = "medium", source = "manual", tags = [], links = [], extra = {} }) {
    const inferred = type || inferMemoryType(`${title} ${summary || ""}`);
    const node = {
      id: uid("mem"), title: title || "Untitled Memory", type: inferred,
      summary: summary || title || "", status: extra.status || "active", importance, source: source || "manual", confidence: extra.confidence || "medium",
      verified: typeof extra.verified === "boolean" ? extra.verified : Boolean(extra.accepted || ["manual", "user", "task", "calendar", "focus", "file"].includes(source || "manual")),
      provenance: { source:source || "manual", capturedAt:nowIso(), confidence:extra.confidence || "medium", verified:typeof extra.verified === "boolean" ? extra.verified : Boolean(extra.accepted || ["manual", "user", "task", "calendar", "focus", "file"].includes(source || "manual")) },
      createdAt: nowIso(), updatedAt: nowIso(), lastReinforcedAt: nowIso(), decayScore: 1.0, expiresAt: null, archivedAt: null,
      recurrenceRuleId: extra.recurrenceRuleId || null, calendarEventIds: extra.calendarEventIds || [], taskIds: extra.taskIds || [], focusSessionIds: extra.focusSessionIds || [],
      tags: [...new Set([...(tags || []), inferred])], links: links || [], editable: true,
      x: extra.x ?? null, y: extra.y ?? null
    };
    this.data.nodes.push(normalizeMemoryNode(node));
    for (const link of links || []) this.linkNodes(node.id, link, "related_to", 0.6);
    return node;
  }

  createFromText(text, extra = {}) {
    const title = cleanMemoryTitle(text);
    const type = inferMemoryType(text);
    const tags = inferTags(text, type);
    return this.createNode({ title, type, summary: text, importance: extra.importance || importanceFor(type), source: extra.source || "chat", tags, extra });
  }

  updateNode(id, patch) {
    const node = this.data.nodes.find(n => n.id === id);
    if (!node) return null;
    Object.assign(node, patch, { updatedAt: nowIso() });
    return node;
  }

  archiveNode(id) {
    return this.updateNode(id, { status: "archived", archivedAt: nowIso(), type: this.data.nodes.find(n => n.id === id)?.type || "archived" });
  }

  deleteNode(id) {
    const before = this.data.nodes.length;
    this.data.nodes = this.data.nodes.filter(n => n.id !== id);
    this.data.edges = this.data.edges.filter(e => e.from !== id && e.to !== id);
    return before !== this.data.nodes.length;
  }

  linkNodes(from, to, type = "related_to", strength = 0.5) {
    if (!from || !to || from === to) return null;
    const exists = this.data.edges.find(e => (e.from === from && e.to === to) || (e.from === to && e.to === from));
    if (exists) return exists;
    const edge = { id: uid("edge"), from, to, type, strength };
    this.data.edges.push(edge);
    const a = this.data.nodes.find(n => n.id === from); const b = this.data.nodes.find(n => n.id === to);
    if (a && !a.links.includes(to)) a.links.push(to);
    if (b && !b.links.includes(from)) b.links.push(from);
    return edge;
  }

  findByTitle(text) {
    return this.resolveByTitle(text).match;
  }

  findTitleMatches(text) {
    return resolveEntityReference(this.data.nodes, text, { fields: ["title", "summary"], statuses: ["active", "archived"] }).candidates;
  }

  resolveByTitle(text) {
    return resolveEntityReference(this.data.nodes, text, { fields: ["title", "summary"], statuses: ["active", "archived"] });
  }

  search(query, limit = 6) {
    return [...this.data.nodes]
      .filter(node => node.status === "active")
      .map(node => ({ ...node, relevanceScore: scoreMemoryRelevance(node, query) }))
      .sort((a, b) => b.relevanceScore - a.relevanceScore || new Date(b.lastReinforcedAt || 0) - new Date(a.lastReinforcedAt || 0))
      .slice(0, limit);
  }

  // "My locker is 99" is about the same thing as "My locker is 214".
  findSameSubject(text) {
    const subject = memorySubject(text);
    return subject ? this.data.nodes.find(node => node.status === "active" && memorySubject(node.summary) === subject) || null : null;
  }

  findConflicts(text) {
    const candidatePolarity = memoryPolarity(text);
    if (candidatePolarity === 0) return [];
    const candidateTerms = memoryTopicTerms(text);
    return this.data.nodes.filter(node => {
      if (node.status !== "active" || memoryPolarity(`${node.title} ${node.summary}`) !== -candidatePolarity) return false;
      const existingTerms = memoryTopicTerms(`${node.title} ${node.summary}`);
      const overlap = [...candidateTerms].filter(term => existingTerms.has(term)).length;
      return overlap >= Math.max(1, Math.ceil(Math.min(candidateTerms.size, existingTerms.size) * 0.45));
    });
  }
}

function inferMemoryType(text) {
  const lower = text.toLowerCase();
  if (/\b(goal|priority|comeback|aim|target)\b/.test(lower)) return "goal";
  if (/\b(project|aata|app|codebase|build)\b/.test(lower)) return "project";
  if (/\bevery\b|\broutine\b|\bweekend\b|\bweekday\b/.test(lower)) return "routine";
  if (/\b(test|exam|deadline|due|assignment|submit)\b/.test(lower)) return "deadline";
  if (/\b(prefer|likes|wants|style|tone)\b/.test(lower)) return "preference";
  if (/\b(task|todo|finish|complete)\b/.test(lower)) return "task";
  if (/\bfocus|pomodoro|50\/5|study pattern\b/.test(lower)) return "focus_pattern";
  return "context";
}

function inferTags(text, type) {
  const tags = [type];
  const lower = text.toLowerCase();
  for (const t of ["calendar", "routine", "deadline", "study", "ap csa", "sat", "aata", "focus", "school", "weekend"]) if (lower.includes(t)) tags.push(t);
  return [...new Set(tags)];
}
function importanceFor(type) { return ["goal", "project", "deadline", "routine"].includes(type) ? "high" : "medium"; }
function cleanMemoryTitle(text) { let t = text.replace(/^(remember that|remember|save to memory)\s*/i, "").trim(); return t.charAt(0).toUpperCase() + t.slice(1); }
export function scoreMemoryRelevance(node = {}, query = "", now = Date.now()) {
  const queryTerms = memoryTopicTerms(query);
  const nodeTerms = memoryTopicTerms(`${node.title || ""} ${node.summary || ""} ${(node.tags || []).join(" ")}`);
  const lexical = queryTerms.size ? [...queryTerms].filter(term => nodeTerms.has(term)).length / queryTerms.size : 0;
  const importance = ({ critical:1, high:0.85, medium:0.5, low:0.2 })[String(node.importance || "medium").toLowerCase()] || 0.5;
  const reinforcedAt = new Date(node.lastReinforcedAt || node.updatedAt || node.createdAt || 0).getTime();
  const ageDays = Number.isFinite(reinforcedAt) ? Math.max(0, now - reinforcedAt) / 86400000 : 365;
  const recency = Math.exp(-ageDays / 45);
  const verified = node.verified ? 1 : 0;
  const decay = clamp(Number(node.decayScore ?? 1), 0, 1);
  return Math.round(clamp(lexical * 0.55 + importance * 0.16 + recency * 0.13 + verified * 0.1 + decay * 0.06, 0, 1) * 1000) / 1000;
}
function memoryTopicTerms(value = "") {
  const stop = new Set(["the", "and", "for", "with", "that", "this", "about", "from", "remember", "memory", "prefer", "like", "likes", "dislike", "dont", "not", "never", "always", "user", "my"]);
  return new Set((String(value || "").toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) || []).filter(term => !stop.has(term)));
}
function memorySubject(value = "") {
  const match = String(value || "").toLowerCase().replace(/^(?:remember (?:that )?)?/, "").match(/^(?:my|the)\s+([^.,;:]{2,50}?)\s+(?:is|are|was|starts?|ends?)\s+\S/);
  return match ? match[1].replace(/\s+/g, " ") : "";
}
// A lasting fact the student stated about themselves. AATA offers to remember it and saves nothing
// until they say yes. Questions, tasks, moods and passing events are not facts to keep.
export function personalFact(text = "") {
  const value = String(text || "").trim().replace(/\s+/g, " ");
  if (!value || value.length > 200 || /\?\s*$/.test(value) || value.split(" ").length < 3) return "";
  if (/\b(?:today|tonight|tomorrow|yesterday|right now|this (?:morning|week|weekend|evening)|due|remind|just|currently)\b/i.test(value)) return "";
  const fact = /^my (?:favou?rite [\w ]{2,30}|name|birthday|school|locker(?: number)?|teacher|counsell?or|coach|class(?:es)?|schedule|major|goal|dream (?:school|job|college)|gpa|[\w ]{2,24} teacher|\w+ period|first language) (?:is|are|starts?|ends?) \S/i
    .test(value) || /^i(?:'m| am) (?:a (?:freshman|sophomore|junior|senior)|in (?:\d{1,2}(?:th|st|nd|rd)|(?:ninth|tenth|eleventh|twelfth)) grade|allergic to|left-handed|dyslexic|taking \w+)\b/i.test(value)
    || /^i (?:prefer|always|never|usually|learn best|study best|want to (?:be|become|study|major|go to|get into))\b/i.test(value)
    || /^i (?:play|take|have) [\w ]{3,30} every \w+/i.test(value);
  return fact ? value.replace(/[.!]+$/, "") : "";
}
// "I am allergic to peanuts and my biology teacher is Ms Rivera" is two facts. "My sister and my brother are
// twins" is one. Only parts that are whole sentences of their own are split; everything else stays together.
const OWN_FACT = /^(?:(?:my|our) [^,;:]{1,50}? (?:is|are|was|were|has|have|starts?|ends?|lives?|likes?|loves?|hates?|works?|plays?)|(?:i'm|i am|i've|i have|i|we|we're|we are)(?: (?:always|never|usually|really|also|don't|do not|can't|cannot|can))? ?(?:am|are|was|have|like|love|hate|prefer|play|take|want|need|live|go|work|study|learn|speak|eat|wake|sleep|allergic|in|a|an|on|left-handed|vegetarian|vegan|dyslexic|\d+)) \S|^(?:i'm|i am) (?:left-handed|vegetarian|vegan|dyslexic|\d+)$/i;
const LINKED_FACT = /["\u201c\u201d\n\r?]|:(?!\d)|\b(?:when|whenever|if|unless|because|since|while|before|after|until|so|although|though|than|but|said|says|told|thinks|both|between|where|who|which)\b/i;
export function splitFacts(text = "") {
  const value = String(text || "").replace(/\u2019/g, "'").trim();
  if (value.length > 400 || LINKED_FACT.test(value)) return [String(text || "").trim()];
  const bits = value.split(/(\s*[;,]\s*(?:and\s+)?(?:also\s+)?(?:that\s+)?|\.\s+(?:and\s+)?(?:also\s+)?|\s+and\s+(?:also\s+)?(?:that\s+)?)/i), facts = [bits[0]];
  for (let at = 2; at < bits.length; at += 2) {
    if (OWN_FACT.test(bits[at]) && OWN_FACT.test(facts.at(-1))) facts.push(bits[at]);
    else facts[facts.length - 1] += bits[at - 1] + bits[at];
  }
  return facts.length > 1 && facts.length <= 6 ? facts.map(fact => fact.trim().replace(/[.\s]+$/, "")) : [String(text || "").trim()];
}
function memoryPolarity(value = "") {
  const text = String(value || "").toLowerCase();
  if (/\b(don't|dont|do not|doesn't|does not|dislike|hate|never|no longer|avoid)\b/.test(text)) return -1;
  if (/\b(prefer|like|love|always|want|enjoy)\b/.test(text)) return 1;
  return 0;
}


// ---- AATA_Focus.js ----

export class AATAFocus {
  constructor(app) { this.app = app; this.activeSessionId = null; }

  async start(text = "") {
    this.app.sessions.focusSessions = this.app.sessions.focusSessions || [];
    const existing = this.syncMode();
    if (existing) {
      const widget = [...this.app.widgets.widgets.values()].find(record => record.type === "focus" && record.data?.content?.focusSessionId === existing.id);
      if (widget) this.app.widgets.bringForward(widget.id);
      this.app.toast(`A focus session is already running: ${existing.goal}`, "local");
      return existing;
    }
    const parsed = parseFocusText(text);
    const session = {
      id: uid("focus"), title: `${parsed.goal} Focus Session`, goal: parsed.goal, startedAt: nowIso(), endedAt: null,
      workMinutes: parsed.workMinutes, breakMinutes: parsed.breakMinutes, status: "active", taskIds: [], noteId: null,
      calendarEventId: null, memoryNodeId: null, source: "focus_session"
    };
    this.app.sessions.focusSessions.push(session);
    this.syncMode();
    this.app.widgets.minimizeIrrelevantForFocus(parsed.goal);
    this.app.widgets.create({ type: "focus", title: session.goal, pinned: true, content: { timerId:session.id, focusSessionId:session.id, goal: parsed.goal, work_minutes: parsed.workMinutes, break_minutes: parsed.breakMinutes, rounds: parsed.rounds, current_round: 1, phase: "work", remaining_seconds: parsed.workMinutes * 60, running: true, status:"running" } });
    if (!this.app.standby?.active) this.app.widgets.create({ type: "focus_started", title: "Focus started", content: { goal: parsed.goal, work_minutes: parsed.workMinutes, break_minutes: parsed.breakMinutes } });
    await this.app.saveSessions();
    this.app.updateStatusBar();
    return session;
  }

  current() {
    return (this.app.sessions.focusSessions || []).find(s => ["active", "paused"].includes(s?.status)) || null;
  }

  // Marks the running session finished. Used by "end focus", and when its timer card is closed or
  // cancelled: a session with no timer left must not stay "active" in saved data.
  finish() {
    const session = this.current();
    if (session) {
      session.status = "completed";
      session.endedAt = nowIso();
      if (session.calendarEventId) this.app.calendar.markEventComplete(session.calendarEventId);
    }
    this.syncMode();
    return session;
  }

  // Focus mode is on exactly while a session is active or paused.
  syncMode() {
    const session = this.current();
    this.activeSessionId = session?.id || null;
    this.app.isFocusMode = Boolean(session);
    document.body.classList.toggle("focus-mode", Boolean(session));
    return session;
  }

  async end() {
    const session = this.finish();
    for (const record of [...this.app.widgets.widgets.values()]) if (record.type === "focus") this.app.widgets.close?.(record.id);
    if (!session) { this.app.toast("No focus session is running.", "local"); return; }
    await this.app.saveSessions();
    if (session?.calendarEventId) await this.app.saveCalendar();
    if (this.app.report) this.app.report("Focus", "Focus session ended.");
    else this.app.toast("Focus session ended.", "success");
    this.app.updateStatusBar();
  }
}

// Longest focus block worth honouring without a second look — same reasoning as
// TIMER_MAX_SECONDS: a bare number this large is a typo, not a request.
const FOCUS_MAX_MINUTES = 480;

export function parseFocusText(text) {
  const slash = text.match(/(\d{1,3})\s*\/\s*(\d{1,2})/);
  // parseFocus's router trigger already promises to match plain phrasings like
  // "25 minute focus block", "25-minute focus timer", and "I need 25 minutes of
  // focus" — but this parser only ever recognised Pomodoro slash notation ("50/5"),
  // so every one of those requests silently fell back to a hardcoded 50 minutes
  // regardless of the number the user actually typed. `minutesPhrase` covers the
  // same phrasings the trigger regex accepts.
  // Word-bounded so "9999 minute" (a typo) cannot silently match its own leading
  // substring "999" — an unbounded \d{1,3} does exactly that, truncating instead of
  // rejecting, which is worse than falling back to the default because the resulting
  // number looks deliberate.
  const minutesPhrase = text.match(/\b(\d{1,3})\b\s*[- ]?\s*minutes?/i);
  let workMinutes = 50;
  let breakMinutes = 5;
  if (slash) {
    workMinutes = Number(slash[1]);
    breakMinutes = Number(slash[2]);
  } else if (minutesPhrase) {
    const requested = Number(minutesPhrase[1]);
    if (Number.isFinite(requested) && requested >= 1 && requested <= FOCUS_MAX_MINUTES) workMinutes = requested;
  }
  let goal = text.replace(/^\/focus\s*/i, "")
    .replace(/lock in|focus mode|start focus|start deep work/gi, "")
    .replace(/\d{1,3}\s*\/\s*\d{1,2}/, "")
    // Strip the same trigger phrasing parseFocus matches ("start a 25 minute focus
    // block", "25-minute focus timer", "I need 25 minutes of focus") so it doesn't
    // leak into the session title as if it were a topic the user named.
    // Anchoring these to end-of-string meant they only fired when the phrasing was the
    // whole input: "start a 25 minute focus block for calculus" kept "Start a  focus
    // block" as the session title, which then read back verbatim in the check-in prompt.
    // start/begin optional so a bare "focus 40 minutes on chemistry" is cleaned too, and
    // \d+ rather than \d{1,3} because this is only tidying the title — the duration guard
    // above still rejects an out-of-range number, but "start a 9999 minute focus block"
    // should not survive verbatim as the session name just because 9999 was refused.
    .replace(/^(?:(?:start|begin)\s+(?:a\s+)?)?(?:\d+[- ]?\s*minutes?\s*)?(?:of\s+)?focus\s*(?:timer|block|session)?s?\b/i, "")
    .replace(/^i need\s+\d{1,3}\s*minutes?\s*of\s*focus\b/i, "")
    .replace(/\b\d{1,3}\b\s*[- ]?\s*minutes?/i, "")
    // Anchored: an unanchored /for\s+/ turned "study for finals" into "study finals".
    .replace(/^\s*(?:for|on|to)\s+/i, "")
    .replace(/\s+(?:for|of|on)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!goal) goal = "Deep Work";
  goal = goal.charAt(0).toUpperCase() + goal.slice(1);
  return { goal, workMinutes, breakMinutes, rounds: workMinutes >= 50 ? 5 : 4 };
}


// ---- AATA_Export.js ----

export function buildSessionMarkdown(app) {
  const stamp = new Date().toLocaleString();
  const lines = [`# AATA Session Export`, ``, `Generated: ${stamp}`, ``];
  lines.push(`## Chat`, ``);
  for (const msg of app.chatLog || []) lines.push(`- **${msg.role}:** ${msg.text.replace(/\n/g, " ")}`);
  lines.push(``, `## Widgets`, ``);
  for (const w of app.widgets.widgets.values()) lines.push(`- ${w.type}: ${w.data.title || w.type}`);
  lines.push(``, `## Tasks`, ``);
  for (const t of app.tasks.tasks || []) lines.push(`- [${t.status === "completed" ? "x" : " "}] ${t.title}${t.dueDate ? ` — due ${t.dueDate}` : ""}`);
  lines.push(``, `## Upcoming Calendar`, ``);
  for (const e of app.calendar.getUpcoming(20)) lines.push(`- ${e.date}${e.time ? ` ${e.time}` : ""} — ${e.title} (${e.type})`);
  lines.push(``, `## Active Memory`, ``);
  for (const n of app.memory.data.nodes.filter(n => n.status === "active").slice(0, 50)) lines.push(`- ${n.title} — ${n.type}`);
  return lines.join("\n");
}

export function downloadMarkdown(filename, content) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
