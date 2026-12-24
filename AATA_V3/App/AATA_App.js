import { AATA_AI, AATA_ENDPOINT, AATAStorage, IdempotencyLedger, uid, nowIso, dateKey, parseDateKey, addDays, parseDateTimeFromText, plainWords, takeLength, dayChoices, daySpan, AATARouter, AATACalendar, emptyCalendar, AATAMemoryGraph, emptyMemory, AATAFocus, buildSessionMarkdown, downloadMarkdown, AATASCI, SCI_TRIGGERS, computeTaskScore, lookupLimit, LOOKUP_LIMIT_MESSAGES, validateActionClaim, buildStudyResultWidget, buildTIC, validateTICContract, safeStorageSet, loadChat, storeChat, forgetChat, isChatKey, isPlanKey, requiresCapabilityGrant, codeCapabilityScope, resolveEntityReference, personalFact, splitFacts, inferCapability, buildCheckInPrompt, ROUTE_CONTRACT_VERSION, ROUTE_AUTHORITY, TIC_CONTRACT_VERSION, TIC_AUTHORITY } from "./AATA_Core.js?v=4.4.2";
import { WidgetManager, decideWidgetRendering, formatClock, formatDate, minuteWords } from "./AATA_Widgets.js?v=4.4.2";
import { ScreenManager, homePlan, dayItems } from "./AATA_Screens.js?v=4.4.2";

const DEFAULT_TASKS = { version: 2, tasks: [] };
const DEFAULT_SESSIONS = { version: 3, focusSessions: [], timers: [], exports: [], studySummaries: [], attentionLog: [], notificationKeys: [] };
const DEFAULT_SETTINGS = { version: 3, agentMode: "automatic", layout: "default", standbyProfile: "school", quietAlerts: false, attentionTracking: false, miniMode: false, webDefault: false, showInputs: true, autoTeach: true, weather_provider: null, weather_default_location: null, weatherUnits: "fahrenheit" };
const MEMORY_CANDIDATES_KEY = "AATA_MemoryCandidates_v3";
const READ_ONLY_HOSTS = new Set([
  "canvas.instructure.com",
  "collegeboard.org",
  "classroom.google.com",
  "login.",
  "auth.",
  "sso."
]);
const STARTUP_COMMANDS = {
  ollama: "ollama serve",
  sage: "ollama pull gemma2:2b",
  vera: "ollama pull llama3.1:8b"
};

export function resolveClarificationFollowUp(session = null, input = "", now = Date.now(), isCommand = null) {
  const value=String(input || "").trim();
  if(!session || !value)return {input:value,consumed:false,cancelled:false};
  if(Number(session.expiresAt || 0) < Number(now))return {input:value,consumed:false,cancelled:false,expired:true};
  // A refusal uses the same card but asks nothing, so the next message must not be joined onto it.
  if(session.refusal)return {input:value,consumed:false,cancelled:false,replaced:true};
  if(/^(?:cancel|never mind|nevermind|stop)$/i.test(value))return {input:"",consumed:true,cancelled:true};
  // "@both why is the sky blue" and "/help" are never the answer to an old question, and neither is a new question.
  if(/^[@\/]/.test(value) || /\?\s*$/.test(value) && /^(?:what|who|whose|why|how|when|where|which|is|are|was|were|do|does|did|can|could|should|will|would)\b/i.test(value) || /^(?:what|who|whose|why|how|when|where|which|explain|define)\b.*\s\S/i.test(value))return {input:value,consumed:false,cancelled:false,replaced:true};
  // "Which one?" and "Which day?" read their own answers. Anything else is a new message.
  if(session.fill)return /^(?:no|nope|nah|none|neither)[.!]*$/i.test(value) ? {input:"",consumed:true,cancelled:true} : {input:value,consumed:false,cancelled:false,replaced:true};
  const explicit=/^(?:open|show|close|minimize|restore|move|resize|focus|start|set|add|create|delete|remove|search|look up|upload|teach|quiz|plan|remember|save)\b/i.test(value);
  // A new command is not an answer. "Rename bio lab to ..." must not be joined onto the old question.
  if(explicit || isCommand?.(value))return {input:value,consumed:false,cancelled:false,replaced:true};
  const prefix=String(session.resumePrefix || "").trim();
  const original=String(session.original || "").trim();
  const merged=prefix ? `${prefix} ${value}` : original ? `${original} ${value}` : value;
  return {input:merged.replace(/\s+/g," ").trim(),consumed:true,cancelled:false};
}

function enforcedToolTIC(base = {}, toolMode = "none", executionId = "") {
  return {
    ...base,
    contractVersion: TIC_CONTRACT_VERSION,
    authority: TIC_AUTHORITY,
    requiredTool: toolMode,
    requiredCapability: inferCapability(toolMode),
    missing: [],
    executionReady: true,
    idempotencyKey: executionId,
    requiresConfirmation: true
  };
}

export function authoritativeRouteMetadata(base = {}) {
  const metadata = {
    ...base,
    contractVersion: ROUTE_CONTRACT_VERSION,
    authority: ROUTE_AUTHORITY,
    handledLocally: false,
    executionId: String(base.executionId || uid("execution")),
    agentMode: base.agentMode || AATA_AI.getAgentMode() || "automatic",
    toolMode: base.toolMode || "none"
  };
  metadata.tic = base.tic || buildTIC(metadata);
  return metadata;
}

export const LOCAL_ACTION_REGISTRY = new Map();

export function registerLocalAction(kind, handler) {
  if (kind && typeof handler === "function") LOCAL_ACTION_REGISTRY.set(kind, handler);
}

export function parseGraphExpressions(value = "") {
  const source = String(value || "")
    .replace(/\s+(?:in|on)\s+(?:the\s+)?graph(?:\s+widget)?\s*$/i, "")
    .trim();
  if (!source) return [];

  return source
    .split(/\s*(?:;|,|\band\b)\s*/i)
    .map(part => part
      .replace(/^(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, "")
      .replace(/\u00b2/g, "^2")
      .replace(/\u00b3/g, "^3")
      .replace(/[\u2212\u2013\u2014]/g, "-")
      .replace(/\u00d7/g, "*")
      .replace(/\u00f7/g, "/")
      .replace(/\u03c0/gi, "pi")
      .replace(/(\d|\)|x)\s*(?=(?:x\b|sin\b|cos\b|tan\b|sqrt\b|abs\b|ln\b|log\b|exp\b|pi\b|\())/gi, "$1*")
      .trim())
    .filter(Boolean)
    .slice(0, 12);
}

function actionStateSnapshot(app) {
  const widgetContext = app.widgets?.getContextSnapshot?.() || {};
  const allWidgets = app.widgets?.widgets ? [...app.widgets.widgets.values()] : [];
  return {
    widgetCount: app.widgets?.widgets?.size || 0,
    widgetSig: JSON.stringify(allWidgets.map(widget => [widget.id, widget.type, widget.side, widget.data?.size || "standard", Boolean(widget.data?.minimized), Boolean(widget.data?.pinned), widget.id === app.widgets?.activeWidgetId, widget.element?.parentElement ? [...(widget.element.parentElement.querySelectorAll?.(".widget-card") || [])].indexOf(widget.element) : -1]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))),
    timerSig: JSON.stringify(widgetContext.activeTimers || []),
    taskSig: JSON.stringify((app.tasks?.tasks || []).map(task => [task.id, task.title, task.status, task.updatedAt, task.completedAt])),
    calendarCount: app.calendar?.data?.events?.length || 0,
    calendarSig: JSON.stringify({ selectedDate:app.calendar?.data?.selectedDate, view:app.calendar?.data?.view, events:(app.calendar?.data?.events || []).map(event => [event.id, event.status, event.date, event.time, event.title]) }),
    memoryCount: app.memory?.data?.nodes?.length || 0,
    memorySig: JSON.stringify((app.memory?.data?.nodes || []).map(node => [node.id, node.title, node.status, node.summary])),
    screen: app.screens?.current || "",
    activeFileCount: app.sci?.state?.activeFiles?.length || 0,
    activeFileSig: JSON.stringify((app.sci?.state?.activeFiles || []).map(file => [file.fileId || file.id, file.fileName, file.extractionStatus, file.tasksGenerated])),
    chatCount: app.chatLog?.length || 0,
    webMode: Boolean(app.webMode),
    diagnosticsSig: JSON.stringify([app.backendStatus?.status, app.backendStatus?.checkedAt, app.agentStatusCache?.checkedAt])
  };
}

// A card that was open already and got new content counts as shown again.
const shownAt = widget => Math.max(widget?.createdAt || 0, widget?.updatedAt || 0);

function latestWidgetOfType(app, type, startedAt = 0) {
  if (!type || !app.widgets?.widgets) return null;
  const created = [...app.widgets.widgets.values()]
    .filter(widget => widget?.type === type && shownAt(widget) >= startedAt - 5)
    .sort((a, b) => shownAt(b) - shownAt(a));
  return created[0] || null;
}

function stateChanged(before = {}, after = {}) {
  return Object.keys({ ...before, ...after }).some(key => before[key] !== after[key]);
}

const INTENTIONAL_NO_WIDGET_ACTIONS = new Set([
  "standby_enter", "web_toggle", "agent_mode", "clear_chat", "clear_all",
  "layout", "export", "schedule_day", "agenda_day", "when_is", "calendar_open", "calendar_view", "calendar_nav", "memory_open", "memory_edit", "notes_open", "undo_last"
]);

function inferLocalActionOutcome(app, action, before, after, startedAt) {
  const widgetType = widgetTypeForLocalAction(action.kind);
  // Opening a card that was already open only brings it to the front. That counts as opening it.
  const front = widgetType && /_open$|^calendar_(nav|view)$|^sci_dashboard$/.test(action.kind) && app.widgets?.getActiveRecord?.();
  const widget = latestWidgetOfType(app, widgetType, startedAt) || (front?.type === widgetType ? front : null);
  const changed = stateChanged(before, after);
  const success = Boolean(widget) || changed || INTENTIONAL_NO_WIDGET_ACTIONS.has(action.kind);
  return {
    actionKind: action.kind,
    widgetType: widgetType || "",
    widgetId: widget?.id || "",
    success,
    error: success ? "" : "No widget or state mutation verified for local action."
  };
}

async function defaultLocalActionHandler(app, action, originalInput) {
  const startedAt = Date.now();
  const before = actionStateSnapshot(app);
  await app.executeLocalSwitch(action, originalInput);
  const after = actionStateSnapshot(app);
  return inferLocalActionOutcome(app, action, before, after, startedAt);
}

// Router check: route the same input from the same state in the backend and
// record agreement on the audit entry. Returns the promise for tests; the app never awaits it.
export function runRouteShadow(ai, input, state, route, audit, tally) {
  if (!audit) return Promise.resolve(null);
  audit.shadow = { status: "pending" };
  let payload;
  try {
    payload = JSON.parse(JSON.stringify({ state, route }));
  } catch {
    audit.shadow = { status: "error", error: "STATE_NOT_SERIALIZABLE" };
    tally.failed += 1;
    return Promise.resolve(audit.shadow);
  }
  return Promise.resolve().then(() => ai.routeShadow(input, payload.state, payload.route)).then(result => {
    if (!result?.ok) {
      audit.shadow = { status: "error", error: result?.error || "ROUTE_SHADOW_FAILED", detail: result?.detail || "" };
      tally.failed += 1;
      console.warn("[route shadow] backend router failed", { input, result });
      return audit.shadow;
    }
    const parity = result.parity || {};
    const diffs = Array.isArray(parity.diffs) ? parity.diffs : [];
    audit.shadow = { status: parity.match ? "match" : "differs", ruleId: parity.rule_id || result.contract?.rule_id || "", diffs };
    tally.checked += 1;
    if (parity.match) tally.matched += 1;
    else {
      tally.differed += 1;
      console.warn("[route shadow] backend router disagrees", { input, diffs });
    }
    return audit.shadow;
  }).catch(error => {
    // Offline backend: nothing was compared, so nothing is claimed either way.
    audit.shadow = { status: "unavailable", error: String(error?.message || error).slice(0, 120) };
    tally.failed += 1;
    return audit.shadow;
  });
}

// One line for the route audit: whether the backend router (running as a silent check) agreed.
export function shadowAuditLabel(shadow = null) {
  if (!shadow) return "not checked";
  if (shadow.status === "match") return `match · ${shadow.ruleId || "rule ?"}`;
  if (shadow.status === "differs") {
    const fields = (shadow.diffs || []).map(diff => diff.field).filter(Boolean);
    return `differs · ${fields.join(", ") || "unknown field"}`;
  }
  if (shadow.status === "pending") return "pending";
  if (shadow.status === "unavailable") return "backend unavailable";
  return `error · ${shadow.error || "unknown"}`;
}

function widgetTypeForLocalAction(kind = "") {
  return ({
    task_add: "task_added", tasks_open: "tasks",
    memory_inbox: "memory_inbox", memory_create: "memory_saved",
    file_upload: "file_workspace", file_teach: "file_teach", file_quiz: "file_quiz", file_quiz_next: "file_quiz", file_query: "file_answer",
    file_diagnostic_quiz: "file_quiz", file_plan: "study_route", file_perfection_selector: "file_mastery",
    timer_start: "timer", pomodoro_start: "pomodoro", focus_start: "focus",
    stats_open: "diagnostics", input_history_open: "input_history", sci_dashboard: "sci_dashboard",
    claim_verify_open: "claim_verifier", lockin_plan: "study_route", template_graphs_open: "metric_graph",
    graph_open: "graph_widget", formula_open: "formula_scratchpad", globe_open: "location_globe", derivative_concept: "concept_graph",
    route_audit_open: "diagnostics", diagnostics_open: "startup_diagnostics",
    priority_focus: "priority_focus", strict_day_plan: "strict_plan"
  })[kind] || undefined;
}

[
  "clarification","standby_enter","web_toggle","web_blocked","web_required","weather_location_required","weather_provider_missing","weather_provider_stub",
  "diagnostics_open","route_audit_open","input_history_open","graph_open","formula_open","globe_open","template_graphs_open","claim_verify_open","comparison_open","notes_open",
  "sci_dashboard","sci_next_action","priority_focus","strict_day_plan","lockin_plan","checkin_open","unknown_slash","agent_mode",
  "calendar_open","calendar_view","calendar_add","calendar_recurrence","calendar_nav","calendar_move","calendar_cancel","agenda_day","when_is","schedule_day","memory_open","memory_inbox","memory_create","memory_note","memory_delete","memory_archive","memory_edit",
  "tasks_open","file_upload","task_add","tasks_add","plans_add","task_done","task_reopen","task_rename","task_priority","task_delete","tasks_clear_completed","tasks_clear_all","undo_last","focus_start","focus_pause","focus_resume","focus_cancel","focus_end",
  "timer_start","pomodoro_start","timer_control","timer_ask","review_topics","widgets_clear","widgets_minimize","widgets_restore","widgets_move","widgets_resize","multi_action","widget_close_type","widget_pin_type","widget_unpin_type",
  "widget_minimize_type","widget_restore_type","widget_move_type","widget_resize_type","widget_reorder_type","widget_focus_type","stats_open","derivative_concept","file_teach","file_diagnostic_quiz","file_quiz","file_quiz_next","file_query","file_plan","file_perfection_selector",
  "export","clear_chat","clear_all","layout"
].forEach(kind => registerLocalAction(kind, defaultLocalActionHandler));

export class AATAApp {
  constructor() {
    this.el = {};
    this.storage = new AATAStorage();
    this.siPersistTimer = null;
    this.localExecutionLedger = new IdempotencyLedger(200);
    this.calendar = new AATACalendar(emptyCalendar());
    this.memory = new AATAMemoryGraph(emptyMemory());
    this.tasks = structuredClone(DEFAULT_TASKS);
    this.sessions = structuredClone(DEFAULT_SESSIONS);
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.widgets = new WidgetManager(this);
    this.focus = new AATAFocus(this);
    this.sci = new AATASCI(this);
    this.webMode = false;
    this.busy = false;
    this.pendingClarification = null;
    this.chatLog = [];
    this.isFocusMode = false;
    this.backendStatus = { status: "checking", checkedAt: 0 };
    this.agentStatusCache = { agents: { sage: { status: "unknown" }, vera: { status: "unknown" } }, checkedAt: 0 };
    this.agentStatusFailures = 0;
    this.agentPollTimer = null;
    this.sciTickTimer = null;
    this.quietAlertTimer = null;
    this.attentionAwayStartedAt = null;
    this.voiceRecognition = null;
    this.voiceTarget = null;
    this.pendingRoute = null;
    this.lastRouteContext = null;
    this.lastPageUrl = "";
    this.conversationId = uid("conversation");
    this.interactionSequence = 0;
    this.memoryCandidates = [];
    this.fileInput = null;
    this.contextJournal = [];
    this.routeAuditLog = [];
    this.lastRouteAudit = null;
    this.lastActionEvidence = null;
    this.router = new AATARouter(() => ({
      webMode: this.webMode,
      agentMode: AATA_AI.getAgentMode(),
      activeTimers: this.widgets?.timers?.size || 0,
      weatherProvider: this.settings?.weather_provider || null,
      defaultWeatherLocation: this.settings?.weather_default_location || null,
      sci: this.sci?.snapshot?.() || null,
      tasks: Array.isArray(this.tasks?.tasks) ? this.tasks.tasks : [],
      events: (this.calendar?.data?.events || []).filter(event => event.status === "active").slice(-300).map(({ id, title }) => ({ id, title })),
      lastItems: this.recentItems().map(item => item.id),
      recentMessages: this.chatLog.slice(-10).map(({ role, text, ts }) => ({ role, content: text, ts })),
      widgetContext: this.widgets?.getContextSnapshot?.() || null,
      recentActionEvidence: this.lastActionEvidence,
      lastRouteContext: this.lastRouteContext,
      lastPageUrl: this.lastPageUrl,
      conversationId: this.conversationId,
      interactionSequence: this.interactionSequence
    }));
    this.standby = new StandbyManager(this);
    this.screens = new ScreenManager(this);
    this.init();
  }

  async init() {
    this.cacheElements();
    this.attachEvents();
    // This tab already had a chat, so the page was reloaded: the chat is back before anything else loads.
    const before = this.chatLog.length ? null : loadChat(true);
    if (before) this.restoreChat(before);
    this.connectDesktopBridge();
    await this.loadAllData();
    this.memoryCandidates = this.loadMemoryCandidates();
    this.updateSCISuggestion(this.sci.decide(SCI_TRIGGERS.BOOT));
    this.calendar.cleanup(new Date());
    await this.saveCalendar();
    this.widgets.restorePinned();
    await this.moveOldNotes();
    await this.restoreStudyResume(Boolean(before));
    this.restoreDurableTimers();
    this.initAgentMode();
    this.updateWebButton();
    this.updateRoutePreview();
    this.updateWidgetCounts();
    this.updateStatusBar();
    await this.runStartupDiagnostics({ silentReady: true });
    this.startAgentPolling();
    this.startSCITicker();
    this.syncUtilityControls();
    await this.connectDesktopBridge();
    this.startQuietAlertMonitor();
    if (!this.chatLog.length || before?.home && this.chatLog.length === before.shown) this.standby.enter("ready");
    this.screens.syncToAddress();
  }

  cacheElements() {
    const ids = ["chat-messages","chat-input","send-button","upload-file-button","voice-input-button","command-input-form","typing-indicator","typing-label","mode-preview","mode-preview-text","home-top","home-below","widget-tabs","card-tools","left-panel-body","right-panel-body","calendar-btn","memory-btn","web-toggle-btn","home-btn","tools-btn","units-control","settings-button","settings-menu","system-check-button","study-alerts-button","attention-button","mini-mode-button","agents-button","agents-dropdown","sage-dot","vera-dot","sage-status-text","vera-status-text","clear-chat-btn","status-left","status-center","widget-total","toast-container"];
    for (const id of ids) {
      const key = id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.el[key] = document.getElementById(id);
      if (!this.el[key]) console.warn(`[AATA] missing #${id}`);
    }
    this.el.activeContextStrip = document.getElementById("active-context-strip");
  }

  attachEvents() {
    this.el.commandInputForm?.addEventListener("submit", e => { e.preventDefault(); this.busy ? this.stopAnswer() : this.sendMessage(); });
    this.el.chatInput?.addEventListener("input", () => { this.resizeInput(); this.updateRoutePreview(); });
    this.el.chatInput?.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); this.sendMessage(); } });
    // All of the box is the box: pressing beside the words puts the cursor in them.
    this.el.chatInput?.closest?.(".command-input-wrapper")?.addEventListener("click", e => { if (!e.target.closest("button, textarea")) this.el.chatInput.focus({ preventScroll:true }); });
    this.el.homeBtn?.addEventListener("click", () => { if (this.screens.close()) this.standby?.enter("explicit"); });
    this.el.calendarBtn?.addEventListener("click", () => this.openCalendarView());
    this.el.memoryBtn?.addEventListener("click", () => this.screens.open("memory"));
    this.el.toolsBtn?.addEventListener("click", () => this.screens.open("tools"));
    this.el.uploadFileButton?.addEventListener("click", () => this.openFilePicker());
    this.el.voiceInputButton?.addEventListener("click", () => this.startVoiceCapture({ target:this.el.chatInput }));
    this.el.webToggleBtn?.addEventListener("click", () => this.toggleWeb());
    this.el.studyAlertsButton?.addEventListener("click", () => this.toggleStudyAlerts());
    this.el.attentionButton?.addEventListener("click", () => this.toggleAttentionTracking());
    this.el.miniModeButton?.addEventListener("click", () => this.toggleMiniMode());
    this.el.clearChatBtn?.addEventListener("click", () => this.askClearChat());
    this.el.statusLeft?.addEventListener("click", () => this.aiProblem ? this.openFromNav({ kind:"diagnostics_open" }) : this.openMemory());
    this.el.systemCheckButton?.addEventListener("click", () => { this.closeMenus(); this.openFromNav({ kind:"diagnostics_open" }); });
    for (const button of [this.el.agentsButton, this.el.settingsButton]) {
      button?.addEventListener("click", () => this.toggleMenu(button));
      const menu = button && document.getElementById(button.getAttribute("aria-controls"));
      // Tabbing out of a menu closes it, so it does not stay open over the page.
      menu?.addEventListener("focusout", e => { if (e.relatedTarget && !menu.contains(e.relatedTarget) && !e.relatedTarget.closest("[aria-controls]")) this.closeMenus(); });
    }
    document.addEventListener("click", e => {
      if (e.target.closest("[data-menu-close]")) this.closeMenus(true);
      else if (!e.target.closest(".menu-panel, [aria-controls]")) this.closeMenus();
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape") this.closeMenus(true); });
    this.el.agentsDropdown?.addEventListener("click", e => {
      const agentButton = e.target.closest("[data-agent-mode]");
      if (agentButton) { this.setAgentMode(agentButton.dataset.agentMode); this.closeMenus(true); }
    });
    this.el.unitsControl?.addEventListener("click", e => {
      const units = e.target.closest("[data-units]")?.dataset.units;
      if (units) void this.setWeatherUnits(units);
    });
    this.el.widgetTabs?.addEventListener("click", e => {
      const id = e.target.closest("[data-card-tab]")?.dataset.cardTab;
      if (id) this.widgets.bringForward(id);
      if (e.target.closest("[data-close-cards]")) this.closeCards();
      if (e.target.closest("[data-card-fold]")) this.widgets.foldPanel(!document.body.classList.contains("cards-folded"));
    });
    this.el.cardTools?.addEventListener("click", e => { if (e.target.closest("[data-close-cards]")) this.closeCards(); });
    // Swiping between cards on a small screen moves the highlighted name along with it.
    this.el.rightPanelBody?.addEventListener("scroll", () => {
      clearTimeout(this.panelScrollTimer);
      this.panelScrollTimer = setTimeout(() => {
        const panel = this.el.rightPanelBody;
        if (panel.scrollWidth <= panel.clientWidth + 4) return;
        const card = [...panel.querySelectorAll(".widget-card")].find(item => item.offsetLeft - panel.offsetLeft + item.offsetWidth / 2 > panel.scrollLeft);
        if (card && card.dataset.widgetId !== this.widgets.activeWidgetId) this.widgets.markActive(card.dataset.widgetId);
      }, 120);
    }, { passive:true });
    document.querySelector(".chat-console")?.addEventListener("click", async e => {
      const taskId = e.target.closest("[data-task-toggle]")?.dataset.taskToggle;
      if (taskId && !e.target.closest(".widget-card")) { await this.toggleTask(taskId); return; }
      const eventId = e.target.closest("[data-event-toggle]")?.dataset.eventToggle;
      if (eventId) { await this.toggleEvent(eventId); return; }
      const chip = e.target.closest("[data-standby-action], [data-prompt]");
      if (!chip) return;
      const standbyAction = chip.dataset.standbyAction || "";
      if (["calendar", "memory", "tools"].includes(standbyAction)) { this.screens.open(standbyAction); return; }
      if (standbyAction === "graph") { await this.openFromNav({ kind:"graph_open" }); return; }
      if (standbyAction === "memories") { this.screens.open("memory"); return; }
      if (standbyAction === "review") { await this.reviewWeakTopics(); return; }
      if (standbyAction === "plan") { await this.runTool("strict_day_plan"); return; }
      if (standbyAction === "back") { this.standby?.exit(); this.scrollChat(); return; }
      if (standbyAction === "continue") { this.continueChat(); return; }
      if (standbyAction === "formula") {
        this.openFormulaScratchpad();
        return;
      }
      if (standbyAction === "active-timer") { this.showRunningTimer(); return; }
      if (standbyAction === "teach-file" || standbyAction === "quiz-file") {
        const activeFile = this.getActiveFile();
        if (!activeFile) return;
        this.standby?.exit();
        await this.executeLocal({ kind: standbyAction === "teach-file" ? "file_teach" : "file_quiz", fileId:activeFile.fileId, scope:null });
        return;
      }
      if (standbyAction === "focus-25" || standbyAction === "focus-50") {
        await this.startFocusTimer(standbyAction === "focus-50" ? 50 : 25);
        return;
      }
      if (chip.dataset.prompt) await this.submitPrompt(chip.dataset.prompt);
    });
    this.attachFileWorkspaceEvents();
    const compactDock = window.matchMedia?.("(max-width: 1200px)");
    compactDock?.addEventListener?.("change", event => {
      if (event.matches) this.widgets.moveAll("right");
      this.widgets.renderTabs();
    });
    window.addEventListener("popstate", () => this.screens.syncToAddress());
    window.addEventListener("focus", () => { this.checkMemoryFile(); void this.checkPlan(); });
    window.addEventListener("pagehide", () => this.keepChat(true));
    // Another tab started or cleared a chat, so "Continue last chat" on Home may have to come or go.
    window.addEventListener("storage", e => { if (isChatKey(e.key)) this.standby?.render(); if (isPlanKey(e.key)) void this.checkPlan(); });
    window.addEventListener("aata:task-start", e => this.setBusy(true, e.detail?.mode, e.detail?.toolMode));
    window.addEventListener("aata:task-complete", () => this.setBusy(false));
    window.addEventListener("aata:task-error", () => { this.setBusy(false); });
    window.addEventListener("aata:desktop-ready", () => this.connectDesktopBridge());
    window.addEventListener("pywebviewready", () => this.connectDesktopBridge());
    document.addEventListener("visibilitychange", () => this.handleAttentionVisibility());
  }

  toggleWeb(on = !this.webMode) {
    this.webMode = on;
    this.updateWebButton();
    this.updateRoutePreview();
    this.toast(on ? "Web is on for your next message only." : "Web is off.", on ? "web" : "local");
  }

  // The two menus (AI and Settings) share one open/close path.
  toggleMenu(button) {
    const menu = document.getElementById(button.getAttribute("aria-controls"));
    const open = menu.classList.contains("hidden");
    this.closeMenus();
    if (!open) return;
    menu.classList.remove("hidden");
    button.setAttribute("aria-expanded", "true");
    this.menuButton = button;
    [...menu.querySelectorAll("button:not(.control-dot)")].find(item => item.getClientRects().length)?.focus();
  }

  closeMenus(returnFocus = false) {
    const button = this.menuButton;
    if (!button) return;
    this.menuButton = null;
    document.getElementById(button.getAttribute("aria-controls"))?.classList.add("hidden");
    button.setAttribute("aria-expanded", "false");
    if (returnFocus) button.focus();
  }

  // Opens a card from a button. The card sits beside home on a wide screen; on a small one home
  // makes room for it.
  async openFromNav(action) {
    if (this.screens.current && !this.screens.close()) return;
    if (window.matchMedia("(max-width: 999px)").matches) this.standby?.exit();
    this.dropQuestion();
    await this.executeLocal(action);
  }

  async runTool(tool, minutes = 0) {
    this.closeMenus();
    if (tool === "calendar" || tool === "memory") return this.screens.open(tool);
    if (this.screens.current && !this.screens.close()) return;
    if (tool === "upload-quiz") return this.openFilePicker({ quiz:true });
    if (tool === "tasks_open") { this.standby?.exit(); return this.executeLocal({ kind:"tasks_open" }); }
    if (tool === "clear-chat") return this.askClearChat();
    if (tool === "formula") return this.openFormulaScratchpad();
    if (tool === "research") return this.submitPrompt("/research ");
    if (tool === "timer") {
      if (!(minutes >= 1)) return;
      return this.openFromNav({ kind:"timer_start", title:`${minutes} minute timer`, seconds:Math.round(minutes * 60) });
    }
    if (tool === "pomodoro") return this.startFocusTimer(minutes);
    if (tool === "focus_start") {
      const task = this.getRankedTasks()[0];
      return this.openFromNav({ kind:"focus_start", text:task ? `start focus on ${task.title}` : "start focus" });
    }
    return this.openFromNav({ kind:tool, text:"", claim:"", target:"all" });
  }

  // From the timer on Home or on a full screen to its card.
  showRunningTimer() {
    if (this.screens.current && !this.screens.close()) return;
    const timer = this.standby?.runningTimer();
    if (window.matchMedia("(max-width: 999px)").matches) this.standby?.exit();
    if (timer?.id) this.widgets.bringForward(timer.id);
  }

  startFocusTimer(minutes = 25) {
    const task = this.getRankedTasks()[0];
    const file = (this.sci.state.activeFiles || [])[0];
    const goal = task?.title || file?.fileName || "Study";
    return this.openFromNav({ kind:"pomodoro_start", workMinutes:minutes, breakMinutes:minutes === 50 ? 10 : 5, rounds:1, goal });
  }

  // Sends text for the student. Text that ends in a space is the start of a sentence, so it only
  // fills the box for them to finish.
  async submitPrompt(prompt = "", options = {}) {
    const text = String(prompt || "");
    this.el.chatInput.value = text;
    this.resizeInput();
    this.updateRoutePreview();
    if (this.busy && text.trim()) this.sayStillBusy();
    if (/\s$/.test(text) || this.busy) { this.el.chatInput.focus(); return; }
    await this.sendMessage(options);
  }

  askClearChat() {
    const cards = this.widgets.looseCards().length, inChat = [...this.widgets.widgets.values()].some(record => record.inline);
    // The last chat can be in the browser without being open here. Clearing removes that one too.
    const last = !this.chatLog.length && !cards && !inChat;
    if (last && !loadChat()) { this.toast("The chat is already empty.", "local"); return; }
    if (window.confirm(last ? "Clear your last chat? Your tasks, calendar and memory stay." : cards ? "Clear this chat and its cards? Your tasks, calendar, memory, running timers and pinned cards stay." : "Clear this chat? Your tasks, calendar and memory stay.")) this.clearChat(false);
  }

  closeCards({ typed = false } = {}) {
    const { count, undo } = this.closeLooseCards();
    const said = count ? `${count} card${count === 1 ? "" : "s"} closed.` : "No cards to close.";
    // A typed "close all cards" is answered in the chat, where typing "undo" brings them back.
    if (typed && !this.standby?.active && !this.screens?.current) this.report("Cards", `${said}${this.sideCardCount() ? " Running timers and pinned cards stay open." : ""}${count ? " Say \"undo\" to bring them back." : ""}`);
    else if (count) this.toastUndo(said, undo);
    else if (typed) this.toast(said, "local");
  }

  // Closed cards can be brought back with the notice's button or by typing "undo".
  closeLooseCards() {
    const { count, undo } = this.widgets.closeLoose();
    return { count, undo:count ? this.keepUndo(`Closing ${count} card${count === 1 ? "" : "s"}`, undo) : null };
  }

  async connectDesktopBridge() {
    if (!window.pywebview?.api?.desktop_status) return;
    document.body.dataset.aataDesktop = "true";
    this.el.miniModeButton?.classList.remove("hidden");
    try {
      const status = await window.pywebview.api.desktop_status();
      this.applyMiniMode(Boolean(status?.mini_mode));
      if (this.settings?.miniMode === true && !status?.mini_mode && window.pywebview.api.set_mini_mode) {
        this.applyMiniMode(Boolean((await window.pywebview.api.set_mini_mode(true))?.mini_mode));
      }
    } catch {
      this.toast("The small window is not available right now.", "error");
    }
  }

  syncUtilityControls() {
    this.setSwitch(this.el.studyAlertsButton, this.settings.quietAlerts === true);
    this.setSwitch(this.el.attentionButton, this.settings.attentionTracking === true);
    for (const option of this.el.unitsControl?.querySelectorAll("[data-units]") || []) {
      option.setAttribute("aria-pressed", String(option.dataset.units === this.settings.weatherUnits));
    }
  }

  setSwitch(button, on) {
    if (!button) return;
    button.setAttribute("aria-checked", String(on));
    button.querySelector("[data-switch-label]").textContent = on ? "On" : "Off";
  }

  async setWeatherUnits(units) {
    this.settings.weatherUnits = units === "celsius" ? "celsius" : "fahrenheit";
    await this.saveSettings();
    this.syncUtilityControls();
    this.refreshWidgetsOfType("weather");
  }

  async toggleStudyAlerts() {
    const enabling = this.settings.quietAlerts !== true;
    if (enabling && !window.pywebview?.api?.desktop_notify && "Notification" in window && Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* Browser denied or does not expose the prompt. */ }
    }
    this.settings.quietAlerts = enabling;
    await this.saveSettings();
    this.syncUtilityControls();
    this.startQuietAlertMonitor();
    const delivery = window.pywebview?.api?.desktop_notify || ("Notification" in window && Notification.permission === "granted") ? "Your computer will show them." : "They show inside AATA while it is open.";
    // The switch already shows Off, so only turning them on needs a notice.
    if (enabling) this.toast(`Reminders are on. ${delivery}`, "local");
  }

  startQuietAlertMonitor() {
    if (this.quietAlertTimer) clearInterval(this.quietAlertTimer);
    this.quietAlertTimer = null;
    if (!this.settings.quietAlerts) return;
    this.checkQuietAlerts();
    this.quietAlertTimer = setInterval(() => this.checkQuietAlerts(), 60000);
  }

  async checkQuietAlerts(now = Date.now()) {
    if (!this.settings.quietAlerts) return [];
    const horizon = now + 24 * 60 * 60 * 1000;
    const candidates = [];
    for (const task of this.tasks.tasks || []) {
      if (task?.status !== "active" || !task.dueDate) continue;
      const dueAt = localDateTimeMs(task.dueDate, task.dueTime);
      if (dueAt >= now && dueAt <= horizon) candidates.push({ key:`task:${task.id}:${task.dueDate}`, title:"Task due soon", message:`${task.title}, due ${whenWords(task.dueDate, task.dueTime)}` });
    }
    for (const event of this.calendar?.getUpcoming?.(1) || []) {
      const dueAt = localDateTimeMs(event.date, event.time);
      if (dueAt >= now && dueAt <= horizon) candidates.push({ key:`event:${event.id}:${event.date}`, title:"Coming up", message:`${event.title}, ${whenWords(event.date, event.time)}` });
    }
    for (const topic of this.sci.state.weakTopics || []) {
      if (Number(topic?.nextReviewAt || Infinity) > now) continue;
      const label = topic.topic || topic.title;
      if (label) candidates.push({ key:`review:${topic.id || label}:${new Date(now).toISOString().slice(0,10)}`, title:"Time to review", message:String(label).slice(0, 180) });
    }
    const delivered = new Set(this.sessions.notificationKeys || []);
    const fresh = candidates.filter(item => !delivered.has(item.key)).slice(0, 3);
    for (const item of fresh) {
      await this.notifyUser(item.title, item.message);
      delivered.add(item.key);
    }
    this.sessions.notificationKeys = [...delivered].slice(-240);
    if (fresh.length) await this.saveSessions();
    return fresh;
  }

  async notifyUser(title, message) {
    const cleanTitle = String(title || "AATA").slice(0, 80);
    const cleanMessage = String(message || "").slice(0, 260);
    if (window.pywebview?.api?.desktop_notify) {
      try { const result = await window.pywebview.api.desktop_notify(cleanTitle, cleanMessage); if (result?.delivered !== false) return "desktop"; } catch { /* Use browser fallback. */ }
    }
    if ("Notification" in window && Notification.permission === "granted") {
      try { new Notification(cleanTitle, { body:cleanMessage, tag:`aata-${cleanTitle}` }); return "browser"; } catch { /* Use visible fallback. */ }
    }
    this.toast(`${cleanTitle}: ${cleanMessage}`, "local");
    return "in_app";
  }

  async toggleAttentionTracking() {
    if (this.settings.attentionTracking && this.attentionAwayStartedAt) this.recordAttentionReturn(Date.now());
    this.settings.attentionTracking = !this.settings.attentionTracking;
    this.attentionAwayStartedAt = null;
    await this.saveSettings();
    this.syncUtilityControls();
  }

  handleAttentionVisibility(now = Date.now()) {
    if (!this.settings.attentionTracking) return;
    const activeTimer = this.widgets?.getContextSnapshot?.().activeTimers?.find(timer => !timer.paused);
    if (document.hidden) {
      if (activeTimer && !this.attentionAwayStartedAt) this.attentionAwayStartedAt = now;
      return;
    }
    if (this.attentionAwayStartedAt) this.recordAttentionReturn(now, activeTimer?.timerId || activeTimer?.id || null);
  }

  recordAttentionReturn(now = Date.now(), timerId = null) {
    const startedAt = Number(this.attentionAwayStartedAt || 0);
    this.attentionAwayStartedAt = null;
    const awaySeconds = Math.max(0, Math.round((now - startedAt) / 1000));
    if (!startedAt || awaySeconds < 2) return null;
    const entry = { id:uid("attention"), timerId, startedAt:new Date(startedAt).toISOString(), returnedAt:new Date(now).toISOString(), awaySeconds };
    this.sessions.attentionLog = [...(this.sessions.attentionLog || []), entry].slice(-500);
    this.saveSessions();
    return entry;
  }

  startVoiceCapture({ target = this.el.chatInput, append = false } = {}) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      this.toast("This browser cannot turn speech into text. Chrome and Safari can.", "error");
      return false;
    }
    if (this.voiceRecognition) {
      this.voiceRecognition.stop();
      return true;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = document.documentElement.lang || "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;
    const original = append && target?.value ? `${target.value}${target.value.endsWith(" ") ? "" : " "}` : "";
    this.voiceRecognition = recognition;
    this.voiceTarget = target;
    const listening = on => {
      const button = target === this.el.chatInput ? this.el.voiceInputButton : document.querySelector('[data-mem-action="dictate"]');
      button?.setAttribute("aria-pressed", String(on));
      button?.classList.toggle("recording", on);
    };
    listening(true);
    recognition.onresult = event => {
      const transcript = [...event.results].map(result => result[0]?.transcript || "").join(" ").trim();
      if (target) {
        target.value = `${original}${transcript}`;
        target.dispatchEvent(new Event("input", { bubbles:true }));
        target.focus();
      }
    };
    recognition.onerror = event => this.toast(event.error === "not-allowed" ? "The browser did not allow the microphone." : "AATA did not hear anything it could write down.", "error");
    recognition.onend = () => {
      this.voiceRecognition = null;
      this.voiceTarget = null;
      listening(false);
    };
    try { recognition.start(); return true; } catch { recognition.onend(); this.toast("The microphone could not start.", "error"); return false; }
  }

  openFormulaScratchpad(latex = "") {
    if (window.matchMedia("(max-width: 999px)").matches) this.standby?.exit();
    const widget = this.widgets.openSingleton({ type:"formula_scratchpad", title:"Formula", content:{ latex:String(latex || this.widgets.formulaDraft()) } });
    this.widgets.bringForward(widget.id);
    this.updateWidgetCounts();
    return widget;
  }

  async recordStudySessionSummary(timer = {}) {
    const timerId = String(timer.timerId || "");
    if (!timerId || (this.sessions.studySummaries || []).some(item => item.timerId === timerId)) return null;
    const startedMs = Date.parse(timer.startedAt || "") || Date.now() - Number(timer.total || 0) * 1000;
    const attention = (this.sessions.attentionLog || []).filter(item => Date.parse(item.startedAt || "") >= startedMs && (!item.timerId || item.timerId === timerId));
    const awaySeconds = attention.reduce((sum, item) => sum + Number(item.awaySeconds || 0), 0);
    const nextTask = (this.getRankedTasks?.() || []).find(task => task.status === "active");
    const weakTopic = (this.sci.state.weakTopics || []).find(topic => Number(topic?.nextReviewAt || Infinity) <= Date.now());
    const summary = {
      id:uid("study_summary"), timerId, type:timer.type || "timer", title:timer.title || timer.goal || "Study session",
      startedAt:new Date(startedMs).toISOString(), completedAt:nowIso(), plannedSeconds:Number(timer.total || 0),
      interruptions:attention.length, awaySeconds, nextAction:weakTopic?.topic || weakTopic?.title || nextTask?.title || "Choose the next useful step"
    };
    this.sessions.studySummaries = [...(this.sessions.studySummaries || []), summary].slice(-100);
    await this.saveSessions();
    this.widgets.create({ type:"study_session_summary", title:"Session done", content:summary });
    this.updateWidgetCounts();
    await this.notifyUser("Session done", `${summary.title} · ${formatStandbyDuration(summary.plannedSeconds)}`);
    return summary;
  }

  async toggleMiniMode() {
    if (!window.pywebview?.api?.set_mini_mode) {
      this.toast("The small window only works in the AATA desktop app.", "local");
      return false;
    }
    try {
      const next = !document.body.classList.contains("aata-mini-mode");
      const result = await window.pywebview.api.set_mini_mode(next);
      this.applyMiniMode(Boolean(result?.mini_mode));
      this.settings.miniMode = Boolean(result?.mini_mode);
      await this.saveSettings();
      if (result?.mini_mode) this.standby?.enter("mini");
      return Boolean(result?.mini_mode);
    } catch {
      this.toast("AATA could not change the window size.", "error");
      return false;
    }
  }

  applyMiniMode(enabled) {
    document.body.classList.toggle("aata-mini-mode", Boolean(enabled));
    this.setSwitch(this.el.miniModeButton, Boolean(enabled));
  }

  async loadAllData() {
    const [memory, calendar, tasks, sessions, settings, study, si] = await Promise.all([
      this.storage.loadMemory(), this.storage.load("calendar", emptyCalendar()), this.storage.load("tasks", DEFAULT_TASKS), this.storage.load("sessions", DEFAULT_SESSIONS), this.storage.load("settings", DEFAULT_SETTINGS), this.storage.load("study", { version:2, activeFiles:[], weakTopics:[], learningAttempts:[], resumeState:null }), this.storage.load("si", { version:4, feedbackHistory:[], outcomeHistory:[], routePerformance:{} })
    ]);
    this.memory.setData(memory); this.calendar.setData(calendar); this.tasks = tasks; this.sessions = { ...DEFAULT_SESSIONS, ...(sessions || {}), focusSessions:Array.isArray(sessions?.focusSessions)?sessions.focusSessions:[], timers:Array.isArray(sessions?.timers)?sessions.timers:[], studySummaries:Array.isArray(sessions?.studySummaries)?sessions.studySummaries:[], attentionLog:Array.isArray(sessions?.attentionLog)?sessions.attentionLog:[], notificationKeys:Array.isArray(sessions?.notificationKeys)?sessions.notificationKeys:[] }; this.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    this.sci.hydrateDurable(si);
    const storedActiveFiles = Array.isArray(study?.activeFiles) ? study.activeFiles : [];
    this.sci.state.activeFiles = storedActiveFiles.map(refreshStoredStudyFileConcepts);
    this.sci.state.weakTopics = Array.isArray(study?.weakTopics) ? study.weakTopics : [];
    this.sci.state.learningAttempts = Array.isArray(study?.learningAttempts) ? study.learningAttempts.slice(-500) : [];
    this.sci.state.resumeState = study?.resumeState && typeof study.resumeState === "object" ? study.resumeState : null;
    const conceptsMigrated = this.sci.state.activeFiles.some((file, index) => JSON.stringify(file.concepts || []) !== JSON.stringify(storedActiveFiles[index]?.concepts || []));
    if (conceptsMigrated) await this.saveStudyState({ silent:true });
    if (this.settings.agentMode) AATA_AI.setAgentMode(this.settings.agentMode);
    this.settings.standbyProfile = ["school","coding","planning","exams"].includes(this.settings.standbyProfile) ? this.settings.standbyProfile : "school";
    this.settings.weatherUnits = this.settings.weatherUnits === "celsius" ? "celsius" : "fahrenheit";
    this.settings.quietAlerts = this.settings.quietAlerts === true;
    this.settings.attentionTracking = this.settings.attentionTracking === true;
    this.settings.miniMode = this.settings.miniMode === true;
    this.webMode = Boolean(this.settings.webDefault);
    // Someone who has used AATA before knows what it is. The line on Home is for a first look only.
    if (this.settings.introDone === undefined) this.settings.introDone = [this.tasks?.tasks, this.calendar.data?.events, this.memory.data?.nodes, this.sessions.focusSessions, storedActiveFiles].some(list => list?.length > 0);
    document.body.dataset.layout = this.settings.layout || "default";
    // A session whose timer was not saved can never finish by itself, so it counts as ended.
    const liveFocusIds = new Set(this.sessions.timers.filter(timer => ["running","paused","preparing"].includes(timer?.status)).map(timer => timer.focusSessionId));
    for (const session of this.sessions.focusSessions) {
      if (["active","paused"].includes(session?.status) && !liveFocusIds.has(session.id)) { session.status = "completed"; session.endedAt ||= nowIso(); }
    }
    this.focus.syncMode();
  }


  // Every change to memory is one step on the file as it is on disk now. Nothing is saved from an
  // old copy, so an edit made in another app is never overwritten.
  async changeMemory(change) {
    const before = this.memory.data.text, old = this.memory.data.nodes?.find(node => node.id === change.id);
    const name = String(old?.title || change.heading || change.text || "").replace(/\s+/g, " ").trim(), short = name.length > 60 ? `${name.slice(0, 57)}...` : name;
    const label = short && { add:`Remembering "${short}"`, remove:`Forgetting "${short}"`, edit:`Changing the memory "${short}"`, archive:`Archiving the memory "${short}"` }[change.action] || "The last change to your memory";
    const result = await this.storage.postMemory("change", change);
    if (result.data) { this.memory.setData(result.data); this.updateProblemButton(); }
    if (result.status !== "saved") this.report("Memory", result.message || "AATA could not save that.");
    else {
      this.screens?.refresh("memory");
      if (typeof before === "string" && result.data?.revision && result.data.text !== before && !["bring_back", "keep_new"].includes(change.action)) result.undo = this.keepUndo(label, () => this.restoreMemory(before, result.data.revision));
    }
    return result;
  }

  // Puts the old text back only if the file has not changed again since.
  async restoreMemory(text, revision) {
    const back = await this.storage.postMemory("file", { text, base_revision:revision });
    if (back.data) this.memory.setData(back.data);
    this.screens?.refresh("memory");
    if (back.status !== "saved") this.report("Memory", "Your memory has changed since, so AATA left it alone.");
    return back.status === "saved";
  }

  // Memory.md may have been edited in another app while this page was in the background.
  async checkMemoryFile() {
    const data = await this.storage.loadMemory();
    if (data.offline || data.revision === this.memory.data.revision) return;
    this.memory.setData(data);
    this.updateProblemButton();
    this.screens?.refresh("memory");
    this.standby?.render();
  }

  // Every tab saves its whole list, so a tab first takes over what another tab has saved. Without this, the
  // tab that saves last would drop the task that the other one just added.
  async checkPlan() {
    const saves = this.storage.planSaves;
    const [tasks, calendar] = await Promise.all([this.storage.latest("tasks"), this.storage.latest("calendar")]);
    // Something was saved here in the meantime: what was read is already old.
    if (saves !== this.storage.planSaves) { if (tasks || calendar) void this.checkPlan(); return; }
    const differs = (now, saved) => JSON.stringify(now || []) !== JSON.stringify(saved);
    const newTasks = Array.isArray(tasks?.tasks) && differs(this.tasks.tasks, tasks.tasks);
    const newEvents = Array.isArray(calendar?.events) && (differs(this.calendar.data.events, calendar.events) || differs(this.calendar.data.recurrenceRules, calendar.recurrenceRules || []));
    if (newTasks) this.tasks = tasks;
    if (newEvents) this.calendar.setData({ ...calendar, selectedDate:this.calendar.data.selectedDate, view:this.calendar.data.view });
    if (newTasks || newEvents) this.planChanged();
  }

  // Older versions kept notes in the browser. They move into Memory.md once, under Notes.
  async moveOldNotes() {
    const notes = this.widgets.oldNotes();
    if (!notes.length) return;
    const result = await this.storage.postMemory("import", { nodes:[], notes });
    if (result.status !== "saved") return;  // Tried again next time. The notes stay where they are.
    this.memory.setData(result.data);
    this.widgets.dropOldNotes();
    if (result.counts?.notes) this.toast(`Your notes are now in Memory, under Notes.`, "memory");
  }

  async saveCalendar() { await this.storage.save("calendar", this.calendar.getData()); }
  async saveTasks() { await this.storage.save("tasks", this.tasks); }
  async saveSessions() { await this.storage.save("sessions", this.sessions); }
  async saveSettings() { this.settings.agentMode = AATA_AI.getAgentMode(); await this.storage.save("settings", this.settings); }
  async saveStudyState({ silent=false }={}) {
    const result = await this.storage.save("study", { version:2, activeFiles:this.sci.state.activeFiles || [], weakTopics:this.sci.state.weakTopics || [], learningAttempts:(this.sci.state.learningAttempts || []).slice(-500), resumeState:this.sci.state.resumeState || null });
    if (result.status === "failed" && !silent) this.toast("Your study progress was not saved. Check that AATA is still running.", "error");
    return result;
  }

  queueSIState(data) {
    if (this.siPersistTimer) clearTimeout(this.siPersistTimer);
    this.siPersistTimer = setTimeout(() => {
      this.siPersistTimer = null;
      this.storage.save("si", data).then(result => {
        if (result.status === "failed") console.warn("[AATA] SI state is waiting for the backend owner.");
      });
    }, 250);
  }

  async saveSIState({ silent=false }={}) {
    if (this.siPersistTimer) clearTimeout(this.siPersistTimer);
    this.siPersistTimer = null;
    const result = await this.storage.save("si", this.sci.durableSnapshot());
    if (result.status === "failed" && !silent) this.toast("AATA could not save that. Check that AATA is still running.", "error");
    return result;
  }

  restoreDurableTimers() {
    for (const timer of this.sessions.timers || []) {
      if (!["running","paused","preparing"].includes(timer.status)) continue;
      if ([...this.widgets.widgets.values()].some(record => record.data?.content?.timerId === timer.timerId)) continue;
      this.widgets.create({ id:timer.widgetId || timer.timerId, type:timer.type || "timer", title:timer.title || "Timer", preferred_zone:timer.preferred_zone || "right", restored:true, pinned:Boolean(timer.pinned), minimized:timer.minimized === true, content:{ ...timer, goal:timer.goal || (this.sessions.focusSessions || []).find(session => session.id === timer.focusSessionId)?.goal || timer.title || "", timerId:timer.timerId, remaining_seconds:timer.remaining, running:timer.status === "running" } });
    }
  }

  persistTimerState(timer) {
    if (!timer?.timerId) return;
    const list = this.sessions.timers = Array.isArray(this.sessions.timers) ? this.sessions.timers : [];
    const index = list.findIndex(item => item.timerId === timer.timerId);
    if (index >= 0) list[index] = timer; else list.push(timer);
    if (timer.focusSessionId) {
      const focus = (this.sessions.focusSessions || []).find(session => session.id === timer.focusSessionId);
      if (focus) {
        focus.status = timer.status === "paused" ? "paused" : timer.status === "completed" ? "completed" : "active";
        focus.endedAt = timer.status === "completed" ? focus.endedAt || nowIso() : null;
        this.focus.syncMode();
      }
    }
    clearTimeout(this._timerSaveHandle);
    this._timerSaveHandle = setTimeout(() => this.saveSessions(), 180);
  }

  removeTimerState(timerId) {
    this.sessions.timers = (this.sessions.timers || []).filter(item => item.timerId !== timerId);
    clearTimeout(this._timerSaveHandle);
    this._timerSaveHandle = setTimeout(() => this.saveSessions(), 180);
  }

  initAgentMode() { this.setAgentMode(AATA_AI.getAgentMode(), false); }

  setAgentMode(mode, toast = true) {
    AATA_AI.setAgentMode(mode);
    for (const item of this.el.agentsDropdown?.querySelectorAll("[data-agent-mode]") || []) {
      item.setAttribute("aria-pressed", String(item.dataset.agentMode === mode));
    }
    this.settings.agentMode = mode;
    this.saveSettings();
    if (toast) this.toast(mode === "automatic" ? "AATA picks who answers." : mode === "peer_review" ? "SAGE answers, then VERA takes a second look." : `${formatMode(mode)} answers from now on.`, "agent");
    this.renderAIControl();
    this.updateStatusBar();
    this.updateRoutePreview();
  }

  // Which AI answers, and whether it can right now. Only what the last status check really found.
  renderAIControl() {
    const button = this.el.agentsButton;
    if (!button) return;
    const { sage = {}, vera = {} } = this.agentStatusCache?.agents || {};
    const { state, words } = aiReadiness(AATA_AI.getAgentMode(), sage.status, vera.status);
    const mode = AATA_AI.getAgentMode();
    button.dataset.mode = mode;
    button.dataset.state = state;
    button.dataset.sage = sage.status || "unknown";
    button.dataset.vera = vera.status || "unknown";
    button.querySelector("[data-agent-name]").textContent = formatMode(mode);
    button.querySelector("[data-ai-state]").textContent = words;
    button.setAttribute("aria-label", `AI: ${formatMode(mode)}, ${words}. Change it`);
  }

  // The top bar shows a button only when something is wrong. Nothing is shown while checking.
  updateProblemButton() {
    const button = this.el.statusLeft;
    if (!button) return;
    const { sage = {}, vera = {} } = this.agentStatusCache?.agents || {};
    const states = [sage.status, vera.status];
    const problem = this.backendStatus?.status === "offline" ? "AATA is not running"
      : states.includes("offline") ? "AI is off"
      : states.includes("missing") ? "AI model missing"
      : states.includes("not_local") ? "AI needs a setting changed" : "";
    this.aiProblem = problem;
    const words = problem || (this.memory.data.notice ? "Check your memory file" : "");
    button.classList.toggle("hidden", !words);
    button.querySelector("[data-status-label]").textContent = words;
    button.setAttribute("aria-label", `${words}. Open ${problem ? "system check" : "Memory"}`);
    this.renderAIControl();
  }

  async runStartupDiagnostics({ silentReady = false } = {}) {
    const issues = [];
    const runtimeIntegrity = this.getRuntimeIntegrityStatus();
    const statuses = {
      frontend: this.getFrontendServerStatus(),
      backend: "checking",
      backendStorage: "checking",
      data: "checking",
      ollama: "unknown",
      sage: "unknown",
      vera: "unknown",
      web: this.webMode ? "on" : "off",
      storage: this.getStorageStatus(),
      widgets: runtimeIntegrity.widgets,
      sci: runtimeIntegrity.sci
    };

    for (const issue of runtimeIntegrity.issues) issues.push(issue);

    if (statuses.frontend.status !== "ready") {
      issues.push({
        code: "frontend_server",
        title: "AATA was opened in a different way",
        body: "Open it with the Start AATA file so everything works.",
        severity: "info",
        commands: []
      });
    }

    try {
      const health = await AATA_AI.getHealth();
      statuses.backend = "online";
      statuses.backendStorage = health.storage?.status || "unknown";
      statuses.data = health.data_integrity?.status || "unknown";
      statuses.ollama = health.ollama?.status || "unknown";
      this.pythonRunOff = health.code_execution_enabled === false;
      this.backendStatus = { status: "online", name: health.name || "Backend", checkedAt: Date.now(), health };

      if (statuses.backendStorage !== "ready") {
        issues.push({
          code: "backend_storage",
          title: "AATA cannot save to your computer",
          body: `It could not write to ${health.storage?.path || "its Data folder"}. Check that the disk is not full, then start AATA again.`,
          severity: "danger",
          commands: []
        });
      }
      if (statuses.data !== "ready") {
        const dataIssues = (health.data_integrity?.issues || []).slice(0, 4).map(item => `${item.file} (${item.code === "missing" ? "missing" : "damaged"})`).join(", ");
        issues.push({
          code: "data_integrity",
          title: "Some saved data could not be read",
          body: `${dataIssues ? `These files have a problem: ${dataIssues}.` : "AATA could not check its saved files."} Close AATA and open the Start AATA file again.`,
          severity: "danger",
          commands: []
        });
      }

      let agentStatus = null;
      try {
        agentStatus = await AATA_AI.getAgentStatus();
        this.applyAgentStatus(agentStatus);
      } catch {
        issues.push({
          code: "agent_status",
          title: "AATA could not check the AI",
          body: "AATA is running, but it did not say whether the AI is ready. Press Check again.",
          severity: "warning",
          commands: []
        });
      }

      const agents = agentStatus?.agents || health.agents || {};
      statuses.sage = agents.sage?.status || "unknown";
      statuses.vera = agents.vera?.status || "unknown";

      if (statuses.ollama !== "online") {
        issues.push({
          code: "ollama_offline",
          title: "The AI is not running",
          body: "Open the Ollama app, then press Check again. Tasks, calendar, memory and timers still work.",
          severity: "danger",
          commands: [{ label: "Start Ollama", value: STARTUP_COMMANDS.ollama }]
        });
      } else {
        for (const name of ["sage", "vera"]) {
          if (statuses[name] !== "not_local") continue;
          issues.push({
            code: `${name}_not_local`,
            title: `${name.toUpperCase()} is set to an online model`,
            body: `${agents[name]?.model || "This model"} runs online at ollama.com, so AATA will not use it. Remove AATA_${name.toUpperCase()}_MODEL or set it to a local model, then restart AATA.`,
            severity: "danger",
            commands: []
          });
        }
        if (!["ready", "not_local"].includes(statuses.sage)) {
          issues.push({
            code: "sage_missing",
            title: "SAGE's AI model is not installed",
            body: `Open the Start AATA file again and answer Y to install ${agents.sage?.model || "it"}.`,
            severity: "warning",
            commands: [{ label: "Install SAGE", value: agents.sage?.install_command || STARTUP_COMMANDS.sage }]
          });
        }
        if (!["ready", "not_local"].includes(statuses.vera)) {
          issues.push({
            code: "vera_missing",
            title: "VERA's AI model is not installed",
            body: `Open the Start AATA file again and answer Y to install ${agents.vera?.model || "it"}.`,
            severity: "warning",
            commands: [{ label: "Install VERA", value: agents.vera?.install_command || STARTUP_COMMANDS.vera }]
          });
        }
      }
    } catch {
      statuses.backend = "offline";
      statuses.backendStorage = "unknown";
      statuses.data = "unknown";
      this.backendStatus = { status: "offline", name: "Backend", checkedAt: Date.now() };
      this.agentStatusCache = { agents: { sage: { status: "unknown" }, vera: { status: "unknown" } }, checkedAt: Date.now() };
      this.applyAgentStatus(this.agentStatusCache);
      issues.push({
        code: "backend_offline",
        title: "AATA has stopped",
        body: "Double-click the Start AATA file again, then press Check again.",
        severity: "danger",
        commands: []
      });
    }

    if (statuses.storage.status !== "ready") {
      issues.push({
        code: "storage_unavailable",
        title: "Your browser is blocking storage",
        body: "Open cards, settings and your last chat may not be kept when you close or reload this page. A private window can cause this.",
        severity: "warning",
        commands: []
      });
    }

    // At start, AI and "not running" problems show as the button in the top bar. Problems that put
    // saved data at risk open the full check without being asked.
    const urgent = issues.some(issue => ["backend_storage", "data_integrity", "storage_unavailable", "sci_state_invalid"].includes(issue.code));
    if (!silentReady || urgent || (issues.length && this.widgets.findSingleton("startup_diagnostics"))) this.renderStartupDiagnostics(issues, statuses);
    else this.closeStartupDiagnostics();
    this.updateProblemButton();
    this.standby?.render();
    return { healthy: !issues.length, issues, statuses };
  }

  getFrontendServerStatus() {
    const localHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
    const protocol = location.protocol;
    const hostname = location.hostname;
    const port = location.port;
    const ready = protocol === "http:" && localHosts.has(hostname) && port === "5500";
    if (ready) return { status: "ready", url: location.href };
    if (protocol === "file:") return { status: "file", url: location.href };
    return { status: "wrong_server", url: location.href };
  }

  getStorageStatus() {
    try {
      const key = "AATA_StartupStorageProbe";
      localStorage.setItem(key, "ok");
      const ok = localStorage.getItem(key) === "ok";
      localStorage.removeItem(key);
      return { status: ok ? "ready" : "blocked" };
    } catch {
      return { status: "blocked" };
    }
  }

  getRuntimeIntegrityStatus() {
    const issues = [];
    const widgetContext = this.widgets?.getContextSnapshot?.() || { count: 0, widgets: [], activeTimers: [] };
    const records = this.widgets?.widgets || new Map();
    if (widgetContext.count !== records.size) {
      issues.push({ code:"widget_count_mismatch", title:"Open cards are out of step", body:"Reload the page to fix this.", severity:"warning", commands:[] });
    }
    if (widgetContext.activeWidget?.id && !records.has(widgetContext.activeWidget.id)) {
      issues.push({ code:"orphan_active_widget", title:"A closed card is still selected", body:"Reload the page to fix this.", severity:"warning", commands:[] });
    }
    const orphanTimers = (widgetContext.activeTimers || []).filter(timer => !records.has(timer.id));
    if (orphanTimers.length) {
      issues.push({ code:"orphan_timer", title:"A timer lost its card", body:"Reload the page to fix this.", severity:"warning", commands:[] });
    }
    const sciState = this.sci?.state;
    const requiredArrays = ["tasks", "weakTopics", "learningAttempts", "activeFiles", "memoryBank", "checkIns"];
    const sciShapeValid = Boolean(sciState) && requiredArrays.every(key => Array.isArray(sciState[key]));
    const invalidScores = sciShapeValid ? (sciState.tasks || []).filter(task => !Number.isFinite(computeTaskScore(task))) : [];
    if (!sciShapeValid || invalidScores.length) {
      issues.push({ code:"sci_state_invalid", title:"Study data is incomplete", body:!sciShapeValid ? "Part of your study data did not load. Reload the page." : `${invalidScores.length} task${invalidScores.length===1?"":"s"} could not be ranked.`, severity:"danger", commands:[] });
    }
    return {
      widgets: issues.some(issue => issue.code.includes("widget") || issue.code === "orphan_timer") ? "degraded" : "ready",
      sci: issues.some(issue => issue.code === "sci_state_invalid") ? "degraded" : "ready",
      issues
    };
  }

  applyAgentStatus(statusPayload = {}) {
    const sage = statusPayload.agents?.sage?.status || "unknown";
    const vera = statusPayload.agents?.vera?.status || "unknown";
    this.agentStatusCache = { ...statusPayload, checkedAt: Date.now(), agents: statusPayload.agents || { sage: { status: sage }, vera: { status: vera } } };
    this.agentStatusFailures = 0;
    this.el.sageStatusText.textContent = agentStatusWords(sage);
    this.el.veraStatusText.textContent = agentStatusWords(vera);
    this.el.sageDot.className = `dot sage-dot ${sage === "ready" ? "ready" : "offline"}`;
    this.el.veraDot.className = `dot vera-dot ${vera === "ready" ? "ready" : "offline"}`;
    this.updateProblemButton();
    this.standby?.render();
  }

  renderStartupDiagnostics(issues, statuses) {
    const data = {
      type: "startup_diagnostics",
      title: "System check",
      content: { issues, statuses, checkedAt: new Date().toLocaleTimeString() }
    };
    const existing = this.widgets.findSingleton("startup_diagnostics");
    if (existing) {
      existing.data = { ...existing.data, ...data, id: existing.id };
      this.widgets.refresh(existing.id);
      this.widgets.bringForward(existing.id);
    } else {
      this.widgets.create(data);
    }
    this.updateWidgetCounts();
  }

  closeStartupDiagnostics() {
    const existing = this.widgets.findSingleton("startup_diagnostics");
    if (existing) this.widgets.close(existing.id);
  }

  startAgentPolling() {
    if (this.agentPollTimer) clearTimeout(this.agentPollTimer);
    const poll = async () => {
      await this.refreshAgentStatus({ force: true });
      const delay = Math.min(120000, 30000 * Math.max(1, 2 ** this.agentStatusFailures));
      this.agentPollTimer = setTimeout(poll, delay);
    };
    this.agentPollTimer = setTimeout(poll, 30000);
  }

  startSCITicker() {
    if (this.sciTickTimer) clearInterval(this.sciTickTimer);
    this.sciTickTimer = setInterval(() => {
      this.updateSCISuggestion(this.sci.decide(SCI_TRIGGERS.STANDBY_TICK));
      if (this.standby?.active) this.standby.render();
    }, 5 * 60 * 1000);
  }

  async refreshAgentStatus({ force = false } = {}) {
    const age = Date.now() - (this.agentStatusCache.checkedAt || 0);
    if (!force && age < 30000) return this.agentStatusCache;
    try {
      const s = await AATA_AI.getAgentStatus();
      this.backendStatus = { status: "online", name: "Backend", checkedAt: Date.now() };
      this.applyAgentStatus(s);
      return this.agentStatusCache;
    } catch {
      this.agentStatusFailures += 1;
      this.agentStatusCache = { agents: { sage: { status: "unknown" }, vera: { status: "unknown" } }, checkedAt: Date.now() };
      this.backendStatus = { status: "offline", name: "Backend", checkedAt: Date.now() };
      this.el.sageStatusText.textContent = this.el.veraStatusText.textContent = agentStatusWords("unknown");
      this.el.sageDot.className = "dot sage-dot offline"; this.el.veraDot.className = "dot vera-dot offline";
      this.updateProblemButton();
      this.standby?.render();
      return this.agentStatusCache;
    }
  }

  updateRoutePreview() {
    const input = this.el.chatInput?.value.trim() || "";
    if (!input) { this.el.modePreview?.classList.add("hidden"); return; }
    const hint = describeRoute(this.router.preview(input));
    this.el.modePreviewText.textContent = hint;
    this.el.modePreview.classList.toggle("hidden", !hint);
  }

  async issueCapabilityGrant(toolMode, query, routeMetadata = {}, consentSource = "user_submit") {
    if (!requiresCapabilityGrant(toolMode) && !["code_preview", "code_run"].includes(String(toolMode || ""))) return null;
    const executionId = String(routeMetadata.executionId || routeMetadata.tic?.idempotencyKey || uid("execution"));
    routeMetadata.executionId = executionId;
    const grant = await AATA_AI.requestCapabilityGrant({ toolMode, executionId, query, consentSource });
    this.recordContextEvent("capability_granted", {
      toolMode,
      capability: grant.capability,
      riskLevel: grant.risk_level,
      executionId,
      singleUse: true
    });
    return grant.grant_token;
  }

  async sendMessage({ echo = true, shown = "" } = {}) {
    const enteredInput = this.el.chatInput.value.trim();
    if (enteredInput && this.busy) this.sayStillBusy();
    if (!enteredInput || this.busy) return;
    if (await this.answerCard(enteredInput)) return;
    // Anything AATA can do by itself is a new message, not an answer. A bare "tomorrow" is an answer.
    const clarification = resolveClarificationFollowUp(this.pendingClarification, enteredInput, Date.now(), value => {
      const route = this.router.preview(value), kind = route?.action?.kind || "";
      return Boolean(route?.handledLocally) && !["", "none", "clarification", "calendar_view", "calendar_nav"].includes(kind);
    });
    if (clarification.expired || clarification.replaced || clarification.consumed) this.dropQuestion();
    if (clarification.cancelled) {
      this.el.chatInput.value = ""; this.resizeInput(); this.updateRoutePreview();
      this.interactionSequence += 1;
      if (echo) this.renderMessage("user", enteredInput);
      this.renderActionOutput("AATA", "Question", "Okay, nothing was changed.");
      return;
    }
    const input = clarification.input || enteredInput;
    // On a phone, open cards fold to their names when a chat starts, so the box really goes to the bottom.
    if (this.standby?.active) this.widgets.foldPanel(true);
    this.standby?.exit();
    this.interactionSequence += 1;
    if (this.settings.introDone === false) { this.settings.introDone = true; void this.saveSettings(); }
    if (echo) this.renderMessage("user", shown || enteredInput);
    const conversationId = this.conversationId;
    if (clarification.consumed) this.recordContextEvent("clarification_resolved", { answer:enteredInput, resolvedInput:input });
    this.el.chatInput.value = ""; this.resizeInput(); this.updateRoutePreview();
    const routerState = this.router.getState();
    const route = this.router.route(input);
    this.pendingRoute = route;
    this.lastInput = input;
    const audit = this.recordRouteAudit(input, route);
    this.shadowRoute(input, routerState, route, audit);
    this.updateRouteContext(input, route);
    const sciDecision = this.sci.decide(SCI_TRIGGERS.USER_COMMAND, route);
    this.updateSCISuggestion(sciDecision);
    const ticValidation = validateTICContract(route);
    const missingInput = ticValidation.missing || [];
    if (!ticValidation.ok && !missingInput.length) {
      this.renderErrorCard("TIC_CONTRACT_INVALID", "AATA could not work out how to do that.", "Try saying it another way.");
      this.recordActionEvidence({ actionKind:route.action?.kind || "", success:false, error:ticValidation.errors.join(", "), originalInput:input });
      this.pendingRoute = null;
      return;
    }
    if (missingInput.length) {
      this.renderMissingRouteClarification(route, input, missingInput);
      this.recordActionEvidence({ actionKind:route.action?.kind || "", success:false, error:`Missing required input: ${missingInput.join(", ")}`, originalInput:input });
      this.pendingRoute = null;
      return;
    }
    if (route.handledLocally && this.requiresSCIConfirmation(route)) {
      this.renderSCIConfirmation(route, input, sciDecision);
      this.pendingRoute = null;
      return;
    }
    if (route.handledLocally) {
      const notices = this.heldNotices = [];
      try {
        const shown = this.el.chatMessages.childElementCount;
        const evidence = await this.executeLocal(route.action, input);
        const title = evidence?.widgetId && this.widgets.widgets.get(evidence.widgetId)?.element?.querySelector(".widget-title")?.textContent;
        // Every message gets an answer in the chat, even when the result is a card beside it. What
        // would have been a pop-up notice is that answer.
        if (!this.standby?.active && this.el.chatMessages.childElementCount === shown) {
          const answer = notices.filter(([, , undo]) => !undo).map(([text]) => text).join("\n") || (title ? `Opened ${title}.` : this.screens.current ? `Opened ${this.screens.title()}.` : "");
          if (answer) { this.renderActionOutput("AATA", "Done", answer); this.chatAnswered = true; }
        }
        this.sci.decide(SCI_TRIGGERS.USER_COMMAND);
      } catch (error) {
        this.renderErrorCard(error.code || "LOCAL_ACTION_FAILED", error.message || "That did not work.", "Nothing else was changed.");
      } finally {
        this.heldNotices = null;
        for (const [text, type, undo] of notices) if (undo || !this.chatAnswered) this.toast(text, type, undo);
        this.chatAnswered = false;
        this.pendingRoute = null;
      }
      return;
    }
    let answered = false, lookedUp = false;
    try {
      const cleaned = route.cleanedInput || input;
      const toolMode = route.toolMode || "none";
      this.useOpenFile(route, cleaned, toolMode);
      const selectedAgentMode = route.agentMode || AATA_AI.getAgentMode();
      const routeMetadata = authoritativeRouteMetadata({
        ...(route.routeMetadata || {}),
        executionId:route.routeMetadata?.executionId || route.executionId || uid("execution"),
        routeTarget:route.routeTarget || route.routeMetadata?.routeTarget,
        agentMode:selectedAgentMode,
        toolMode
      });
      if (requiresCapabilityGrant(toolMode)) routeMetadata.tic = enforcedToolTIC(routeMetadata.tic || route.tic || {}, toolMode, routeMetadata.executionId);
      const capabilityGrant = await this.issueCapabilityGrant(toolMode, cleaned, routeMetadata, "user_submit");
      const result = await AATA_AI.sendMessage(cleaned, {
        toolMode,
        agentMode: selectedAgentMode,
        sciContext: route.sciContext || this.sci.snapshot(),
        routeMetadata,
        contextFlags: route.contextFlags || null,
        contextJournal: route.contextFlags?.includeJournal ? this.getContextJournalPayload(route) : null,
        capabilityGrant
      });
      answered = result?.ok !== false;
      lookedUp = toolMode !== "none";
      if (answered) this.aiAnswered();
      this.processResult(result);
      if (conversationId === this.conversationId) this.offerToRemember(input);
    } catch (error) { if (conversationId === this.conversationId) this.requestFailed(error, enteredInput, "MODEL_REQUEST_FAILED", "AATA got no answer.", "Nothing was changed."); }
    finally { this.pendingRoute = null; if (answered && lookedUp) this.webUsed(); else if (answered && this.webMode && !this.standby?.active) this.toast("This answer came from the AI, not the web. Web stays on for your next message.", "local"); this.setBusy(false); this.updateStatusBar(); this.updateSCISuggestion(this.sci.decide(SCI_TRIGGERS.STANDBY_TICK)); }
  }

  async executeLocal(action, original = "") {
    const key = action?.idempotencyKey || "";
    return await this.localExecutionLedger.run(key, () => this.executeLocalOnce(action, original));
  }

  async executeLocalOnce(action, original = "") {
    if (!action || action.kind === "none") return;
    this.recordContextEvent("local_action", { kind: action.kind, original, action });
    if (/^file_(?!upload)/.test(action.kind) && this.fileAside) { this.fileAside = null; this.renderActiveContextStrip?.(); }
    const handler = LOCAL_ACTION_REGISTRY.get(action.kind);
    if (handler) {
      try {
        const evidence = await handler(this, action, original);
        this.recordActionEvidence({ ...evidence, originalInput: original });
        return evidence;
      } catch (error) {
        const evidence = { actionKind: action.kind, success: false, error: error.message || String(error), originalInput: original };
        this.recordActionEvidence(evidence);
        throw error;
      }
    }
    const startedAt = Date.now();
    const before = actionStateSnapshot(this);
    await this.executeLocalSwitch(action, original);
    const after = actionStateSnapshot(this);
    const evidence = inferLocalActionOutcome(this, action, before, after, startedAt);
    this.recordActionEvidence({ ...evidence, originalInput: original });
    return evidence;
  }

  async executeLocalSwitch(action, original = "") {
    switch(action.kind) {
      case "clarification": this.renderClarification(action); return;
      case "standby_enter": this.standby?.enter("explicit"); return;
      case "web_toggle": this.toggleWeb(); return;
      case "web_blocked": this.renderWebRequired(original); return;
      case "web_required": this.renderWebRequired(action.query || original, action.reason); return;
      case "weather_location_required": this.renderWeatherLocationRequired(action.query || original); return;
      case "weather_provider_missing": this.renderWeatherProviderMissing(action.query || original, action.location); return;
      case "weather_provider_stub": this.renderSystemMessage("AATA cannot look up the weather that way yet."); return;
      case "diagnostics_open": await this.runStartupDiagnostics({ silentReady:false }); return;
      case "route_audit_open": this.renderRouteAudit(); return;
      case "input_history_open": this.renderInputHistory(); return;
      case "graph_open": this.openGraphWidget(action.expression); return;
      case "formula_open": this.openFormulaScratchpad(); return;
      case "globe_open": this.openLocationGlobe(action.location || "", action.query || original); return;
      case "template_graphs_open": this.openTemplateGraphs(); return;
      case "claim_verify_open": this.openClaimVerifier(Object.prototype.hasOwnProperty.call(action, "claim") ? action.claim : original); return;
      case "comparison_open": this.openComparisonMatrix(Object.prototype.hasOwnProperty.call(action, "text") ? action.text : original); return;
      case "notes_open": this.screens.open("memory", { section:"Notes" }); return;
      case "sci_dashboard": this.renderSCIDashboard(true); return;
      case "sci_next_action": this.renderSCINextAction(action.text || original); return;
      case "priority_focus": this.renderPriorityFocus(action.text || original); return;
      case "strict_day_plan": this.renderStrictDayPlan(action.text || original); return;
      case "lockin_plan": this.renderLockInPlan(action.text || original); return;
      case "checkin_open": this.renderCheckIn(action.text || ""); return;
      case "unknown_slash": this.renderSystemMessage(`AATA does not have a command called /${action.cmd}.`); return;
      case "agent_mode": this.setAgentMode(action.mode); return;
      case "calendar_open": this.openCalendarView(action.view || ""); return;
      case "calendar_view": this.openCalendarView(action.view); return;
      case "calendar_add": await this.addCalendarEvent(action.text, action.eventType, action.date, action.time); return;
      case "calendar_recurrence": await this.addRecurringRoutine(action.text); return;
      case "calendar_nav": this.calendarNav(action.command); return;
      case "calendar_move": await this.moveCalendarItem(action.target, action.when, action.minutes); return;
      case "calendar_cancel": await this.cancelCalendarEvent(action.target); return;
      case "agenda_day": await this.renderAgenda(action.when); return;
      case "when_is": this.sayWhen(action.name, action.clock); return;
      case "schedule_day": await this.renderSchoolDay(action.when, action.nextLetter); return;
      case "memory_open": this.openMemory(action.filter); return;
      case "memory_inbox": this.renderMemoryInbox(true); return;
      case "memory_create": await this.createMemory(action.text); return;
      case "memory_note": await this.addNote(action.text); return;
      case "memory_delete": await this.deleteMemory(action.text); return;
      case "memory_archive": await this.archiveMemory(action.text); return;
      case "memory_edit": await this.editMemory(action.text); return;
      case "tasks_open": this.showTasks(); return;
      case "file_upload": this.openFilePicker({ quiz:/\bquiz\b/i.test(action.text || "") }); return;
      case "task_add": await this.addTask(action.text, { askDay:action.askDay, date:action.date, time:action.time }); return;
      case "plans_add": await this.addPlans(action); return;
      case "tasks_add": await this.addTasks(action.text, action.when); return;
      case "task_reopen": await this.reopenTask(action.text); return;
      case "task_rename": await this.renameTask(action.target, action.text); return;
      case "task_priority": await this.setTaskPriority(action.text, action.priority); return;
      case "task_done": await this.completeTask(action.text, action); return;
      case "task_delete": await this.deleteTask(action.text, action.ids); return;
      case "tasks_clear_completed": await this.clearCompletedTasks(); return;
      case "tasks_clear_all": await this.clearAllTasks(); return;
      case "undo_last": await this.undoLast(action.sure); return;
      case "focus_start": await this.focus.start(action.text || original); return;
      case "focus_pause": this.widgets.controlTimers("pause"); return;
      case "focus_resume": this.widgets.controlTimers("resume"); return;
      case "focus_cancel": await this.endFocus(); return;
      case "focus_end": await this.endFocus(); return;
      case "timer_start": this.widgets.create({ type:"timer", title:timerTitle(action.title), content:{ duration_seconds:action.seconds, remaining_seconds:action.seconds, running:false, auto_start_delay_seconds:3 } }); this.report("Timer", `${timerTitle(action.title)} starts in 3 seconds.`); return;
      case "pomodoro_start": this.widgets.create({ type:"pomodoro", title:"Focus timer", content:{ work_minutes:action.workMinutes, break_minutes:action.breakMinutes, rounds:action.rounds, current_round:1, phase:"work", goal:action.goal || "Focus", duration_seconds:action.workMinutes*60, remaining_seconds:action.workMinutes*60, running:true } }); this.report("Timer", `Focus timer started: ${action.workMinutes} minutes of work, then a ${action.breakMinutes} minute break.`); return;
      case "timer_ask": this.sayTimers(); return;
      case "review_topics": action.list ? this.sayTopics() : await this.reviewWeakTopics(); return;
      case "timer_control": this.widgets.controlTimers(action.command === "stop" ? "pause" : action.command); return;
      case "widgets_clear": if (!["left", "right"].includes(action.target)) { this.closeCards({ typed:true }); return; } { const count=this.widgets.clear(action.target); this.toast(count ? `${count} card${count===1?"":"s"} closed.` : "No cards are open.", "local"); return; }
      case "widgets_minimize": { const count=this.widgets.minimizeAll(); this.toast(count ? `${count} card${count===1?"":"s"} collapsed.` : "No open cards to collapse.", "local"); return; }
      case "widgets_restore": { const count=this.widgets.restoreType("__all__"); this.toast(count ? `${count} card${count===1?"":"s"} opened.` : "No collapsed cards to open.", "local"); return; }
      case "widgets_move": { const count=this.widgets.moveAll(action.side); const total=this.widgets.widgets.size; this.toast(count ? `${count} card${count===1?"":"s"} moved ${action.side}.` : total ? `Cards are already on the ${action.side}.` : "No cards are open.", "local"); return; }
      case "widgets_resize": { let count=0; for(const record of this.widgets.widgets.values())if(this.widgets.resizeWidget(record.id,action.size))count++; this.toast(count?`${count} card${count===1?"":"s"} resized.`:"Cards are already that size.","local"); return; }
      case "multi_action": {
        const actions=Array.isArray(action.actions)?action.actions.slice(0,4):[];
        for(const child of actions)await this.executeLocalSwitch(child,original);
        this.toast(`${actions.length} thing${actions.length===1?"":"s"} done.`,"local");
        return;
      }
      case "widget_close_type": { if(this.screens.current && this.screens.current===action.widgetType){this.screens.close();return;} const count=this.widgets.closeType(action.widgetType, action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} closed.`,"local"); return; }
      case "widget_pin_type": { const count=this.widgets.pinType(action.widgetType, true, action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} pinned.`,"local"); return; }
      case "widget_unpin_type": { const count=this.widgets.pinType(action.widgetType, false, action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} unpinned.`,"local"); return; }
      case "widget_minimize_type": { const count=this.widgets.minimizeType(action.widgetType, true, action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} collapsed.`,"local"); return; }
      case "widget_restore_type": { const count=this.widgets.restoreType(action.widgetType, action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} opened.`,"local"); return; }
      case "widget_move_type": this.widgets.moveType(action.widgetType, action.side, action.widgetId); return;
      case "widget_resize_type": { const count=this.widgets.resizeType(action.widgetType,action.size,action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} resized ${action.size}.`,"local"); return; }
      case "widget_reorder_type": { const count=this.widgets.reorderType(action.widgetType,action.direction,action.widgetId); if(count)this.toast(`${count} card${count===1?"":"s"} moved ${action.direction}.`,"local"); return; }
      case "widget_focus_type": { const match=this.widgets.findMatches(action.widgetType,action.widgetId)[0]; if(match){this.widgets.bringForward(match.id);} return; }
      case "stats_open": await this.openStats(); return;
      case "derivative_concept": this.renderDerivativeConcept(); return;
      case "file_teach": await this.renderFileTeach(action.fileId, action.focusTopic); return;
      case "file_diagnostic_quiz": await this.renderFileDiagnosticQuiz("diagnostic", action.fileId); return;
      case "file_quiz": if (this.askQuizTopic(action)) return; await this.renderFileDiagnosticQuiz("hard", action.fileId, action.scope); return;
      case "file_quiz_next": this.focusNextFileQuizQuestion(action.fileId); return;
      case "file_query": this.renderFileGroundedAnswer(action.fileId, action.query, action.scope, action.mode); return;
      case "file_plan": this.renderFileStudyPlanWidget(action.fileId); return;
      case "file_perfection_selector": this.renderFileMasterySelector(action.fileId); return;
      case "export": this.exportSession(); return;
      case "clear_chat": this.clearChat(false); return;
      case "clear_all": this.clearChat(true); return;
      case "layout": this.setLayout(action.layout); return;
      default: console.warn("Unhandled local action", action); this.renderSystemMessage("AATA understood that, but cannot do it yet.");
    }
  }

  recordActionEvidence(evidence = {}) {
    const payload = {
      actionKind: evidence.actionKind || "",
      widgetType: evidence.widgetType || "",
      widgetId: evidence.widgetId || "",
      success: evidence.success !== false,
      error: evidence.error || "",
      timestamp: Date.now(),
      originalInput: evidence.originalInput || ""
    };
    this.lastActionEvidence = payload;
    this.recordContextEvent("action_evidence", payload);
    if (this.lastRouteAudit) this.lastRouteAudit.actionEvidence = payload;
    this.routeAuditLog.unshift({ id: uid("audit"), type: "action_evidence", actionKind: payload.actionKind, actionEvidence: payload, createdAt: payload.timestamp });
    this.routeAuditLog = this.routeAuditLog.slice(0, 40);
    this.sci?.recordOutcome?.(this.pendingRoute || this.lastRouteAudit?.route || {}, payload);
    return payload;
  }

  updateRouteContext(input, route) {
    if (!route || route.type === "empty") return;
    const category = route.category || route.intent?.category || route.type || "";
    const keepContext = category.startsWith("web.") || category.startsWith("query.") || category.startsWith("study.") || route.type === "live_data.required" || route.routeTarget === "WEB_REQUEST" || route.routeTarget === "WEATHER_REQUEST" || route.routeTarget === "SAGE_RESPONSE" || route.routeTarget === "VERA_RESPONSE" || route.intent?.subtype === "academic_resource";
    if (!keepContext) { this.lastRouteContext = null; return; }
    const query = route.cleanedInput || route.action?.query || route.intent?.params?.query || input;
    if (!query) return;
    this.lastRouteContext = {
      query,
      category,
      routeTarget: route.routeTarget || "",
      type: route.type || "",
      label: route.label || "",
      domain: route.intent?.params?.domain || "",
      conversationId: this.conversationId,
      sequence: this.interactionSequence,
      createdAt: Date.now()
    };
  }

  recordRouteAudit(input, route) {
    const audit = {
      id: uid("audit"),
      input: String(input || "").slice(0, 500),
      route: route?.routeMetadata || null,
      type: route?.type || "",
      category: route?.category || "",
      routeTarget: route?.routeTarget || "",
      actionKind: route?.action?.kind || "",
      confidence: Number(route?.confidence || 0),
      label: route?.label || "",
      createdAt: Date.now()
    };
    this.lastRouteAudit = audit;
    this.routeAuditLog.unshift(audit);
    this.routeAuditLog = this.routeAuditLog.slice(0, 40);
    return audit;
  }

  // Router check. The backend routes the same input from the same state and
  // reports whether it agrees; the result lands on the audit entry and nowhere else. Never
  // awaited, never acted on, so a slow or offline backend cannot change what the user sees.
  shadowRoute(input, state, route, audit) {
    this.shadowParity = this.shadowParity || { checked: 0, matched: 0, differed: 0, failed: 0 };
    return runRouteShadow(AATA_AI, input, state, route, audit, this.shadowParity);
  }

  recordContextEvent(eventType, payload = {}) {
    const entry = {
      id: uid("ctx"),
      eventType: String(eventType || "event"),
      payload: sanitizeJournalPayload(payload),
      timestamp: Date.now(),
      createdAt: nowIso()
    };
    this.contextJournal.push(entry);
    this.contextJournal = this.contextJournal.slice(-60);
    return entry;
  }

  getContextJournalPayload(route = null) {
    const entries = (this.contextJournal || []).slice(-14);
    return {
      summary: entries.map(formatJournalEntry).filter(Boolean).join(" | "),
      entries,
      widgetContext: this.widgets?.getContextSnapshot?.() || null,
      recentActionEvidence: this.lastActionEvidence,
      lastRoute: this.lastRouteAudit || null,
      currentRoute: route?.routeMetadata || null
    };
  }

  openCalendarView(view = "") {
    if (this.screens.current !== "calendar" || view === "today") this.calendar.data.selectedDate = dateKey(new Date());
    if (view === "tomorrow") this.calendar.data.selectedDate = dateKey(new Date(Date.now()+86400000));
    if (view === "week" || view === "month") this.calendar.data.view = view;
    this.screens.open("calendar");
    if (view) this.saveCalendar();
  }

  async addCalendarEvent(text, eventType=null, day=null, clock=null) {
    const span = day ? null : daySpan(text), preview = span ? { title:span.title, date:null } : this.calendar.parseEventText(text, eventType, day);
    if (preview.title && !preview.date) {
      const bad = this.badDate(text), read = parseDateTimeFromText(text), words = span || bad ? `${preview.title}${read.time ? ` at ${formatClock(read.time)}` : ""}` : text;
      this.askDay(bad ? dayProblem(read.errors[0], `is ${preview.title}`) : `Which day is ${preview.title}?`, text, (date, time) => ({ kind:"calendar_add", text:words, eventType, date, time }), { days:span?.days });
      return null;
    }
    if (!preview.valid) {
      this.renderClarification({
        question: preview.errors[0] || "What date and time should AATA use?",
        note: true,
        options: [{ label:"Edit it", prompt:`schedule ${String(text || "").trim()} ` }]
      });
      this.recordContextEvent("calendar_input_rejected", { text, errors:preview.errors });
      return null;
    }
    const change = this.undoPoint();
    const event = this.calendar.addEventFromText(text, eventType, {}, day);
    if (clock) event.time = clock;
    await this.savePlan(change, `Adding ${event.title}`);
    this.recordContextEvent("calendar_event_added", { id: event.id, title: event.title, date: event.date, time: event.time, type: event.type });
    this.report("Calendar", `Added to your calendar: ${event.title}, ${whenWords(event.date, event.time)}.`);
    return event;
  }

  // "move my calc test to thursday" used to become a new event titled "Move my calc test to"
  // beside the real one. This moves the event the learner named - or, when no event has that
  // name, the task - and asks which one when the name matches several.
  async moveCalendarItem(target, when, minutes = newLength(when)) {
    const plan = this.findMove(target, when, minutes);
    if (!plan) return null;
    const { item, isTask, from, date, time } = plan;
    const change = this.undoPoint(), stays = from === date && (!time || time === (isTask ? item.dueTime : item.time));
    if (isTask) {
      item.dueDate = date;
      if (time) item.dueTime = time;
      item.updatedAt = nowIso();
      this.syncTaskEvent(item);
    } else {
      this.splitFromSeries(item);
      item.date = date;
      if (time) item.time = time;
      item.updatedAt = nowIso();
    }
    if (minutes) item[isTask ? "estimatedMinutes" : "durationMinutes"] = minutes;
    this.calendar.data.selectedDate = date;
    await this.savePlan(change, `Moving ${item.title}`);
    this.recordContextEvent("calendar_item_moved", { id: item.id, kind: isTask ? "task" : "event", title: item.title, from, to: date, time });
    if (stays && minutes) this.report("Calendar", `${item.title} is still on ${whenWords(date, isTask ? item.dueTime : item.time)}. It takes ${minuteWords(minutes)} now.`);
    else this.report("Calendar", `Moved ${item.title} from ${formatDate(from) || "no date"} to ${whenWords(date, isTask ? item.dueTime : item.time)}.${minutes ? ` It takes ${minuteWords(minutes)}.` : ""}`);
    return item;
  }

  // The item to move and its new day, or null when AATA had to ask.
  // A new length ("move it to next week, takes 2 hours") stays with the question about the day.
  findMove(target, when, minutes = null) {
    const move = (item, day) => ({ kind:"calendar_move", target:`id:${item.id}`, when:day, ...(minutes ? { minutes } : {}) });
    const reference = String(this.whichItem(target, { verb:"move", action:item => move(item, when) }) || "").replace(/^(?:my|the)\s+/i, "").trim();
    if (!reference) return null;
    // "Move the essay from Friday to Monday" names the essay, not "essay from friday".
    const said = reference.match(/^(.{2,}?)\s+from\s+(.+)$/i);
    if (said && parseDateTimeFromText(said[2]).date) return this.findMove(said[1], when, minutes);
    // "1 day later" counts from the day it is on now.
    const shift = /^(\d+) (day|week)s? (later|earlier)$/.exec(String(when || "").trim());
    const events = resolveEntityReference(this.calendar.data.events, reference, { fields: ["title"], statuses: ["active"] });
    const tasks = events.status === "not_found" ? resolveEntityReference(this.tasks.tasks, reference, { fields: ["title"], statuses: ["active"] }) : null;
    const shared = {
      verb: "move", fields: ["title"], statuses: ["active"],
      describe: item => `${item.title} · ${formatDate(item.date || item.dueDate) || "no date"}`,
      promptFor: item => shift ? `push id:${item.id} ${shift[3] === "later" ? "back" : "up"} ${shift[1]} ${shift[2]}s` : `move id:${item.id} to ${when}`,
      fallbackOptions: [{ label: "Open calendar", prompt: "open calendar" }, { label: "Show my tasks", prompt: "show my tasks" }]
    };
    const found = tasks && tasks.status !== "not_found"
      ? this.resolveMutationTarget("task_move", reference, this.tasks.tasks, { ...shared, noun: "task" })
      : this.resolveMutationTarget("calendar_move", reference, this.calendar.data.events, { ...shared, noun: "event or task" });
    if (!found) return null;
    // A task with a date also sits on the calendar. The task is what moves, and its calendar entry follows.
    const task = this.tasks.tasks.find(entry => entry.id === (found.taskId || found.id) && entry.status !== "deleted");
    const item = task || found, isTask = Boolean(task), from = isTask ? item.dueDate : item.date;
    const parsed = shift ? { errors:[], explicitDate:true } : parseDateTimeFromText(when, { defaultToNext: true });
    if ((parsed.errors || []).length || shift && !from || !shift && !parsed.date && !(parsed.time && from && !parsed.vague)) {
      this.askDay(parsed.errors[0] || (shift ? `${item.title} has no date yet. Which day should it be on?` : `Which day should ${item.title} move to?`), when, (day, time) => move(item, time ? `${day} at ${formatClock(time)}` : day));
      return null;
    }
    const days = shift ? Number(shift[1]) * (shift[2] === "week" ? 7 : 1) * (shift[3] === "later" ? 1 : -1) : 0;
    const shifted = days && new Date(`${from}T12:00:00`);
    if (days) shifted.setDate(shifted.getDate() + days);
    return { item, isTask, from, date:days ? dateKey(shifted) : parsed.date || from, time:parsed.time || null };
  }

  // ---- Which item, which day, yes or no
  // The items the last message was about. "It" can only mean these, never something older.
  noteItems(ids = []) { this.lastItems = { turn:this.interactionSequence, ids:[...new Set(ids)].slice(0, 12) }; }

  planItem(id) { return this.tasks.tasks.find(item => item.id === id) || this.calendar.data.events.find(item => item.id === id) || null; }

  recentItems(statuses = null, tasksOnly = false) {
    if (!this.lastItems || !(this.lastItems.turn >= this.interactionSequence - 1)) return [];
    return this.lastItems.ids.map(id => this.planItem(id)).filter(item => item && (!statuses || statuses.includes(item.status)) && (!tasksOnly || this.tasks.tasks.includes(item)));
  }

  // Turns "it" into the one item it means. When that is not clear, AATA asks once and this returns "".
  whichItem(text, { verb = "change", statuses = ["active"], tasksOnly = false, action, none = "There is nothing like that on your list." } = {}) {
    if (!/^(?:it|them)$/i.test(String(text || "").trim())) return text;
    const known = this.recentItems(statuses, tasksOnly), count = [...this.tasks.tasks, ...(tasksOnly ? [] : this.calendar.data.events.filter(event => !event.taskId))].filter(item => statuses.includes(item.status)).length;
    // "Both" and "them" are never just the one item AATA happens to know about.
    const recent = known.length === 1 && count > 1 && /^them$/i.test(String(text).trim()) ? [] : known;
    if (recent.length === 1) return `id:${recent[0].id}`;
    const today = dateKey(new Date()), day = item => item.dueDate || item.date || "";
    const open = recent.length ? recent : [...this.tasks.tasks, ...(tasksOnly ? [] : this.calendar.data.events.filter(event => !event.taskId && event.date >= today))]
      .filter(item => statuses.includes(item.status)).sort((a, b) => (day(a) || "9").localeCompare(day(b) || "9"));
    if (!open.length) { this.report("Tasks", none); return ""; }
    const shown = open.slice(0, 6), numbers = { first:0, "1":0, second:1, "2":1, third:2, "3":2, last:shown.length - 1 };
    this.renderClarification({
      question:`Which one should AATA ${verb}?`, original:"",
      options:shown.map(item => ({ label:day(item) ? `${item.title}, ${formatDate(day(item))}` : item.title, action:action(item) })),
      fill:input => {
        const number = /^(?:the )?(first|second|third|last|[123])(?: one)?[.!]*$/i.exec(input)?.[1];
        const item = number ? shown[numbers[number.toLowerCase()]] : resolveEntityReference(open, plainWords(input).replace(/\s+one[.!]*$|[.!]+$/i, ""), { fields:["title"] }).match;
        return item ? action(item) : null;
      }
    });
    return "";
  }

  // "I finished both" after two separate messages means the last two items. AATA names them and asks.
  askBoth(text, kind, statuses) {
    if (!/^them$/i.test(String(text || "").trim()) || this.recentItems(statuses).length > 1) return false;
    const pair = (this.touched || []).map(id => this.planItem(id)).filter(item => item && statuses.includes(item.status)).slice(0, 2).reverse();
    if (pair.length < 2) return false;
    const names = pair.map(item => item.title);
    this.renderClarification({
      question:kind === "task_done" ? `Mark ${names.join(" and ")} done?` : `Delete ${names.join(" and ")}?`, original:"",
      options:[{ label:"Yes, both", action:{ kind, text:"them", ids:pair.map(item => item.id) } }, ...pair.map(item => ({ label:`Only ${item.title}`, action:kind === "task_done" ? { kind, text:`id:${item.id}` } : this.removeAction(item) }))]
    });
    return true;
  }

  // "When is my chem test?" The AI cannot see the list or the calendar here, so AATA looks it up itself.
  sayWhen(name, clock = false) {
    const items = [...this.tasks.tasks, ...this.calendar.data.events.filter(event => !event.taskId)], today = dateKey(new Date()), day = item => item.dueDate || item.date || "";
    const find = statuses => { const found = resolveEntityReference(items, name, { fields:["title"], statuses }); return found.match ? [found.match] : found.candidates; };
    const found = find(["active"]).length ? find(["active"]) : find(["completed"]);
    if (!found.length) { this.report("Calendar", `Nothing called "${name}" is on your list or in your calendar. Type it with its day, like "${name} Friday", and AATA keeps it.`); return; }
    // The next one of a weekly thing, and nothing that is over while something is still to come.
    const coming = found.filter(item => !day(item) || day(item) >= today), sorted = (coming.length ? coming : found).sort((a, b) => (day(a) || "9").localeCompare(day(b) || "9"));
    const shown = sorted.filter((item, index) => sorted.findIndex(other => other.title === item.title) === index).slice(0, 5);
    this.noteItems(shown.map(item => item.id));
    this.report("Calendar", shown.map(item => {
      const time = item.dueTime || item.time;
      if (!day(item)) return `${item.title} has no date yet.`;
      if (item.status === "completed") return `${item.title} is done. It was ${whenWords(day(item), time)}.`;
      return `${item.title}${day(item) < today ? " was" : ""}: ${whenWords(day(item), time)}${day(item) === today ? ", today" : ""}.${clock && !time ? " No time is saved." : ""}`.replace(" was:", " was");
    }).join("\n"));
  }

  // "Quiz me on world war 2" while a file about something else is open.
  askQuizTopic(action = {}) {
    const file = this.getActiveFile(action.fileId), topic = !action.sure && (!action.scope || action.scope.topic && scopeFileForStudy(this.getActiveFile(action.fileId) || {}, action.scope).scopeNotFound) && String(action.text || "").match(/\b(?:quiz|test) me (?:on|about|over|for) (?:the |my )?(.{3,80}?)(?: please)?[?.!]*$/i)?.[1];
    if (!topic || !file?.canTeach || /\b(?:this|that|it|these|file|pdf|notes?|document|packet|reading|handout|page|chapter|section|weak|everything|all)\b/i.test(topic)) return false;
    const words = topic.toLowerCase().match(/[a-z0-9]{2,}/g)?.filter(word => !["and", "the", "for", "about", "of", "in", "on", "to"].includes(word)) || [];
    const text = `${file.fileName} ${studyPassages(file).map(item => item.text).join(" ")}`.toLowerCase(), has = words.filter(word => new RegExp(`\\b${escapeRegex(word.length > 4 ? word.replace(/(?:es|s)$/, "") : word)}`).test(text));
    if (!words.length || has.length >= Math.ceil(words.length / 2)) return false;
    this.renderClarification({
      question:`Your open file is ${file.fileName}. Quiz you on that, or add notes about ${topic}?`, original:"",
      options:[{ label:`Quiz me on ${truncateText(file.fileName, 28)}`, action:{ ...action, scope:null, sure:true } }, { label:"Add notes", action:{ kind:"file_upload", text:"quiz" } }]
    });
    return true;
  }

  // Asks for the day instead of making one up. The answer does the job at once.
  askDay(question, text, action, { noDate = false, days = null } = {}) {
    const today = dateKey(new Date()), tomorrow = dateKey(new Date(new Date().setHours(36, 0, 0, 0)));
    const choices = days?.length ? days : dayChoices(parseDateTimeFromText(text).vague), weekday = key => new Date(`${key}T12:00:00`).getDay();
    const name = key => key === today ? "Today" : key === tomorrow ? "Tomorrow" : formatDate(key);
    this.renderClarification({
      question, original:"",
      options:[...choices.map(key => ({ label:name(key), action:action(key) })), ...(noDate ? [{ label:"No date", action:action("none") }] : [])],
      fill:input => {
        const day = onlyDay(input);
        // "Friday" after "next week" is the Friday of next week, also in "its due friday at 5".
        const words = plainWords(input).toLowerCase(), plain = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/.test(words) && !/\b(?:next|this|coming|last|week|month|from|before|after|in \d+)\b|\d(?:st|nd|rd|th)\b|\d\/\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d/.test(words);
        const near = day && plain && choices.find(key => weekday(key) === weekday(day.date));
        if (near) return action(near, day.time);
        return day ? action(day.date, day.time) : noDate && /^(?:none|(?:no|without a|skip the) (?:date|day))[.!]*$/i.test(input) ? action("none") : null;
      }
    });
  }

  badDate(text) { return parseDateTimeFromText(text).errors.length > 0; }

  // The answer did not pick anything, so the question stays open instead of being thrown away.
  keepQuestion(input, text) {
    this.interactionSequence += 1;
    this.renderMessage("user", input);
    this.pendingClarification.expiresAt = Date.now() + 2 * 60 * 1000;
    this.renderActionOutput("AATA", "Question", text);
  }

  dropQuestion() {
    this.pendingClarification = null;
    for (const card of this.widgets.findMatches?.("clarification") || []) this.widgets.close(card.id);
    this.updateWidgetCounts?.();
  }

  // A question's button, or the same answer typed. The answer is shown like any other message.
  async answerQuestion(label, action) {
    if (this.busy) { this.sayStillBusy(); return; }
    this.dropQuestion();
    this.interactionSequence += 1;
    this.renderMessage("user", label);
    this.lastInput = label;
    await this.executeLocal({ ...action, idempotencyKey:uid("execution") }, label);
  }

  // "Yes" and "no" press the buttons of the card AATA just showed, and only of that one.
  async answerCard(input) {
    const clear = () => { this.el.chatInput.value = ""; this.resizeInput(); this.updateRoutePreview(); };
    const question = this.pendingClarification, waiting = question?.fill && question.expiresAt >= Date.now();
    const answer = waiting ? question.fill(input) : null;
    if (answer?.prompt) { clear(); this.dropQuestion(); await this.submitPrompt(answer.prompt, { shown:input }); return true; }
    if (answer) { clear(); await this.answerQuestion(input, answer); return true; }
    const card = this.askedCard?.turn === this.interactionSequence ? this.widgets.widgets.get(this.askedCard.id) : null;
    const route = card?.data?.content?.route, kind = route?.action?.kind || "", { yes, no, change } = readAnswer(input, card?.type === "clarification" ? "" : kind);
    if (!card && waiting) {
      // "Yes" and "I don't know" are no day. With one choice, yes is that choice.
      const choices = (question.options || []).filter(option => option.label !== "No date");
      if (yes && choices.length === 1 && choices[0].action) { clear(); await this.answerQuestion(input, choices[0].action); return true; }
      if (yes || /^(?:idk|i (?:don'?t|do not) know(?: yet)?|(?:i'?m )?not sure(?: yet)?|no idea|dunno|unsure|whatever|any(?: day)?|either(?: one)?)[.!]*$/i.test(input.trim())) {
        clear();
        this.keepQuestion(input, choices.length < (question.options || []).length ? `Pick a day, or type one. "No date" keeps it on your list without a day.` : "Pick one of these, or type your answer. To stop, say cancel.");
        return true;
      }
    }
    // A question with only buttons: no closes it, and yes presses the one button there is.
    if (!card && !waiting && question && question.options?.length && !(question.expiresAt < Date.now()) && (yes || no)) {
      clear();
      if (no) { this.interactionSequence += 1; this.renderMessage("user", input); this.dropQuestion(); this.renderActionOutput("AATA", "Question", "Okay, nothing was changed."); }
      else if (question.options.length > 1) this.keepQuestion(input, "Pick one of these, or say no.");
      else if (question.options[0].action) await this.answerQuestion(input, question.options[0].action);
      else { this.dropQuestion(); await this.submitPrompt(question.options[0].prompt, { shown:input }); }
      return true;
    }
    if (!card) {
      // A card from before the last message is not pressed by a late "yes". AATA says which one it is and asks again.
      const old = yes && this.askedCard && this.widgets.widgets.get(this.askedCard.id);
      if (old?.type !== "sci_confirmation") return false;
      clear();
      this.interactionSequence += 1;
      this.renderMessage("user", input);
      this.askedCard = { id:this.askedCard.id, turn:this.interactionSequence };
      const { question:asked, detail, lines } = old.data.content;
      this.renderActionOutput("AATA", "Question", `Do you mean this one? ${[asked, detail, ...(lines || [])].filter(Boolean).join(" ")} Say yes again, or press its button.`);
      return true;
    }
    if (kind === "undo_last" && /^(?:please )?undo\b.{0,20}$/i.test(input.trim())) { clear(); this.interactionSequence += 1; this.renderMessage("user", input); await this.confirmSCIAction(card.id); return true; }
    // "No, Tuesday" and "yes, but at 9am" keep the card's item and change only the day or the time.
    const day = yes || no ? null : onlyDay(change || input, kind === "calendar_move", true), rest = change;
    const one = kind === "plans_add" && route.action.parts?.length === 1;
    if (day && card.type === "sci_confirmation" && (["calendar_move", "calendar_add"].includes(kind) || one)) {
      const { action } = route, date = day.date || (kind === "calendar_move" ? parseDateTimeFromText(action.when).date : one ? this.readPlans(action)[0]?.date : this.calendar.parseEventText(action.text, action.eventType, action.date).date);
      clear(); this.widgets.close(card.id);
      await this.answerQuestion(input, kind === "calendar_move" ? { ...action, when:`${date}${day.time ? ` at ${formatClock(day.time)}` : ""}` } : { ...action, date, time:day.time || action.time });
      return true;
    }
    if (!yes && !no) { if (rest && card.type === "sci_confirmation") this.widgets.close(card.id); return false; }
    clear();
    if (card.type === "clarification") {
      if (yes) await this.widgets.clarificationAction(card.id, 0);
      else { this.interactionSequence += 1; this.renderMessage("user", input); this.dropQuestion(); this.renderActionOutput("AATA", "Question", "Okay, nothing was changed."); }
      return true;
    }
    if (card.type === "web_required" && yes) { await this.widgets.enableWebRetry(card.id); return true; }
    this.interactionSequence += 1;
    this.renderMessage("user", input);
    this.lastInput = card.data?.content?.original || input;
    if (card.type === "sci_confirmation") { if (yes) await this.confirmSCIAction(card.id); else this.dismissSCIAction(card.id); }
    else if (card.type === "memory_candidate") {
      await this.widgets.memoryCandidateAction(yes ? "accept" : "dismiss", card.data.content.candidate?.id, card.id);
      if (no) this.renderActionOutput("AATA", "Memory", "Okay, not saved.");
    } else { this.widgets.close(card.id); this.renderActionOutput("AATA", "Web", "Okay, AATA did not go online."); }
    return true;
  }

  // Cancelling keeps the event, marked cancelled, rather than deleting it: a mistaken cancel
  // is one edit to undo, and the calendar only ever shows active events.
  async cancelCalendarEvent(target) {
    const text = this.whichItem(target, { verb:"cancel", action:item => this.removeAction(item) });
    if (!text) return null;
    if (this.removalKind("calendar_cancel", text) === "task_delete") return this.deleteTask(text);
    const event = this.eventToCancel(text);
    if (!event) return null;
    const change = this.undoPoint(), task = this.tasks.tasks.find(entry => entry.id === event.taskId);
    event.status = "cancelled";
    event.cancelledAt = nowIso();
    event.updatedAt = nowIso();
    if (task) this.setTaskStatus(task, "deleted");
    await this.savePlan(change, `Cancelling ${event.title}`);
    this.recordContextEvent("calendar_event_cancelled", { id: event.id, title: event.title, date: event.date });
    this.report("Calendar", `Cancelled ${event.title} on ${formatDate(event.date)}.`);
    return event;
  }

  eventToCancel(target) {
    return this.resolveMutationTarget("calendar_cancel", String(target || "").replace(/^(?:my|the)\s+/i, "").trim(), this.calendar.data.events, {
      noun: "event", verb: "cancel", command: "cancel", fields: ["title"], statuses: ["active"],
      describe: item => `${item.title} · ${whenWords(item.date, item.time)}`,
      fallbackOptions: [{ label: "Open calendar", prompt: "open calendar" }]
    });
  }

  removeAction(item) { return this.tasks.tasks.includes(item) ? { kind:"task_delete", text:`id:${item.id}` } : { kind:"calendar_cancel", target:`id:${item.id}` }; }

  // "Cancel my essay" and "delete the bio test" find the item on the list it is really on.
  removalKind(kind, text) {
    const missing = (list, statuses) => resolveEntityReference(list, String(text || ""), { fields:["title"], statuses }).status === "not_found";
    const noTask = missing(this.tasks.tasks, ["active", "completed"]), noEvent = missing(this.calendar.data.events, ["active"]);
    return kind === "task_delete" ? noTask && !noEvent ? "calendar_cancel" : kind : noEvent && !noTask ? "task_delete" : kind;
  }

  // The A/B cycle lives in the backend (App/school_calendar.py), which is the one place that
  // knows about holidays and no-cycle days like exam days. Asked of a model it was a guess.
  async fetchSchoolPlan(start, end) {
    try {
      const res = await fetch(`${AATA_ENDPOINT}/schedule/plan?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
      if (!res.ok) return { ok: false, notSetUp: res.status === 404, error: `HTTP ${res.status}` };
      return { ok: true, ...(await res.json()) };
    } catch (error) {
      return { ok: false, error: error?.message || "unreachable" };
    }
  }

  async renderAgenda(when = "today") {
    const range = String(when || "today").toLowerCase() === "this week";
    const parsed = parseDateTimeFromText(range ? "today" : when);
    const start = parsed.date || dateKey(new Date());
    const end = range ? dateKey(new Date(new Date(`${start}T12:00:00`).getTime() + 6 * 86400000)) : start;
    const inRange = key => Boolean(key) && key >= start && key <= end;
    const due = (this.tasks.tasks || []).filter(task => task.status === "active" && inRange(task.dueDate));
    // A task with a date also has a calendar event. It is listed once, as a task.
    const events = (this.calendar.data.events || []).filter(event => event.status === "active" && inRange(event.date) && !due.some(task => task.id === event.taskId));
    const plan = await this.fetchSchoolPlan(start, end);
    const lines = [range ? `This week, ${formatDate(start)} to ${formatDate(end)}` : `${when.charAt(0).toUpperCase()}${when.slice(1)}, ${formatDate(start)}`];
    if (!plan.ok) { if (!plan.notSetUp) lines.push("School days: AATA could not check them."); }
    else if (!range) {
      const day = (plan.schoolDays || []).find(entry => entry.date === start);
      // Exam days and similar special schedules are school days that carry no letter.
      lines.push(!day ? "School: no school this day" : day.cycleLetter ? `School: ${day.cycleLetter} day` : "School: special schedule, no A or B day");
    }
    const deadlines = plan.ok ? plan.deadlines || [] : [];
    const listed = [
      ...events.map(event => [event.date, event.time, `${event.title}${event.time ? ` at ${formatClock(event.time)}` : ""}`]),
      ...due.map(task => [task.dueDate, task.dueTime, `${task.title} is due${task.dueTime ? ` at ${formatClock(task.dueTime)}` : ""}`]),
    // A week-numbered syllabus line carries an "inferred" warning; say so rather than
    // presenting a guessed date with the same weight as a stated one.
      ...deadlines.map(item => [item.date, "", `${[item.course, item.title].filter(Boolean).join(" - ")} is due${(item.warnings || []).length ? " (AATA worked out this date, so check it)" : ""}`])
    ].sort((a, b) => `${a[0]} ${a[1] || ""}`.localeCompare(`${b[0]} ${b[1] || ""}`));
    for (const [date, , words] of listed) lines.push(`${range ? `${formatDate(date)}: ` : ""}${words}`);
    if (!listed.length) lines.push("Nothing planned and nothing due.");
    this.calendar.data.selectedDate = start;
    this.noteItems([...events, ...due].map(item => item.id));
    this.renderActionOutput("LOCAL", "Agenda", lines.join("\n"));
  }

  async renderSchoolDay(when = "today", nextLetter = null) {
    const today = dateKey(new Date());
    if (nextLetter) {
      const end = dateKey(new Date(Date.now() + 30 * 86400000));
      const plan = await this.fetchSchoolPlan(today, end);
      if (!plan.ok) { this.renderActionOutput("LOCAL", "School day", schoolPlanProblem(plan)); return; }
      const days = plan.schoolDays || [];
      const next = days.find(entry => entry.date > today && entry.cycleLetter === nextLetter);
      const todayEntry = days.find(entry => entry.date === today);
      const prefix = todayEntry?.cycleLetter === nextLetter ? `Today is ${/^[AEIOU]/.test(nextLetter) ? "an" : "a"} ${nextLetter} day. ` : "";
      this.renderActionOutput("LOCAL", "School day", next ? `${prefix}The next ${nextLetter} day is ${formatDate(next.date)}.` : `${prefix}No ${nextLetter} day in the next 30 days of your school calendar.`);
      return;
    }
    const parsed = parseDateTimeFromText(when);
    const date = parsed.date || today;
    const plan = await this.fetchSchoolPlan(date, date);
    if (!plan.ok) { this.renderActionOutput("LOCAL", "School day", schoolPlanProblem(plan)); return; }
    const entry = (plan.schoolDays || []).find(day => day.date === date);
    const label = String(when || "today");
    const subject = `${label.charAt(0).toUpperCase()}${label.slice(1)} (${formatDate(date)})`;
    this.renderActionOutput("LOCAL", "School day", !entry
      ? `${subject} is not a school day in your school calendar.`
      : entry.cycleLetter
        ? `${subject} is ${/^[AEIOU]/.test(entry.cycleLetter) ? "an" : "a"} ${entry.cycleLetter} day.`
        : `${subject} is a school day with a special schedule, so it is not an A or B day.`);
  }

  async addRecurringRoutine(text) {
    const preview = this.calendar.parseRecurrenceText(text);
    if (!preview.valid) {
      this.renderClarification({ question:preview.errors[0] || "What schedule should this routine use?", original:text, options:[{label:"Edit it",prompt:`${String(text||"").trim()} `}] });
      this.recordContextEvent("calendar_input_rejected", { text, errors:preview.errors, recurrence:true });
      return null;
    }
    const change = this.undoPoint();
    const rule = this.calendar.addRecurrenceFromText(text);
    await this.savePlan(change, `Adding ${rule.title}`);
    this.report("Calendar", `Added to your calendar, repeating: ${rule.title}.`);
    return rule;
  }

  calendarNav(command) {
    this.screens.open("calendar");
    this.screens.calendar.step(command.includes("prev") ? -1 : command === "today" ? 0 : 1);
  }

  // "I am allergic to peanuts and my biology teacher is Ms Rivera" is two memories, each in its own section.
  // One "undo" takes back everything one message saved.
  async createMemory(text) {
    const before = this.memory.data.text, undoBefore = (this.undoList || []).slice(), kept = [];
    for (const fact of splitFacts(text)) {
      const saved = await this.commitMemory(fact, { source: "manual" });
      if (!saved || saved.pendingReview) continue;
      const words = saved.exists ? "Already in memory" : "Saved to memory";
      if (!saved.exists) kept.push(saved.title);
      this.widgets.create({ type:"memory_saved", title:"Memory", content:{ node:{ title:saved.title }, words } });
      this.pushChatLog({ role:"assistant", text:`${words}: ${saved.title}`, ts:Date.now(), look:{ brief:true } });
    }
    const revision = this.memory.data.revision;
    if (kept.length > 1 && typeof before === "string" && revision && this.undoList?.at(-1) !== undoBefore.at(-1)) {
      this.undoList = undoBefore;
      this.keepUndo(`Remembering ${kept.map(title => `"${title}"`).join(" and ")}`, () => this.restoreMemory(before, revision));
    }
  }

  // Asked for by the student: saved at once. Noticed by AATA, or at odds with something already
  // saved: shown first, and saved only after a yes.
  async commitMemory(text, extra = {}) {
    const value = String(text || "").trim().replace(/^(?:remember that|remember|save to memory:?)\s+/i, "");
    if ((extra.source || "manual") !== "manual" && !extra.accepted) {
      return this.proposeMemoryCandidate(value, { source: extra.source || "model", confidence: extra.confidence || "medium" });
    }
    if (!extra.accepted) {
      const same = this.memory.findSameSubject(value);
      const conflicts = same && same.summary.toLowerCase() !== value.toLowerCase() ? [same] : this.memory.findConflicts(value);
      if (conflicts.length) return this.proposeMemoryCandidate(value, { source:"manual", conflicts:conflicts.map(node => ({ id:node.id, title:node.title, summary:node.summary })), replaces:same?.id || "", requiresResolution:true, pendingReview:true });
    }
    const title = value.charAt(0).toUpperCase() + value.slice(1);
    const result = await this.changeMemory(extra.replaces ? { action:"edit", id:extra.replaces, text:title } : { action:"add", text:title });
    if (result.status !== "saved") return null;
    this.recordContextEvent("memory_stored", { title, source:extra.source || "manual" });
    if (extra.accepted) this.report("Memory", `${extra.replaces ? "Updated in memory" : result.result === "exists" ? "Already in memory" : "Saved to memory"}: ${title}`);
    return { title, exists:result.result === "exists" };
  }

  async addNote(text, title = "") {
    const note = String(text || "").trim();
    if (!note) return null;
    const result = await this.changeMemory({ action:"add", text:note.charAt(0).toUpperCase() + note.slice(1), section:"Notes", heading:title });
    if (result.status === "saved") this.report("Memory", `Saved to your notes: ${note}`);
    return result;
  }

  // A plain statement such as "my locker is 214" is offered for memory. Nothing is saved by itself.
  offerToRemember(input) {
    const fact = personalFact(input);
    if (!fact) return;
    const same = value => String(value || "").toLowerCase().replace(/[.!]+$/, "") === fact.toLowerCase();
    if (this.memory.data.nodes.some(node => same(node.summary)) || this.memoryCandidates.some(item => same(item.text))) return;
    const old = this.memory.findSameSubject(fact);
    this.proposeMemoryCandidate(fact.charAt(0).toUpperCase() + fact.slice(1), { source:"chat", conflicts:old ? [{ id:old.id, title:old.title, summary:old.summary }] : [], replaces:old?.id || "" });
  }

  openMemory(filter = "all", selectedId = null, edit = false) {
    this.screens.open("memory", { section:filter === "notes" ? "Notes" : "", id:selectedId || "", edit });
  }

  loadMemoryCandidates() {
    try { return JSON.parse(localStorage.getItem(MEMORY_CANDIDATES_KEY) || "[]"); } catch { return []; }
  }

  saveMemoryCandidates() {
    // Keep every pending candidate, but cap resolved (accepted/dismissed) ones so this
    // persisted array cannot grow without bound — accept/dismiss only flip status, they
    // never remove, and it is reloaded from localStorage every session.
    const list = Array.isArray(this.memoryCandidates) ? this.memoryCandidates : [];
    let resolvedKept = 0;
    const trimmed = list.filter(c => {
      if (c && c.status === "pending") return true;
      resolvedKept += 1;
      return resolvedKept <= 50;
    });
    this.memoryCandidates = trimmed;
    safeStorageSet(MEMORY_CANDIDATES_KEY, JSON.stringify(trimmed));
  }

  proposeMemoryCandidate(text, meta = {}) {
    const value = String(text || "").trim();
    if (!value) { this.toast("There was nothing to save.", "error"); return null; }
    const candidate = { id: uid("memcand"), title: value.slice(0, 72), text: value, summary: meta.summary || value, source: meta.source || "manual", type: meta.type || "note", confidence: meta.confidence || "medium", status: "pending", url: meta.url || null, conflicts:meta.conflicts || [], replaces:meta.replaces || "", requiresResolution:Boolean(meta.requiresResolution), pendingReview:Boolean(meta.pendingReview), createdAt: nowIso() };
    this.memoryCandidates.unshift(candidate);
    this.saveMemoryCandidates();
    const card = this.widgets.create({ type:"memory_candidate", title:"Memory", content:{ candidate } });
    this.askedCard = { id:card?.id, turn:this.interactionSequence };
    this.renderMemoryInbox(false);
    return candidate;
  }

  renderMemoryInbox(openIfEmpty = false) {
    const candidates = (this.memoryCandidates || []).filter(c => c.status === "pending");
    const data = { type:"memory_inbox", title:"Memories to review", content:{ candidates } };
    const existing = this.widgets.findSingleton("memory_inbox");
    if (existing) {
      existing.data = { ...existing.data, ...data, id: existing.id };
      this.widgets.refresh(existing.id);
      if (openIfEmpty) this.widgets.bringForward(existing.id);
    } else if (openIfEmpty) {
      this.widgets.create(data);
    }
  }

  async acceptMemoryCandidate(id) {
    const candidate = this.memoryCandidates.find(c => c.id === id);
    if (!candidate) return;
    const text = candidate.text || candidate.summary || candidate.title;
    await this.checkMemoryFile();
    if (candidate.replaces && !this.memory.data.nodes.some(node => node.id === candidate.replaces)) {
      // The old memory was changed after this card was made. Show what is there now, or save a new one.
      const now = this.memory.findSameSubject(text);
      Object.assign(candidate, { replaces:now?.id || "", conflicts:now ? [{ id:now.id, title:now.title, summary:now.summary }] : [], requiresResolution:Boolean(now) });
      this.saveMemoryCandidates();
      if (now) {
        for (const card of [...this.widgets.widgets.values()]) if (card.type === "memory_candidate" && card.data?.content?.candidate?.id === id) this.widgets.close(card.id);
        this.widgets.create({ type:"memory_candidate", title:"Memory", content:{ candidate } });
        this.renderMemoryInbox(false);
        this.screens.refresh("memory");
        this.report("Memory", `The old memory has changed. It now says: ${now.summary}. Press Replace again to change it.`);
        return;
      }
    }
    const saved = await this.commitMemory(text, { source: candidate.source, accepted: true, replaces: candidate.replaces || "" });
    if (!saved) return;  // Still waiting: it was not written.
    candidate.status = "accepted";
    candidate.acceptedAt = nowIso();
    this.saveMemoryCandidates();
    this.renderMemoryInbox(false);
    this.screens.refresh("memory");
    this.standby?.render();
  }

  dismissMemoryCandidate(id) {
    const candidate = this.memoryCandidates.find(c => c.id === id);
    if (!candidate) return;
    candidate.status = "dismissed";
    candidate.dismissedAt = nowIso();
    this.saveMemoryCandidates();
    this.renderMemoryInbox(false);
    this.screens.refresh("memory");
    this.standby?.render();
    this.toast("Not saved.", "memory");
  }

  modifyMemoryCandidate(id) {
    const candidate = this.memoryCandidates.find(c => c.id === id);
    if (!candidate || !this.el.chatInput) return;
    this.el.chatInput.value = `/remember ${candidate.text || candidate.summary || candidate.title}`;
    this.resizeInput();
    this.updateRoutePreview();
    this.el.chatInput.focus();
  }

  attachFileWorkspaceEvents() {
    document.addEventListener("dragover", e => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      document.body.classList.add("file-drag-active");
    });
    document.addEventListener("dragleave", e => {
      if (!e.relatedTarget) document.body.classList.remove("file-drag-active");
    });
    document.addEventListener("drop", async e => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      document.body.classList.remove("file-drag-active");
      await this.handleFiles(e.dataTransfer.files);
    });
  }

  openFilePicker({ quiz = false } = {}) {
    this.quizAfterUpload = quiz;
    if (!this.fileInput) {
      this.fileInput = document.createElement("input");
      this.fileInput.type = "file";
      this.fileInput.multiple = true;
      this.fileInput.accept = ".pdf,.txt,.md,.csv,.json,.js,.html,.css,.py,.java,.rtf,.png,.jpg,.jpeg,.heic,.webp";
      this.fileInput.addEventListener("change", async () => {
        await this.handleFiles(this.fileInput.files, { quiz:this.quizAfterUpload });
        this.fileInput.value = "";
      });
    }
    this.fileInput.click();
  }

  async handleFiles(fileList, { quiz = false } = {}) {
    const files = [...(fileList || [])];
    if (!files.length) return;
    this.standby?.exit();
    for (const file of files) {
      try {
        if (isScheduleImage(file)) { await this.handleScheduleImage(file); continue; }
        const source = await readFileForWorkspace(file);
        const workspace = this.buildFileWorkspace(file, source.text, source);
        // The same file again keeps its number, its saved questions and what is known about its topics.
        const before = (this.sci.state.activeFiles || []).find(item => item.sourceKey === workspace.sourceKey);
        if (before) Object.assign(workspace, { fileId:before.fileId, quizSets:before.quizSets });
        this.lastRouteContext = null; this.fileAside = null; // "explain this" now means the new file
        this.sci.state.activeFiles = [workspace, ...(this.sci.state.activeFiles || []).filter(f => f.sourceKey !== workspace.sourceKey)].slice(0, 8);
        await this.saveStudyState();
        const workspaceWidget = this.widgets.create({ type:"file_workspace", title:file.name, updateKey:`file_workspace:${workspace.sourceKey}`, content:workspace });
        if (workspaceWidget?.id) this.widgets.bringForward(workspaceWidget.id);
        // The card already shows the summary, so the chat only says what can be done next.
        this.report("File", workspace.canTeach ? `Opened ${workspace.fileName}. ${workspace.notRead ? `${workspace.extractionWarning} ` : ""}Ask about it here, or use the buttons on its card.` : `Opened ${workspace.fileName}, but AATA could not read enough text in it to explain or quiz you.`);
        this.recordContextEvent("file_uploaded", {
          fileId: workspace.fileId,
          fileName: workspace.fileName,
          fileType: workspace.fileType,
          canTeach: workspace.canTeach,
          textWordCount: workspace.textWordCount,
          extractionStatus: workspace.extractionStatus,
          extractionConfidence: workspace.extractionConfidence
        });
        this.updateStatusBar();
        if (quiz && workspace.canTeach) await this.renderFileDiagnosticQuiz("hard", workspace.fileId);
      } catch (error) {
        this.renderErrorCard("FILE_WORKSPACE_FAILED", error.message || `AATA could not read ${file.name}.`, "Use a PDF with text you can select, or a .txt, .md, .csv, .json, .js, .py or .java file.");
      }
    }
  }

  async handleScheduleImage(file) {
    const fileId = uid("schedule");
    const result = await extractScheduleWithBackend(await file.arrayBuffer(), file.name);
    if (!result) {
      this.renderErrorCard("SCHEDULE_EXTRACT_FAILED", "AATA could not read that picture.", "Nothing was added to your calendar. Double-click the Start AATA file again, then upload the picture again.");
      return;
    }
    if (!result.available) {
      this.renderErrorCard("SCHEDULE_OCR_UNAVAILABLE", result.reason || "AATA cannot read pictures on this computer yet.", "Nothing was added to your calendar.");
      return;
    }
    const widget = this.widgets.create({ type:"schedule_review", title:file.name, updateKey:`schedule_review:${fileId}`, content:{ fileId, fileName:file.name, events:result.events, rowCount:result.rowCount } });
    if (widget?.id) this.widgets.bringForward(widget.id);
    this.recordContextEvent("schedule_screenshot_read", { fileId, fileName:file.name, candidateCount:(result.events || []).length, rowCount:result.rowCount });
    this.report("Schedule", (result.events || []).length ? `Found ${result.events.length} class${result.events.length===1?"":"es"} in ${file.name}. Check them before adding.` : `AATA did not find any classes in ${file.name}.`);
    this.updateStatusBar();
  }

  async addClassesToCalendar(candidates) {
    const ok = [], failed = [];
    for (const candidate of candidates) {
      try {
        this.calendar.addClassRecurrence(candidate);
        candidate.status = "added";
        ok.push(candidate);
      } catch {
        failed.push(candidate);
      }
    }
    if (ok.length) {
      await this.saveCalendar();
      this.planChanged();
      this.recordContextEvent("schedule_classes_added", { count: ok.length, titles: ok.map(c => c.title).slice(0, 10) });
    }
    return { ok, failed };
  }

  buildFileWorkspace(file, text, source = {}) {
    const isPdf = Boolean(source.pages?.length) || /\.pdf$/i.test(file.name || "");
    const repeats = pageHeaders((source.pages || []).map(page => page?.text));
    const readable = withoutPageHeaders(normalizeStudyText(text), repeats);
    const quality = analyzeFileTextQuality(readable, source);
    const canTeach = hasMeaningfulFileText(readable, source);
    const isCode = looksLikeCodeFile({ fileName:file.name, text:readable });
    const clean = isPdf && !isCode ? joinWrappedLines(readable) : readable;
    const lines = clean.split(/\n+/).map(x => x.trim()).filter(Boolean);
    const pages = compactFilePages(source.pages).map(page => isCode ? page : { ...page, text:joinWrappedLines(withoutPageHeaders(normalizeStudyText(page.text), repeats)) });
    const chunks = buildFileChunks(clean, 145, pages);
    const notRead = canTeach ? pagesNotRead(source, pages) : "";
    const concepts = canTeach ? citeFileConcepts(extractFileConcepts(clean, lines), chunks) : [];
    const topic = concepts[0]?.term || file.name.replace(/\.[^.]+$/, "");
    const deadlines = extractFileDeadlines(clean);
    const likelyTestPoints = concepts.slice(0, 6).map(c => `Be able to explain ${c.term} and connect it to the file's main argument.`);
    const quiz = !canTeach ? [] : isCode ? buildFileQuiz(concepts, topic) : buildBlankQuestions({ chunks, pages, concepts });
    const studyPlan = buildFileStudyPlan(topic, concepts, deadlines);
    const generatedTasks = [
      `Review ${topic} from ${file.name}`,
      `Quiz yourself on ${concepts.slice(0,3).map(c=>c.term).join(", ") || topic}`,
      `Create active recall notes for ${file.name}`,
      deadlines[0] ? `Prepare ${topic} before ${deadlines[0].label}` : `Schedule a 25 minute ${topic} review block`
    ].map(title => ({ id: uid("filetask"), title, source:"SCI", sciGenerated:true, priority:"medium", estimatedMinutes:25 }));
    const workspace = {
      fileId: uid("file"),
      fileName: file.name,
      fileType: file.type || file.name.split(".").pop() || "text",
      size: file.size,
      sourceKey: `${file.name}:${file.size}:${file.lastModified || 0}`,
      createdAt: nowIso(),
      extractionStatus: canTeach ? (source.status === "limited_pdf_extract" || quality.status === "limited_pdf_extract" ? "limited_pdf_extract" : "ready") : quality.status,
      extractionWarning: [source.warning, notRead && `${notRead} Split the file to use the rest.`].filter(Boolean).join(" "),
      notRead,
      extractionConfidence: canTeach ? (source.confidence || quality.confidence) : "none",
      extractionMethod: source.method || "browser",
      extractionQualityScore: quality.score,
      extractionQualityIssues: quality.issues,
      ocrAvailable: Boolean(source.ocrAvailable),
      ocrRequired: Boolean(source.ocrRequired || !canTeach && ["needs_ocr", "corrupted"].includes(quality.status)),
      recoveryCommand: String(source.recoveryCommand || ""),
      pageCount: Number(source.pageCount || source.pages?.length || 0),
      pages,
      canTeach,
      textWordCount: countWords(clean),
      readMinutes: canTeach ? estimateReadMinutes(clean) : 0,
      textPreview: canTeach ? clean.slice(0, 5000) : "",
      summary: canTeach ? summarizeFileText(clean, chunks) : "AATA could not extract readable, trustworthy text to teach or quiz from this file yet.",
      concepts,
      deadlines,
      likelyTestPoints,
      studyPlan,
      quiz,
      activeRecall: concepts.slice(0, 4).map(c => `Explain ${c.term} without looking at the file.`),
      chunks,
      weakTopicFlags: this.findWeakTopicFlags(concepts, file.name),
      generatedTasks,
      tasksGenerated: false
    };
    return workspace;
  }

  findWeakTopicFlags(concepts, fileName = "") {
    const weak = this.sci.state.weakTopics || [];
    const now = Date.now();
    return concepts.filter(c => weak.some(w => {
      const fileMatch = !w.fileName || String(w.fileName).toLowerCase() === String(fileName).toLowerCase();
      const needsReview = Number(w.recallScore ?? w.score ?? 1) < 0.72 || Number(w.nextReviewAt || Infinity) <= now;
      return fileMatch && needsReview && conceptMatchesWeakTopic(c.term, w.topic || w.title);
    })).map(c => c.term);
  }

  getActiveFile(fileId = null) {
    const files = this.sci.state?.activeFiles || [];
    if (fileId) return files.find(f => f.fileId === fileId) || null;
    return files[0] || null;
  }

  async addFileWorkspaceTask(fileId, taskId) {
    const file = (this.sci.state.activeFiles || []).find(f => f.fileId === fileId);
    const task = file?.generatedTasks?.find(t => t.id === taskId);
    if (!file || !task) return;
    if (task.status === "accepted") { this.toast("That task is already on your list.", "local"); return; }
    await this.addTask(task.title, { source:"SCI", sciGenerated:true, fileId, estimatedMinutes:task.estimatedMinutes || 25 });
    task.status = "accepted";
    file.tasksGenerated = file.generatedTasks.every(t => t.status === "accepted");
    await this.saveStudyState();
    this.refreshWidgetsOfType("file_workspace");
  }

  renderSCIDashboard(open = true) {
    const decision = this.sci.decide(SCI_TRIGGERS.STANDBY_TICK);
    const snapshot = this.sci.snapshot();
    const rankedTasks = this.getRankedTasks().slice(0, 5);
    const data = { type:"sci_dashboard", title:"Study overview", content:{ decision, snapshot, rankedTasks, memoryCandidates:(this.memoryCandidates||[]).filter(c=>c.status==="pending").length } };
    const existing = this.widgets.findSingleton("sci_dashboard");
    if (existing) {
      existing.data = { ...existing.data, ...data, id: existing.id };
      this.widgets.refresh(existing.id);
      if (open) this.widgets.bringForward(existing.id);
    } else if (open) {
      this.widgets.create(data);
    }
  }

  getRankedTasks() {
    return [...(this.tasks.tasks || [])]
      .filter(t => t.status === "active")
      .map(t => ({ ...t, intelligenceScore: computeTaskScore(t) }))
      .sort((a,b) => b.intelligenceScore - a.intelligenceScore);
  }

  resolveMutationTarget(kind, text, items, options = {}) {
    const resolution = options.resolver
      ? options.resolver(text)
      : resolveEntityReference(items, text, { fields:options.fields || ["title"], statuses:options.statuses });
    if (resolution.status === "resolved") {
      const own = this.tasks.tasks.find(task => task.id === resolution.match.taskId) || this.planItem(resolution.match.id);
      if (own) this.noteItems([own.id]);
      return resolution.match;
    }
    const noun = options.noun || "item";
    if (resolution.status === "ambiguous") {
      const command = options.command || kind.replace(/_/g, " ");
      this.renderClarification({
        question:`Which ${noun} should AATA ${options.verb || "change"}?`,
        original:"",
        options:resolution.candidates.slice(0,6).map(item=>({ label:options.describe ? options.describe(item) : (item.title || item.id), prompt:options.promptFor ? options.promptFor(item) : `${command} id:${item.id}` })),
        // "The Friday one" or more of its name. Any other message is a new message.
        fill:input=>{
          const day=onlyDay(input.replace(/^the\s+|\s+one\b/gi,"")), hits=day?.date ? resolution.candidates.filter(item=>(item.dueDate || item.date)===day.date) : [resolveEntityReference(resolution.candidates,plainWords(input).replace(/\s+one[.!]*$|[.!]+$/i,""),{ fields:options.fields || ["title"] }).match].filter(Boolean);
          return hits.length===1 ? { prompt:options.promptFor ? options.promptFor(hits[0]) : `${command} id:${hits[0].id}` } : null;
        }
      });
    } else {
      this.renderClarification({
        question:resolution.status === "missing" ? `Which ${noun} should AATA ${options.verb || "change"}?` : `AATA could not find ${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun} like that.`,
        note:true,
        options:options.fallbackOptions || []
      });
    }
    this.recordContextEvent("entity_resolution_failed", { kind, query:text, status:resolution.status, candidateIds:resolution.candidates.map(item=>item.id) });
    return null;
  }

  findMemory(text) {
    return this.resolveMutationTarget("memory_delete",text,this.memory.data.nodes,{ noun:"memory",verb:"delete",command:"delete memory",resolver:value=>this.memory.resolveByTitle(value),fallbackOptions:[{label:"Open memory",prompt:"open memory"}] });
  }

  async deleteMemory(text) {
    const node=this.findMemory(text);
    if(!node)return null;
    const result=await this.changeMemory({ action:"remove", id:node.id });
    if(result.status!=="saved")return null;
    this.report("Memory", `Removed from memory: ${node.title}`);
    return node;
  }

  async archiveMemory(text) {
    const node=this.resolveMutationTarget("memory_archive",text,this.memory.data.nodes,{ noun:"memory",verb:"archive",command:"archive memory",resolver:value=>this.memory.resolveByTitle(value),fallbackOptions:[{label:"Open memory",prompt:"open memory"}] });
    if(!node)return null;
    if((await this.changeMemory({ action:"archive", id:node.id })).status!=="saved")return null;
    this.report("Memory", `Archived: ${node.title}`);
    return node;
  }

  async editMemory(text) {
    const node=this.resolveMutationTarget("memory_edit",text,this.memory.data.nodes,{ noun:"memory",verb:"edit",command:"edit memory",resolver:value=>this.memory.resolveByTitle(value),fallbackOptions:[{label:"Open memory",prompt:"open memory"}] });
    if(!node)return null;
    this.openMemory("all",node.id,true);
    return node;
  }

  // Reads the task out of the student's words. A day or a clock time makes it dated. When the words
  // leave the day open ("next week"), `ask` is true: a day is never made up. `extra.date` answers it.
  readTask(text, extra = {}) {
    // "Takes 40 min" is the task's length and not part of its name. A question about the day keeps both.
    const { text:named, minutes }=takeLength(String(text||"").trim()), cleanText=named.trim(), withLength=title=>minutes ? `${title}, takes ${minutes} min` : title;
    // "Essay due Friday or Monday" names two days, so AATA asks which one.
    const span=extra.date ? null : daySpan(cleanText);
    if(span)return { ask:true, title:span.title, text:withLength(span.title), days:span.days };
    const when=parseDateTimeFromText(cleanText), now=new Date();
    const given=extra.date && extra.date!=="none" ? extra.date : null;
    // "Call mom at 5pm" is today while 5pm is still to come.
    const today=!when.date && !when.vague && when.clock && when.time > `${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}` ? dateKey(now) : null;
    const date=given || (extra.date==="none" ? null : when.date || today);
    const parsed=this.calendar.parseEventText(cleanText, "assignment", date || "none");
    // A day that does not exist: the task is kept in the question, and the answer replaces the day.
    if(!extra.date && when.errors.length)return /date|which day/i.test(when.errors[0]) && parsed.title ? { ask:true, title:parsed.title, text:withLength(parsed.title), error:when.errors[0], problem:dayProblem(when.errors[0], `is ${parsed.title} due`) } : { error:when.errors[0] };
    const open=!extra.date && !date && Boolean(when.vague || when.clock || extra.askDay);
    if((date || open || extra.date) && !parsed.title)return { error:"What should the task say?" };
    if(open)return { ask:true, title:parsed.title };
    const plain=plainWords(cleanText), title=date || extra.date ? parsed.title : plain.charAt(0).toUpperCase()+plain.slice(1);
    const time=date ? extra.time || when.time : null;
    return { task:{ id:uid("task"), title, status:"active", priority:extra.priority || inferTaskPriority(cleanText), dueDate:date, dueTime:time, completedAt:null, calendarEventId:null, memoryNodeId:null, focusSessionId:null, tags:extra.tags || [], source:extra.source || "USER", sciGenerated:Boolean(extra.sciGenerated), fileId:extra.fileId || null, estimatedMinutes:Number(extra.estimatedMinutes || minutes || inferTaskMinutes(cleanText)), createdAt:nowIso(), updatedAt:nowIso() }, takes:minutes ? minuteWords(minutes) : "" };
  }

  keepTask(task) {
    this.tasks.tasks.push(task);
    this.syncTaskEvent(task);
    this.recordContextEvent("task_added", { id: task.id, title: task.title, dueDate: task.dueDate, dueTime: task.dueTime, priority: task.priority, fileId: task.fileId });
  }

  // A dated task also sits on the calendar. This keeps the two the same after any change.
  syncTaskEvent(task) {
    let event=this.calendar.data.events.find(item=>item.id===task.calendarEventId || item.taskId===task.id);
    if(!event && task.dueDate && task.status!=="deleted"){
      event={ id:uid("event"), title:task.title, type:"assignment", durationMinutes:null, status:"active", completed:false, source:"task", taskId:task.id, createdAt:nowIso(), archivedAt:null };
      this.calendar.data.events.push(event);
      task.calendarEventId=event.id;
    }
    if(!event)return;
    const done=task.status==="completed";
    Object.assign(event,{ title:task.title, date:task.dueDate || event.date, time:task.dueTime || null, completed:done, completedAt:done?task.completedAt:null, status:task.status==="deleted" || !task.dueDate ? "cancelled" : done ? "completed" : "active", updatedAt:nowIso() });
  }

  // Changing one day of a weekly event must not bring the old one back when the weeks are filled in.
  splitFromSeries(event) {
    if(!event?.generatedFromRuleId)return;
    this.calendar.data.events.push({ ...event, id:uid("event"), status:"cancelled", cancelledAt:nowIso() });
    event.generatedFromRuleId=null;
  }

  // With a point from undoPoint(), this change can be taken back. Returns the function that does it.
  async savePlan(change = null, label = "") {
    const undo = change ? this.keepUndo(label, change(ids => { this.noteItems(ids); this.touched = [...ids.slice().reverse(), ...(this.touched || []).filter(id => !ids.includes(id))].slice(0, 12); })) : null;
    await this.saveTasks(); await this.saveCalendar(); this.planChanged();
    return undo;
  }

  // Everything on screen that lists tasks or events.
  planChanged() {
    for(const list of document.querySelectorAll("[data-task-list]"))list.innerHTML=this.widgets.taskListHtml(list.dataset.taskList);
    this.refreshWidgetsOfType("task_added");
    // An open day plan follows the tasks and events it was made from.
    for(const record of this.widgets.findMatches("strict_plan")){
      const plan=buildDayPlan({ tasks:this.getRankedTasks(), calendar:this.calendar.data, tomorrow:/tomorrow/i.test(record.data.title) });
      Object.assign(record.data,{ title:plan.title, content:plan });
      this.widgets.refresh(record.id);
    }
    this.screens?.refresh("calendar");
    this.standby?.render();
    this.renderActiveContextStrip();
  }

  // Remembers how every task and event looks now. Called again after a change, it returns an undo
  // that puts back only what that change touched, so work done in between is kept.
  undoPoint() {
    const lists=()=>[this.tasks.tasks, this.calendar.data.events, this.calendar.data.recurrenceRules ||= []];
    const look=()=>lists().map(list=>new Map(list.map(item=>[item.id,JSON.stringify(item)])));
    const before=look();
    return (note=null)=>{
      const changed=look().map((now,index)=>[...now].filter(([id,text])=>before[index].get(id)!==text).map(([id])=>[id,before[index].get(id)]));
      // What "it" means next: the tasks, and events that are not just a task's place on the calendar.
      const about=()=>[...changed[0], ...changed[1]].map(([id])=>this.planItem(id)).filter(item=>item && !item.taskId && !item.generatedFromRuleId).map(item=>item.id);
      if(about().length)note?.(about());
      return async()=>{
        const added=new Set(changed[2].filter(([,old])=>!old).map(([id])=>id));
        lists().forEach((list,index)=>{
          for(const [id,old] of changed[index]){
            const at=list.findIndex(item=>item.id===id);
            if(!old){ if(at>=0)list.splice(at,1); }
            else if(at>=0)list[at]=JSON.parse(old); else list.push(JSON.parse(old));
          }
          // Weeks filled in from a repeating event that is taken back go with it.
          if(index===1 && added.size)for(let at=list.length-1;at>=0;at--)if(added.has(list[at].generatedFromRuleId))list.splice(at,1);
        });
        this.noteItems(about());
        await this.savePlan();
        return true;
      };
    };
  }

  keepUndo(label, run) {
    const entry={ label, turn:this.interactionSequence, run:async()=>{ this.undoList=this.undoList.filter(item=>item!==entry); return run(); } };
    this.undoList=[...(this.undoList || []), entry].slice(-20);
    return entry.run;
  }

  // Undo after a message that changed nothing would take back something older, so it asks first.
  async undoLast(sure = false) {
    const last=(this.undoList || []).at(-1), turn=this.interactionSequence;
    if(!last){ this.report("Undo","There is nothing to undo. AATA can take back changes to tasks, the calendar and memory made since you opened it."); return; }
    if(!sure && last.turn < turn-1 && this.undoneAt !== turn-1){ this.askToConfirm({ kind:"undo_last", sure:true }, "undo", { question:"Take back this earlier change?", detail:`${last.label}. Your last message did not change anything.` }); return; }
    if(await last.run()!==false){ this.undoneAt=this.interactionSequence; this.report("Undo",`Taken back: ${last.label}.`); }
  }

  async addTask(text, extra = {}) {
    if(!String(text||"").trim()){ this.renderClarification({question:"What should the task say?",original:"",resumePrefix:"add task",options:[{label:"Show my tasks",prompt:"show my tasks"}]}); return null; }
    // "Add the essay to my list" while Essay is on it: nothing new.
    const again=!extra.date && /^(?:the|my)\s+\S/i.test(String(text).trim()) && !parseDateTimeFromText(text).explicitDate && resolveEntityReference(this.tasks.tasks,text,{ fields:["title"],statuses:["active"] }).match;
    if(again){ this.noteItems([again.id]); this.report("Tasks",`${again.title} is already on your list${again.dueDate ? `, due ${whenWords(again.dueDate,again.dueTime)}` : ""}.`); return again; }
    if(/^the\s+(?=(?:\S+\s+){0,2}(?:essay|lab|report|worksheet|project|homework|reading|packet|quiz|test|paper|presentation|assignment)s?$)/i.test(String(text).trim()))text=String(text).trim().replace(/^the\s+/i,"");
    const { task, error, ask, title, text:words=text, days, problem, takes }=this.readTask(text, extra);
    if(ask){ this.askDay(problem || `Which day is ${title} due?`,text,(date,time)=>({ kind:"task_add", text:words, date, time }),{ noDate:true, days }); return null; }
    if(error){ this.renderClarification({question:error,note:true,options:[{label:"Edit it",prompt:`add task ${String(text).trim()} `}]}); return null; }
    const change=this.undoPoint();
    this.keepTask(task);
    await this.savePlan(change,`Adding ${task.title}`);
    // Said once: in the chat, or as a notice when home or a full screen is showing.
    if (this.standby?.active || this.screens?.current) this.toast(`Added task: ${task.title}`, "success");
    else this.widgets.create({ type:"task_added", title:"Task added", content:{ task, takes } });
    this.pushChatLog({ role:"assistant", text:`Added task: ${task.title}`, ts:Date.now(), look:{ brief:true } });
    return task;
  }

  async addTasks(text, when = "") {
    const added=[], problems=[], undated=[], change=this.undoPoint();
    for(const part of splitTaskList(text)){
      const item=part.replace(/^(?:finish|complete|do)\s+(?:(?:the|my)\s+)?(?=\S{2})/i,"");
      const hasDay=parseDateTimeFromText(item).explicitDate;
      let { task, error, ask }=this.readTask(when && when!=="this week" && !hasDay ? `${item} ${when}` : item);
      if(ask){ ({ task, error }=this.readTask(item,{ date:"none" })); if(task)undated.push(task.title); }
      if(error)problems.push(`${item}: ${error}`); else { this.keepTask(task); added.push(task); }
    }
    if(added.length)await this.savePlan(change,`Adding ${added.map(task=>task.title).join(", ")}`);
    if(added.length)this.report("Tasks", `Added ${added.length} task${added.length===1?"":"s"}: ${added.map(task=>task.title).join(", ")}.`);
    if(undated.length)this.report("Tasks", `No day yet for ${undated.join(", ")}. Say "move ${undated[0]} to Friday" to pick one.`);
    if(problems.length)this.report("Tasks", `Not added:\n${problems.join("\n")}`);
    return added;
  }

  // One part of "math test tomorrow and lab report by Monday". A test goes on the calendar, work on the list.
  readPlan(text, day = null, time = null) {
    const { text:named, minutes, each }=takeLength(text), span=day ? null : daySpan(named);
    if(span)return { ...this.readPlan(minutes ? `${span.title}, takes ${minutes} min` : span.title,"none"), vague:"more than one day", days:span.days };
    const event=/\b(?:tests?|quiz(?:zes)?|exams?|midterms?|finals?)\b/i.test(text) && !/^(?:study|prep|prepare|review|revise|cram|practi[cs]e|finish|complete|get ready|do|make|write|read|bring|sign|print|submit|turn in|work on|homework|hw)\b/i.test(text);
    const parsed=this.calendar.parseEventText(text, event ? "test" : "assignment", day);
    return { event, text, minutes, each, title:parsed.title, date:parsed.date, time:time || parsed.time, vague:parseDateTimeFromText(text).vague, error:this.badDate(text) ? parsed.errors[0] : "" };
  }

  readPlans(action) {
    // Changed in the card's own fields: exactly what is in them. Only a length leaves the name, as it does everywhere.
    if(action.items)return action.items.map(item=>{ const { text, minutes }=takeLength(item.title); return { event:Boolean(item.event), text, title:text, minutes:minutes || item.minutes || null, date:item.date || null, time:item.date && item.time || null, vague:"", error:"", exact:true }; });
    const plans=(action.parts || []).map(part=>this.readPlan(part, action.date, action.time)).filter(plan=>plan.title);
    // "Math worksheet and history essay due Friday": the one day at the end is for both.
    const last=plans.at(-1);
    if(plans.length>1 && last.date && plans.every(plan=>plan===last || !plan.date && !plan.vague && !plan.error))for(const plan of plans)Object.assign(plan,{ date:last.date, time:last.time });
    // "Math and history homework due Friday, 40 min each".
    if(last?.each)for(const plan of plans)plan.minutes ||= last.minutes;
    return plans;
  }

  async addPlans(action) {
    const plans=this.readPlans(action), change=this.undoPoint(), added=[];
    for(const plan of plans){
      if(plan.event && plan.date){
        const event=this.calendar.addEventFromText(plan.exact ? "test" : plan.text, "test", {}, plan.date);
        event.time=plan.time || null;
        event.durationMinutes ||= plan.minutes;
        if(plan.exact)event.title=plan.title;
        added.push([event, plan]);
      } else {
        const when={ date:plan.date || "none", time:plan.time, estimatedMinutes:plan.minutes }, task=this.readTask(plan.text,when).task || plan.exact && this.readTask("task",when).task;
        if(task && plan.exact)Object.assign(task,{ title:plan.title, dueDate:plan.date, dueTime:plan.time });
        if(task){ this.keepTask(task); added.push([task, plan]); }
      }
    }
    if(!added.length){ this.report("Tasks","AATA could not read that. Nothing was added."); return; }
    const undo=await this.savePlan(change,`Adding ${added.map(([item])=>item.title).join(" and ")}`);
    const [first, plan]=added[0];
    if(added.length===1 && !plan.event && !this.standby?.active && !this.screens?.current){ this.widgets.create({ type:"task_added", title:"Task added", content:{ task:first, takes:plan.minutes ? minuteWords(plan.minutes) : "" } }); this.pushChatLog({ role:"assistant", text:`Added task: ${first.title}`, ts:Date.now(), look:{ brief:true } }); }
    else this.report("Tasks",`Added: ${added.map(([item, { date, time }])=>`${item.title}, ${date ? whenWords(date, time) : "no date"}`).join("\n")}`.replace("Added: ",added.length>1 ? "Added:\n" : "Added: "));
    const open=added.find(([, { date, vague }])=>!date && vague);
    if(open)this.askDay(`Which day is ${open[0].title}?`,open[1].text,(day,time)=>({ kind:"calendar_move", target:`id:${open[0].id}`, when:time ? `${day} at ${formatClock(time)}` : day }));
    if(action.rest && open)this.report("Tasks",`AATA has not done "${action.rest}" yet. Say it again after this.`);
    else if(action.rest)this.askRest(action.rest);
    return undo;
  }

  // The other half of "history test next tuesday and move the thing". Nothing is guessed: AATA asks.
  askRest(rest) {
    const kind=this.router.preview(rest), clear=kind.handledLocally && !["none","clarification"].includes(kind.action?.kind || "none") && !/\b(?:it|this|that|them|things?|thingy|stuff|something|whatever)\b/i.test(rest);
    this.renderClarification(clear
      ? { question:`You also said "${rest}". Do that now?`, original:"", options:[{ label:"Yes", prompt:rest }] }
      : { question:`You also said "${rest}". What do you mean? Say it in full, like: move math test to Friday.`, original:"", note:true, options:[{ label:"Show my tasks", prompt:"show my tasks" }] });
  }

  // The list, in the chat, with circles to tick.
  showTasks() {
    for(const card of [...this.widgets.widgets.values()])if(card.type==="tasks")this.widgets.close(card.id);
    this.noteItems(this.tasks.tasks.filter(task=>task.status==="active").map(task=>task.id));
    this.widgets.create({ type:"tasks", title:"Tasks", content:{} });
  }

  findTask(kind, text, verb, statuses, promptFor, more = []) {
    return this.resolveMutationTarget(kind,text,this.tasks.tasks,{ noun:"task",verb,command:verb,fields:["title"],statuses,promptFor,describe:item=>item.dueDate ? `${item.title}, ${formatDate(item.dueDate)}` : item.title,fallbackOptions:[...more,{label:"Show my tasks",prompt:"show my tasks"}] });
  }

  setTaskStatus(task, status) {
    task.status=status;
    task.completedAt=status==="completed"?nowIso():null;
    if(status==="deleted")task.deletedAt=nowIso();
    task.updatedAt=nowIso();
    this.syncTaskEvent(task);
  }

  async completeTask(text, { ids = null, due = "" } = {}) {
    if(!ids && this.askBoth(text,"task_done",["active"]))return null;
    const all=ids ? ids.map(id=>this.planItem(id)).filter(item=>item?.status==="active") : /^them$/i.test(String(text || "")) ? this.recentItems(["active"]) : [];
    // "I finished the essay due Friday": the day picks between two with the same name.
    const day=due && parseDateTimeFromText(due).date, same=day ? resolveEntityReference(this.tasks.tasks,text,{ fields:["title"],statuses:["active"] }).candidates.filter(item=>item.dueDate===day) : [];
    if(same.length===1)text=`id:${same[0].id}`;
    if(all.length>1){
      const change=this.undoPoint(), names=all.map(item=>item.title).join(" and ");
      for(const item of all)if(this.tasks.tasks.includes(item))this.setTaskStatus(item,"completed"); else this.calendar.markEventComplete(item.id);
      await this.savePlan(change,`Finishing ${names}`);
      this.report("Tasks",`Done: ${names}`);
      return all[0];
    }
    text=this.whichItem(text,{ verb:"mark done", none:"There is nothing left to finish on your list.", action:item=>({ kind:"task_done", text:`id:${item.id}` }) });
    if(!text)return null;
    const named=resolveEntityReference(this.calendar.data.events,text,{ fields:["title"],statuses:["active"] }).match;
    if(named && !named.taskId && resolveEntityReference(this.tasks.tasks,text,{ fields:["title"],statuses:["active"] }).status==="not_found"){
      const change=this.undoPoint();
      this.calendar.markEventComplete(named.id);
      await this.savePlan(change,`Finishing ${named.title}`);
      this.report("Tasks",`Done: ${named.title}`);
      return named;
    }
    const known=resolveEntityReference(this.tasks.tasks,text,{ fields:["title"],statuses:["active"] }).status!=="not_found";
    // "Finish the essay and the worksheet" can also be work to do. When none of it is on the list, AATA offers to add it.
    const work=!known && /^\s*(?:please\s+)?(?:finish|complete)\b/i.test(this.lastInput || "") ? splitTaskList(text) : [];
    if(work.length){
      const names=work.map(part=>part.charAt(0).toUpperCase()+part.slice(1));
      this.renderClarification({ question:work.length===1 ? `${names[0]} is not on your list. Add it as a task?` : `Add these ${work.length} tasks? ${names.join(", ")}`, original:"",
        options:[{label:work.length===1 ? "Yes, add it" : `Yes, add ${work.length} tasks`,prompt:`add tasks: ${work.join("; ")}`},{label:"Show my tasks",prompt:"show my tasks"}] });
      return null;
    }
    const task=this.findTask("task_done",text,"complete",["active"]); if(!task)return null;
    // The day does not fit, so it may be another piece of work.
    if(day && task.dueDate && task.dueDate!==day){
      this.renderClarification({ question:`Do you mean ${task.title}, due ${formatDate(task.dueDate)}?`, original:"", options:[{ label:"Yes, mark it done", action:{ kind:"task_done", text:`id:${task.id}` } }] });
      return null;
    }
    const change=this.undoPoint();
    this.setTaskStatus(task,"completed");
    await this.savePlan(change,`Finishing ${task.title}`);
    this.recordContextEvent("task_completed", { id: task.id, title: task.title });
    this.report("Tasks", `Done: ${task.title}`);
    return task;
  }
  async reopenTask(text) {
    const last=this.recentItems(["active"], true);
    if(/^it$/i.test(String(text || "")) && last.length===1 && !this.recentItems(["completed"], true).length)text=`id:${last[0].id}`;
    text=this.whichItem(text,{ verb:"put back", statuses:["completed"], tasksOnly:true, none:"Nothing on your list is finished yet.", action:item=>({ kind:"task_reopen", text:`id:${item.id}` }) });
    if(!text)return null;
    const done=resolveEntityReference(this.tasks.tasks,text,{ fields:["title"],statuses:["completed"] });
    const open=done.status==="not_found" ? resolveEntityReference(this.tasks.tasks,text,{ fields:["title"],statuses:["active"] }) : null;
    if(open?.match){ this.report("Tasks",`${open.match.title} is still on your list, not finished.`); return open.match; }
    const task=this.findTask("task_reopen",text,"reopen",["completed"],item=>`mark id:${item.id} not done`); if(!task)return null;
    const change=this.undoPoint();
    this.setTaskStatus(task,"active");
    await this.savePlan(change,`Reopening ${task.title}`);
    this.report("Tasks", `Back on your list: ${task.title}`);
    return task;
  }
  // "How long is left on my timer?", from the timers that are really there. The AI cannot see them.
  sayTimers() {
    const lines=[...this.widgets.timers.values()].map(timer=>{
      const work=timer.type!=="timer", name=timer.type==="focus" ? `Focus session${timer.goal && !/^focus$/i.test(timer.goal) ? ` (${timer.goal})` : ""}` : work ? "Focus timer" : /timer/i.test(timer.title || "") ? timer.title : "Timer";
      const left=secondWords(timer.remaining), round=work && timer.rounds>1 ? ` Round ${timer.currentRound} of ${timer.rounds}.` : "", part=work ? timer.phase==="break" ? " of the break" : " of work" : "";
      if(timer.status==="completed")return `${name}: done.`;
      if(timer.status==="preparing")return `${name}: starts in ${secondWords(timer.prepRemaining)}, then runs for ${left}.`;
      if(timer.status==="paused")return `${name}: paused, with ${left}${part} left.${round}`;
      const end=new Date(Date.now()+timer.remaining*1000);
      return `${name}: running, with ${left}${part} left. ${work ? `${timer.phase==="break" ? "The break" : "This part"} ends` : "It ends"} at ${formatClock(`${String(end.getHours()).padStart(2,"0")}:${String(end.getMinutes()).padStart(2,"0")}`)}.${round}`;
    });
    if(lines.length){ this.report("Timer",lines.length>1 ? `${lines.length} timers:\n${lines.join("\n")}` : lines[0]); return; }
    this.renderClarification({ question:"No timer is running. Start one?", original:"", options:[5,10,25].map(count=>({ label:`${count} minutes`, prompt:`set a timer for ${count} minutes` })) });
  }

  async renameTask(target, title) {
    target=this.whichItem(target,{ verb:"rename", tasksOnly:true, action:item=>({ kind:"task_rename", target:`id:${item.id}`, text:title }) });
    if(!target)return null;
    const task=this.findTask("task_rename",target,"rename",["active","completed"],item=>`rename id:${item.id} to ${title}`); if(!task)return null;
    const old=task.title, change=this.undoPoint(), { text:named, minutes }=takeLength(title);
    if(minutes)task.estimatedMinutes=minutes;
    task.title=named.trim().replace(/^[a-z]/,letter=>letter.toUpperCase()) || old; task.updatedAt=nowIso();
    this.syncTaskEvent(task);
    await this.savePlan(change,`Renaming ${old}`);
    this.report("Tasks", `Renamed ${old} to ${task.title}.`);
    return task;
  }
  async setTaskPriority(text, priority) {
    text=this.whichItem(text,{ verb:`make ${priority} priority`, tasksOnly:true, action:item=>({ kind:"task_priority", text:`id:${item.id}`, priority }) });
    if(!text)return null;
    const task=this.findTask("task_priority",text,"change",["active"],item=>`set priority of id:${item.id} to ${priority}`); if(!task)return null;
    const change=this.undoPoint();
    task.priority=priority; task.updatedAt=nowIso();
    await this.savePlan(change,`Changing the priority of ${task.title}`);
    this.report("Tasks", `${task.title} is now ${priority} priority.`);
    return task;
  }
  async deleteTask(text, ids = null) {
    if(!ids && this.askBoth(text,"task_delete",["active"]))return null;
    const all=ids ? ids.map(id=>this.planItem(id)).filter(item=>["active","completed"].includes(item?.status)) : /^them$/i.test(String(text || "")) ? this.recentItems(["active","completed"]) : [];
    if(all.length>1){
      const change=this.undoPoint(), names=all.map(item=>item.title).join(" and ");
      for(const item of all)if(this.tasks.tasks.includes(item))this.setTaskStatus(item,"deleted"); else Object.assign(item,{ status:"cancelled", cancelledAt:nowIso(), updatedAt:nowIso() });
      const undo=await this.savePlan(change,`Deleting ${names}`);
      this.report("Tasks",`Deleted: ${names}`);
      this.toastUndo(`Deleted ${names}`, undo);
      return all[0];
    }
    text=this.whichItem(text,{ verb:"delete", statuses:["active","completed"], action:item=>this.removeAction(item) });
    if(!text)return null;
    if(this.removalKind("task_delete",text)==="calendar_cancel")return this.cancelCalendarEvent(text);
    const task=this.findTask("task_delete",text,"delete task",["active","completed"]); if(!task)return null;
    const change=this.undoPoint();
    this.setTaskStatus(task,"deleted");
    const undo=await this.savePlan(change,`Deleting ${task.title}`);
    this.report("Tasks", `Deleted task: ${task.title}`);
    this.toastUndo(`Deleted ${task.title}`, undo);
    return task;
  }
  async toggleTask(id) {
    const task=this.tasks.tasks.find(t=>t.id===id); if(!task)return;
    const change=this.undoPoint();
    this.setTaskStatus(task,task.status==="completed"?"active":"completed");
    if(task.status==="completed")this.recordContextEvent("task_completed", { id: task.id, title: task.title });
    await this.savePlan(change,task.status==="completed" ? `Finishing ${task.title}` : `Reopening ${task.title}`);
  }
  async toggleEvent(id) {
    const event=this.calendar.data.events.find(item=>item.id===id); if(!event)return;
    const change=this.undoPoint();
    if(event.status==="completed"){ event.status="active"; event.completed=false; event.completedAt=null; event.updatedAt=nowIso(); }
    else this.calendar.markEventComplete(id);
    await this.savePlan(change,`Ticking ${event.title}`);
  }
  async clearCompletedTasks(){ await this.removeTasks(["completed"], "finished task"); }
  async clearAllTasks(){ await this.removeTasks(["active","completed"], "task"); }
  async removeTasks(statuses, noun){
    const change=this.undoPoint(), gone=this.tasks.tasks.filter(task=>statuses.includes(task.status)), words=`${gone.length} ${noun}${gone.length===1?"":"s"}`;
    if(!gone.length){ this.report("Tasks",`There are no ${noun}s to remove.`); return; }
    for(const task of gone)this.setTaskStatus(task,"deleted");
    const undo=await this.savePlan(change,`Removing ${words}`);
    this.report("Tasks", `${words} removed from the list.`);
    this.toastUndo(`${words} removed`, undo);
  }

  // From the calendar screen's edit form.
  async editPlanItem(kind, id, values = {}) {
    const item=(kind==="task"?this.tasks.tasks:this.calendar.data.events).find(entry=>entry.id===id); if(!item)return;
    // Only a new name is read for a length. A name that was not touched stays exactly as it is.
    const typed=String(values.title||"").trim(), { text:named, minutes }=typed===item.title ? { text:typed, minutes:null } : takeLength(typed), title=named || item.title, change=this.undoPoint();
    if(minutes)item[kind==="task" ? "estimatedMinutes" : "durationMinutes"]=minutes;
    if(kind==="task"){
      Object.assign(item,{ title, dueDate:values.date || null, dueTime:values.date && values.time || null, priority:values.priority || item.priority, updatedAt:nowIso() });
      this.syncTaskEvent(item);
    } else {
      this.splitFromSeries(item);
      Object.assign(item,{ title, date:values.date || item.date, time:values.time || null, updatedAt:nowIso() });
      // A past event that moves to a coming day is on the calendar again.
      if(item.status==="archived" && item.date>=dateKey(new Date()))item.status="active";
    }
    await this.savePlan(change,`Changing ${title}`);
  }

  async removePlanItem(kind, id, series = false) {
    const change=this.undoPoint();
    if(kind==="task"){
      const task=this.tasks.tasks.find(entry=>entry.id===id); if(!task)return;
      this.setTaskStatus(task,"deleted");
      this.toastUndo(`Deleted ${task.title}`, await this.savePlan(change,`Deleting ${task.title}`));
      return;
    }
    const event=this.calendar.data.events.find(entry=>entry.id===id); if(!event)return;
    const rule=series && this.calendar.data.recurrenceRules.find(entry=>entry.id===event.generatedFromRuleId);
    const cancel=item=>Object.assign(item,{ status:"cancelled", cancelledAt:nowIso(), updatedAt:nowIso() });
    if(rule){
      Object.assign(rule,{ status:"cancelled", updatedAt:nowIso() });
      for(const item of this.calendar.data.events)if(item.generatedFromRuleId===rule.id && item.status==="active" && item.date>=event.date)cancel(item);
    } else cancel(event);
    this.toastUndo(rule?`${event.title} no longer repeats`:`Deleted ${event.title}`, await this.savePlan(change,`Deleting ${event.title}`));
  }

  async endFocus() { await this.focus.end(); }
  refreshWidgetsOfType(type){ for(const w of this.widgets.widgets.values()) if(w.type===type) this.widgets.refresh(w.id); }

  async openStats() {
    await this.refreshAgentStatus({ force:true });
    this.widgets.create({ type:"diagnostics", title:"App numbers", content:this.appNumbers() });
    this.updateWidgetCounts();
  }
  appNumbers() {
    const model=agent=>this.agentStatusCache?.agents?.[agent]?.model || "Not known";
    return {
      "AATA engine":this.backendStatus?.status==="online"?"Running":"Not running", "SAGE model":model("sage"), "VERA model":model("vera"),
      "AI mode":formatMode(AATA_AI.getAgentMode()), "Web":this.webMode?"On":"Off", "Open cards":this.sideCardCount(),
      "Tasks":this.tasks.tasks.filter(task=>task.status!=="deleted").length, "Calendar events":this.calendar.data.events.length,
      "Memories":this.memory.data.nodes.length, "Focus sessions":(this.sessions.focusSessions||[]).length
    };
  }
  sideCardCount(){ return [...this.widgets.widgets.values()].filter(record=>!record.inline).length; }
  // App numbers and the Command log keep up while they are open, without coming to the front.
  refreshNumbers() {
    const card=[...this.widgets.widgets.values()].find(record=>record.type==="diagnostics");
    if(!card || !this.tasks || !this.sessions)return;
    const content=card.data.content?.mode==="route_audit" ? this.commandLog() : this.appNumbers();
    if(JSON.stringify(content)===JSON.stringify(card.data.content))return;
    card.data.content=content;
    this.widgets.refresh(card.id);
  }
  renderRouteAudit() {
    this.widgets.create({ type:"diagnostics", title:"Command log", content:this.commandLog() });
    this.updateWidgetCounts();
  }
  // Only what was typed. A pressed button also leaves a line in the log, but nothing had to be understood.
  typedCommands() { return (this.routeAuditLog || []).filter(item => item.type !== "action_evidence"); }
  commandLog() {
    const entries = this.typedCommands();
    const confidence = {
      high: entries.filter(item => Number(item.confidence || 0) >= 0.85).length,
      medium: entries.filter(item => Number(item.confidence || 0) >= 0.6 && Number(item.confidence || 0) < 0.85).length,
      low: entries.filter(item => Number(item.confidence || 0) < 0.6).length
    };
    return {
        mode: "route_audit",
        total_routes: entries.length,
        confidence,
        shadow: { ...(this.shadowParity || { checked: 0, matched: 0, differed: 0, failed: 0 }) },
        recent: entries.slice(0, 15).map(item => ({
          input: item.input,
          intent: item.route?.intent || item.category || item.type || "unknown",
          confidence: item.confidence,
          action: item.actionKind || item.route?.action || "",
          target: item.routeTarget || item.route?.routeTarget || "",
          backend: shadowAuditLabel(item.shadow),
          time: new Date(item.createdAt).toLocaleTimeString()
        })),
        by_intent: this.auditStats("intent"),
        by_target: this.auditStats("routeTarget")
    };
  }
  auditStats(field) {
    const counts = {};
    for (const item of this.typedCommands()) {
      const value = item.route?.[field] || item[field] || "unknown";
      counts[value] = (counts[value] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, count]) => ({ label, count }));
  }
  exportSession(){ const md=buildSessionMarkdown(this); downloadMarkdown(`AATA-session-${new Date().toISOString().slice(0,10)}.md`, md); this.report("Saved", "Saved this chat as a text file in your downloads folder."); }
  setLayout(layout){ this.settings.layout=layout; this.saveSettings(); document.body.dataset.layout=layout; this.toast("AATA has one layout now. Use the menu on a card to move or resize it.","local"); }

  async runCode(task){
    try{
      const files=Array.isArray(task?.files)?task.files:[];
      const language=String(task?.language||"").toLowerCase();
      const entry=String(task?.entry||files[0]?.name||"").toLowerCase();
      const toolMode=(language==="python"||entry.endsWith(".py"))?"code_run":(["html","web","javascript"].includes(language)||entry.endsWith(".html"))?"code_preview":"";
      const executionId=uid("execution");
      const capabilityGrant=toolMode?await this.issueCapabilityGrant(toolMode,codeCapabilityScope(task),{executionId},"code_run"):null;
      const result=await AATA_AI.runCode({ ...task, execution_id:executionId, capability_grant:capabilityGrant });
      const previousRoute=this.pendingRoute;
      this.pendingRoute={ handledLocally:false, routeTarget:"CODE_ACTION", toolMode, cleanedInput:"run generated code", routeMetadata:authoritativeRouteMetadata({ executionId, routeTarget:"CODE_ACTION", toolMode, userInput:"run generated code", confidence:1 }) };
      try{ this.processResult(result); }finally{ this.pendingRoute=previousRoute; }
    }catch(e){
      this.renderErrorCard("RUN_CODE_FAILED", e.message || "The code did not run.", "Nothing else was changed.");
    }
  }
  processResult(result){
    if(!result||typeof result!=="object"){this.sci?.recordOutcome?.(this.pendingRoute,{success:false,actionKind:"model_response",error:"INVALID_RESPONSE"});this.renderSystemMessage("AATA got an answer it could not read. Try again.");return;}
    const verification=result.verification_report;
    if(verification && typeof verification==="object")this.recordContextEvent("aha_verification",{passed:Boolean(verification.passed),blockingCodes:verification.blockingCodes || [],warnings:verification.warnings || []});
    if(verification && verification.passed===false && result.ok!==false){
      this.sci?.recordOutcome?.(this.pendingRoute,{success:false,actionKind:"model_response",error:verification.blockingCodes?.[0] || "AHA_VERIFICATION_FAILED"});
      this.renderErrorCard(verification.blockingCodes?.[0] || "AHA_VERIFICATION_FAILED","AATA checked the answer and it did not pass, so it is not shown.","Try again, or ask it another way.");
      return;
    }
    if(result.ok === false){
      this.sci?.recordOutcome?.(this.pendingRoute,{success:false,actionKind:"model_response",error:result.errors?.[0] || "MODEL_RESPONSE_BLOCKED"});
      if(Array.isArray(result.errors) && result.errors.length) console.warn("[AATA] backend response errors", result.errors);
      // The tool's own reason says more than the general TOOL_FAILED.
      const code = result.errors?.[0] === "TOOL_FAILED" ? result._toolProof?.error || "TOOL_FAILED" : result.errors?.[0];
      this.renderErrorCard(code || "AATA_RESPONSE_BLOCKED", result.response || "AATA got no answer.", "Nothing was changed.", { command:result.widget?.content?.copyableCommand || "" });
      return;
    }
    if(Array.isArray(result.errors) && result.errors.length) console.warn("[AATA] backend response warnings", result.errors);
    const studyWidget = !result.widget && !result.secondary_widget ? buildStudyResultWidget(this.pendingRoute, result.response || "") : null;
    const claimResult = studyWidget ? { ...result, widget: studyWidget } : result;
    const claim = validateActionClaim(result.response, this.pendingRoute, claimResult);
    if(!claim.ok){
      AATA_AI.forgetLastExchange();
      this.renderErrorCard(claim.code, claim.message, "Nothing was changed.");
      return;
    }
    if(result.widget?.type === "web_required"){
      this.renderWebRequired(result.widget.content?.query || this.pendingRoute?.cleanedInput || "");
      this.recordContextEvent("widget_rendered", { type: result.widget.type, title: result.widget.title, route: this.pendingRoute?.routeMetadata || null });
      this.updateWidgetCounts();
      return;
    }
    if(this.pendingRoute?.toolMode === "browser_read" && result.widget?.type === "tool_result") this.lastPageUrl=safeWebUrl(result.widget.content?.url) || "";
    if(result.response)this.renderMessage("assistant", result.response, result.agentMode || result.agent || this.pendingRoute?.agentMode, this.pendingRoute, result.model_info || null);
    const widgetContext = this.widgets.getContextSnapshot();
    const renderWidget = widget => Boolean(widget) && decideWidgetRendering(widget, this.pendingRoute, widgetContext).action !== "prose";
    const renderedStudyWidget = renderWidget(studyWidget) ? studyWidget : null;
    const renderedPrimaryWidget = renderWidget(result.widget) ? result.widget : null;
    const renderedSecondaryWidget = renderWidget(result.secondary_widget) ? result.secondary_widget : null;
    if(renderedStudyWidget)this.widgets.create({ ...renderedStudyWidget, source:"ai" });
    if(renderedPrimaryWidget){
      this.widgets.create({ ...renderedPrimaryWidget, source:"ai" });
      this.afterToolWidgetRendered(result.widget, result);
    }
    if(renderedSecondaryWidget){
      this.widgets.create({ ...renderedSecondaryWidget, source:"ai" });
      this.afterToolWidgetRendered(result.secondary_widget, result);
    }
    const renderedLocationWidget=this.renderLocationGlobeForRoute(result);
    // A card without a written answer still gets a line in the chat. A question card speaks for itself.
    const openedTitle=!result.response && renderedPrimaryWidget && renderedPrimaryWidget.type !== "clarification" && this.widgets.getActiveRecord()?.element?.querySelector(".widget-title")?.textContent;
    if(openedTitle)this.report("AATA", `Opened ${openedTitle}.`);
    this.recordContextEvent("model_responded", {
      agentMode: result.agentMode || result.agent || this.pendingRoute?.agentMode || "",
      modelInfo: result.model_info ? { label:result.model_info.label, provider:result.model_info.provider, model:result.model_info.model } : null,
      responseLength: String(result.response || "").length,
      widgetTypes: [renderedStudyWidget, renderedPrimaryWidget, renderedSecondaryWidget, renderedLocationWidget].filter(Boolean).map(w => w.type),
      route: this.pendingRoute?.routeMetadata || null
    });
    this.sci?.recordOutcome?.(this.pendingRoute, { success:true, actionKind:"model_response" });
    if(!result.response&&!renderedPrimaryWidget&&!renderedSecondaryWidget&&!renderedStudyWidget&&!renderedLocationWidget)this.renderSystemMessage("AATA got an answer it could not show. Try again.");
    this.updateWidgetCounts();
  }

  afterToolWidgetRendered(widget, result = {}) {
    if (!widget || typeof widget !== "object") return;
    if (widget.type === "search_enhanced") {
      const topResult = widget.content?.results?.[0];
      const memoryRequested = /\b(remember|save|store|add)\b.*\b(memory|this|result|source|page)\b/i.test(this.pendingRoute?.originalInput || this.pendingRoute?.cleanedInput || "");
      if (topResult?.url && memoryRequested) {
        this.proposeMemoryCandidate(`Web: ${topResult.title || topResult.url} - ${topResult.url}`, {
          source: "browser",
          type: "web_page",
          confidence: "medium",
          url: topResult.url,
          summary: [topResult.title, topResult.snippet].filter(Boolean).join(" - ")
        });
      }
    }
    if (widget.type === "search_enhanced" && this.shouldAutoQuizFromSearch(widget)) {
      this.autoQuizFromSearch(widget, result).catch(error => {
        this.renderErrorCard("WEB_QUIZ_PIPELINE_FAILED", error.message || "AATA could not make a quiz from that page.", "The Wikipedia articles are still open.");
      });
    }
  }

  shouldAutoQuizFromSearch(widget) {
    const source = `${this.pendingRoute?.cleanedInput || ""} ${this.pendingRoute?.intent?.category || ""} ${this.pendingRoute?.intent?.subtype || ""}`.toLowerCase();
    return Boolean(widget?.content?.results?.length) && /\b(quiz|test me|practice questions?|active recall)\b/.test(source) && /\b(find|resource|guide|website|site|search|ap|sat|csa)\b/.test(source);
  }

  async autoQuizFromSearch(widget, result = {}) {
    const top = (widget.content?.results || []).find(item => safeWebUrl(item.url));
    if (!top) return;
    if (isReadOnlyHost(top.url)) {
      this.renderSystemMessage(`AATA does not read pages on ${safeHostLabel(top.url)}.`);
      return;
    }
    if (!this.webMode && !String(this.pendingRoute?.cleanedInput || "").match(/\b(find|search|resource|quiz|practice)\b/i)) return;
    const executionId = uid("execution");
    const routeMetadata = authoritativeRouteMetadata({
      ...(this.pendingRoute?.routeMetadata || {}),
      executionId,
      type: "browser.read",
      routeTarget: "BROWSER_ACTION",
      toolMode: "browser_read",
      handledLocally: false,
      confidence: 1,
      tic: enforcedToolTIC({ ...(this.pendingRoute?.tic || {}), riskLevel:"medium" }, "browser_read", executionId)
    });
    this.renderToolPermission({
      actionLabel: `Let AATA read ${safeHostLabel(top.url)}?`,
      capability: "dom_read",
      toolMode: "browser_read",
      riskLevel: "medium",
      query: top.url,
      executionId: routeMetadata.executionId,
      site: safeHostLabel(top.url),
      reason: "It opens this one page to make your quiz. It asks again next time.",
      routeMetadata,
      resume: { kind:"web_quiz", top:{ title:top.title || "", url:top.url, snippet:top.snippet || "" }, routeMetadata },
      actions: [{ label:"Allow once", value:"allow_once" }, { label:"Don't allow", value:"block" }]
    });
  }

  async continueAutoQuizFromSearch(resume = {}, capabilityGrant = "") {
    const top = resume.top || {};
    if (!safeWebUrl(top.url) || !capabilityGrant) return;
    let pageText = "";
    try {
      const readResult = await AATA_AI.sendMessage(top.url, {
        toolMode: "browser_read",
        agentMode: AATA_AI.getAgentMode(),
        routeMetadata: resume.routeMetadata || {},
        contextJournal: this.getContextJournalPayload(this.pendingRoute),
        capabilityGrant
      });
      const toolSucceeded = isSuccessfulToolResult(readResult);
      pageText = toolSucceeded ? extractReadableToolText(readResult) : "";
      if (readResult?.widget && readResult.widget.type !== "system_fix") this.widgets.create(readResult.widget);
    } catch (error) {
      if (error.stopped) throw error;
      pageText = "";
    }
    const fallbackText = [
      top.title || "Search result",
      top.snippet || "",
      `Source URL: ${top.url}`,
      "AATA could not read the page itself, so this only has the search result."
    ].filter(Boolean).join("\n\n");
    const text = pageText || fallbackText;
    const name = `${sanitizeFileName(top.title || safeHostLabel(top.url) || "web-resource")}.web.txt`;
    const workspace = this.buildFileWorkspace({ name, type: "web_page", size: text.length, lastModified: Date.now() }, text, {
      status: pageText ? "fetched" : "stubbed",
      confidence: pageText ? "medium" : "low",
      warning: pageText ? "" : "AATA could not read the page, so the quiz only uses the short search result."
    });
    workspace.sourceUrl = top.url;
    workspace.fileType = "web_page";
    workspace.sourceKey = `web:${top.url}`;
    this.lastRouteContext = null; this.fileAside = null;
    this.sci.state.activeFiles = [workspace, ...(this.sci.state.activeFiles || []).filter(f => f.sourceKey !== workspace.sourceKey)].slice(0, 8);
    await this.saveStudyState();
    this.widgets.create({ type:"file_workspace", title:workspace.fileName, updateKey:`file_workspace:${workspace.sourceKey}`, content:workspace });
    await this.renderFileDiagnosticQuiz("diagnostic", workspace.fileId);
  }

  renderToolPermission(content = {}) {
    this.widgets.create({ type:"permission_gate", title:"Permission", content });
    this.recordContextEvent("permission_requested", {
      toolMode: content.toolMode || "",
      capability: content.capability || "",
      riskLevel: content.riskLevel || "",
      executionId: content.executionId || ""
    });
    this.updateWidgetCounts();
  }

  async handlePermissionDecision(widgetId, decision) {
    const rec = this.widgets.widgets.get(widgetId);
    const content = rec?.data?.content || {};
    const toolMode = String(content.toolMode || "");
    if (!rec || !requiresCapabilityGrant(toolMode)) {
      this.widgets.close(widgetId);
      this.toast("AATA cannot do that.", "error");
      return;
    }
    if (decision !== "allow_once") {
      this.recordContextEvent("permission_denied", { toolMode, capability:content.capability || "", executionId:content.executionId || "" });
      this.widgets.close(widgetId);
      this.report("Permission", "OK. Nothing was opened or run.");
      return;
    }
    const routeMetadata = authoritativeRouteMetadata({ ...(content.routeMetadata || {}), executionId:content.executionId || content.routeMetadata?.executionId || uid("execution"), toolMode });
    this.widgets.close(widgetId);
    const conversationId = this.conversationId;
    try {
      this.setBusy(true, AATA_AI.getAgentMode(), toolMode);
      const capabilityGrant = await this.issueCapabilityGrant(toolMode, content.query || "", routeMetadata, "permission_widget");
      if (content.resume?.kind === "web_quiz") {
        await this.continueAutoQuizFromSearch({ ...content.resume, routeMetadata }, capabilityGrant);
        return;
      }
      const result = await AATA_AI.sendMessage(content.query || "", {
        toolMode,
        agentMode:AATA_AI.getAgentMode(),
        routeMetadata,
        sciContext:this.sci.snapshot(),
        contextJournal:this.getContextJournalPayload(this.pendingRoute),
        capabilityGrant
      });
      const previousRoute=this.pendingRoute;
      this.pendingRoute={ handledLocally:false, routeTarget:routeMetadata.routeTarget || (toolMode.startsWith("browser")?"BROWSER_ACTION":toolMode==="weather"?"WEATHER_REQUEST":"WEB_REQUEST"), toolMode, cleanedInput:content.query || "", routeMetadata };
      try{ this.processResult(result); }finally{ this.pendingRoute=previousRoute; }
    } catch (error) {
      if (conversationId === this.conversationId) this.requestFailed(error, this.lastInput, "CAPABILITY_REQUEST_FAILED", "That did not work.", "Nothing was opened or run.");
    } finally {
      this.setBusy(false);
      this.updateStatusBar();
    }
  }

  renderWebRequired(query="", reason="live_data"){
    // Asking for permission would be pointless when Wikipedia cannot answer this anyway.
    const limit = lookupLimit(query);
    if (limit) { this.renderMessage("assistant", LOOKUP_LIMIT_MESSAGES[limit], "aata"); return; }
    const card = this.widgets.create({
      type: "web_required",
      title: "Needs the internet",
      content: { query, reason, destination: webDestination(query, this.pendingRoute) }
    });
    this.askedCard = { id:card?.id, turn:this.interactionSequence };
    this.logCard(card, "AATA asked before looking something up online.");
    this.updateWidgetCounts();
  }

  // What a card in the chat asked, in words. The same line takes the card's place when it closes or after a reload.
  logCard(card, text) {
    if (card) card.words = text;
    this.pushChatLog({ role:"system", text, ts:Date.now() });
  }

  renderWeatherLocationRequired(query=""){
    const card = this.widgets.create({ type:"weather_location_required", title:"Weather", content:{ query } });
    this.logCard(card, "AATA asked which place to check the weather for.");
    this.updateWidgetCounts();
  }

  renderWeatherProviderMissing(query="", location=""){
    const card = this.widgets.create({ type:"weather_provider_missing", title:"Weather", content:{ query, location } });
    this.logCard(card, "AATA could not get the weather.");
    this.updateWidgetCounts();
  }

  renderClarification(action){
    const intent = this.pendingRoute?.intent || {};
    // A refusal is an answer, not a question, so it is plain text with nothing to press.
    if (["system.capability", "system.security"].includes(intent.category)) {
      this.renderMessage("assistant", refusalWords(intent, action.question), "aata");
      return;
    }
    if (action.plain) { this.renderMessage("assistant", action.question, "aata"); return; }
    // "AATA could not find that" tells and does not ask, so the next message is never joined to it.
    this.pendingClarification = action.note ? null : {
      id:uid("clarification"),
      question:action.question || "What should AATA do with this?",
      original:action.original || "",
      resumePrefix:action.resumePrefix || "",
      fill:action.fill || null,
      options:action.options || [],
      createdAt:Date.now(),
      expiresAt:Date.now() + 2 * 60 * 1000
    };
    const card = this.widgets.create({ type:"clarification", title:"Question", content:{ question: action.question, original: action.original, options: action.options || [], clarificationId:this.pendingClarification?.id || "" } });
    if (/^yes\b/i.test(action.options?.[0]?.label || "")) this.askedCard = { id:card?.id, turn:this.interactionSequence };
    this.logCard(card, `AATA ${action.note ? "said" : "asked"}: ${action.question}`);
    this.updateWidgetCounts();
    // A question with nothing to press is answered by typing, so the cursor is already in the box.
    if (this.pendingClarification && !action.options?.length) this.el.chatInput?.focus?.({ preventScroll:true });
  }

  requiresSCIConfirmation(route) {
    const kind = route?.action?.kind || "";
    if (kind === "plans_add" || route?.action?.ask) return true;
    const mutating = new Set(["calendar_add","calendar_recurrence","calendar_move","calendar_cancel","memory_delete","memory_archive","task_delete","tasks_clear_completed","tasks_clear_all","clear_all"]).has(kind);
    return Boolean(mutating && route?.tic?.requiresConfirmation);
  }

  // Finds the real item behind a card that asks first, so the card can name it. Returns null when
  // AATA asked something else instead ("Which one?", "Which day?") or there is nothing to do.
  settleConfirmation(action = {}, original = "") {
    const kind = action.kind, id = item => `id:${item.id}`;
    if (kind === "calendar_move") {
      const minutes = action.minutes || newLength(action.when);
      const plan = this.findMove(action.target, action.when, minutes);
      if (!plan) return null;
      const { item, isTask, from, date, time } = plan, at = isTask ? item.dueTime : item.time;
      if (from === date && !minutes && (!time || time === at)) { this.noteItems([item.id]); this.report("Calendar", `${item.title} is already on ${whenWords(date, at)}. Nothing was changed.`); return null; }
      return { ...(minutes ? { detail:`It takes ${minuteWords(minutes)}.` } : {}), action:{ ...action, ...(minutes ? { minutes } : {}), target:id(item), when:/ (?:later|earlier)$/.test(action.when) ? action.when : `${date}${time ? ` at ${formatClock(time)}` : ""}` }, item, question:from === date && (!time || time === at) ? `Change how long ${item.title} takes?` : `Move ${item.title} from ${from ? whenWords(from, time ? at : "") : "no date"} to ${dayWords(date, time)}?` };
    }
    if (kind === "calendar_cancel" || kind === "task_delete") {
      if (this.askBoth(action.text || action.target, "task_delete", ["active"])) return null;
      const all = /^them$/i.test(action.text || action.target || "") ? this.recentItems(["active", "completed"]) : [];
      if (all.length > 1) return { action, question:`Delete these ${all.length}?`, lines:all.map(item => `${item.title}, ${whenWords(item.dueDate || item.date, item.dueTime || item.time)}`) };
      const text = this.whichItem(action.text || action.target, { verb:kind === "task_delete" ? "delete" : "cancel", statuses:["active", "completed"], action:item => this.removeAction(item) });
      if (!text) return null;
      const real = this.removalKind(kind, text), event = real === "calendar_cancel";
      const item = event ? this.eventToCancel(text) : this.findTask("task_delete", text, "delete task", ["active", "completed"]);
      if (!item) return null;
      const date = item.dueDate || item.date;
      return { action:{ kind:real, [event ? "target" : "text"]:id(item) }, item, question:event && !item.taskId ? `${kind === "task_delete" ? "Delete" : "Cancel"} ${item.title} on ${dayWords(date, item.time)}?` : `Delete ${item.title}${date ? `, due ${dayWords(date, item.dueTime || item.time)}` : ""}?` };
    }
    if (kind === "memory_delete") {
      const node = this.findMemory(action.text);
      return node ? { action:{ ...action, text:id(node) }, question:"Delete this memory?", detail:node.title } : null;
    }
    if (kind === "calendar_add") {
      const event = this.calendar.parseEventText(action.text, action.eventType, action.date);
      if (event.valid && (action.date || !daySpan(action.text))) return { action, question:"Add this event?", detail:`${event.title}, ${dayWords(event.date, event.time)}${event.durationMinutes ? `, ${minuteWords(event.durationMinutes)}` : ""}` };
      if (event.title) { this.addCalendarEvent(action.text, action.eventType); return null; }
    }
    if (kind === "plans_add") {
      const plans = this.readPlans(action), [first] = plans;
      if (!plans.length) return { action, ...this.describeConfirmation(action, original) };
      if (plans.length === 1 && !first.date) {
        const rest = action.rest ? { rest:action.rest } : {};
        this.askDay(first.error || `Which day is ${first.title}${first.event ? "" : " due"}?`, first.text, (date, time) => date === "none" ? { kind:"task_add", text:first.text, date } : { kind:"plans_add", parts:[first.text], date, time, ...rest }, { noDate:!first.event, days:first.days });
        return null;
      }
      return { action, question:plans.length === 1 ? "Add this?" : `Add these ${plans.length}?`, lines:[...plans.map(plan => `${plan.title}, ${plan.date ? `${plan.event ? "" : "due "}${dayWords(plan.date, plan.time)}` : `no date yet${plan.vague ? ` (${plan.vague})` : ""}`}${plan.minutes ? `, ${minuteWords(plan.minutes)}` : ""}`), ...(action.rest ? [`AATA will ask about "${action.rest}" next.`] : [])] };
    }
    if (["task_done", "task_reopen", "task_rename", "task_priority"].includes(kind)) {
      const rename = kind === "task_rename", make = item => ({ ...action, [rename ? "target" : "text"]:id(item) }), statuses = kind === "task_reopen" ? ["completed"] : ["active"];
      const text = this.whichItem(rename ? action.target : action.text, { verb:"change", tasksOnly:kind !== "task_done", statuses, action:make });
      const item = text && (kind === "task_done" && resolveEntityReference([...this.tasks.tasks, ...this.calendar.data.events.filter(event => !event.taskId)], text, { fields:["title"], statuses }).match || this.findTask(kind, text, "change", statuses));
      if (!item) return null;
      return { action:make(item), item, question:{ task_done:`Mark ${item.title} done?`, task_reopen:`Put ${item.title} back on your list?`, task_rename:`Rename ${item.title} to ${action.text}?`, task_priority:`Make ${item.title} ${action.priority} priority?` }[kind] };
    }
    return { action, ...this.describeConfirmation(action, original) };
  }

  describeConfirmation(action = {}, original = "") {
    const question = {
      calendar_add:"Add this event?", calendar_recurrence:"Add this to your calendar, repeating?", memory_archive:"Archive this memory?", memory_create:"Save this to memory?",
      tasks_clear_completed:"Remove all finished tasks from the list?", tasks_clear_all:"Delete every task on your list, finished ones too?", clear_all:"Clear this chat and close every card? Your tasks, calendar and memory stay."
    }[action.kind] || "Do this?";
    if (["clear_all", "tasks_clear_completed", "tasks_clear_all"].includes(action.kind)) return { question };
    return { question, detail:action.text || action.target || original };
  }

  renderMissingRouteClarification(route, original, missing = []) {
    const first = missing[0] || "details";
    // A date that does not exist: the answer replaces it instead of being added behind it.
    if (first === "validDateTime" && route.action?.kind === "calendar_add" && this.calendar.parseEventText(route.action.text).title) { void this.addCalendarEvent(route.action.text, route.action.eventType); return; }
    const questions = {
      taskTitle: "What should the task say?",
      taskTarget: "Which task should AATA change?",
      memoryText: "What should AATA remember?",
      memoryTarget: "Which memory should AATA change?",
      eventTitle: "What should the calendar event be called?",
      validDateTime: "AATA did not understand that date or time. When should it be?",
      file: "Which uploaded file should AATA use?",
      query: "What should AATA look up?",
      widget: "No card like that is open. Which one should AATA use?"
    };
    const options = first === "taskTitle"
      ? [{ label:"Show my tasks", prompt:"show my tasks" }]
      : first === "file"
        ? [{ label:"Upload PDF", prompt:"upload pdf" }]
        : first === "taskTarget"
          ? [{ label:"Show my tasks", prompt:"show my tasks" }]
          : first === "memoryTarget"
            ? [{ label:"Open memory", prompt:"open memory" }]
        : [];
    const resumePrefixes = {
      taskTitle:"add task",
      memoryText:"remember",
      widget:"open"
    };
    this.renderClarification({ question:questions[first] || "AATA needs a bit more. What did you mean?", original, options, resumePrefix:resumePrefixes[first] || original });
    this.recordContextEvent("route_missing_input", { actionKind:route.action?.kind || "", missing, original });
  }

  renderSCIConfirmation(route, original, decision) {
    const settled = this.settleConfirmation(route.action, original);
    if (!settled) return;
    const { action, item, ...words } = settled;
    this.askToConfirm({ ...action, idempotencyKey:route.action?.idempotencyKey }, original, words, route, decision);
    if (item) this.noteItems([item.id]);
  }

  askToConfirm(action, original, words, route = {}, decision = {}) {
    const card = this.widgets.create({ type: "sci_confirmation", title: "Please confirm", content: { route:{ ...route, action }, original, decision, ...words } });
    this.askedCard = { id:card?.id, turn:this.interactionSequence };
    this.logCard(card, "AATA asked you to confirm.");
    this.updateWidgetCounts?.();
  }

  async confirmSCIAction(widgetId) {
    const rec = this.widgets.widgets.get(widgetId);
    const route = rec?.data?.content?.route;
    if (!route?.action) return;
    // With the fields open, yes means what is in the fields.
    const items = rec.data.content.editing ? this.widgets.readPlanForm(widgetId) : null;
    if (rec.data.content.editing && !items) return;
    const decision = rec?.data?.content?.decision;
    if (decision?.recommendationId) this.sci.recordFeedback(decision.recommendationId, "accept");
    this.widgets.close(widgetId);
    await this.executeLocal(items ? { ...route.action, items } : route.action, rec.data.content.original || "");
    this.updateSCISuggestion(this.sci.decide(SCI_TRIGGERS.USER_COMMAND));
  }

  modifySCIAction(widgetId) {
    const rec = this.widgets.widgets.get(widgetId);
    const original = rec?.data?.content?.original || "", action = rec?.data?.content?.route?.action;
    const plans = action?.kind === "plans_add" ? this.readPlans(action) : [];
    if (plans.length) {
      rec.data.content.editing = plans.map(({ event, title, date, time, minutes }) => ({ event, title, date:date || "", time:time || "", ...(minutes ? { minutes, takes:minuteWords(minutes) } : {}) }));
      this.widgets.refresh(widgetId);
      if (rec.element === this.el.chatMessages.lastElementChild) this.scrollChat(); else rec.element.scrollIntoView?.({ block:"nearest" });
      rec.element.querySelector("[name=title]")?.focus?.({ preventScroll:true });
      // On a phone the fields can be taller than the chat, so they start at the first one.
      if (rec.element.offsetHeight > this.el.chatMessages.clientHeight) rec.element.scrollIntoView?.({ block:"start" });
      return;
    }
    if (this.el.chatInput) {
      this.el.chatInput.value = original;
      this.resizeInput();
      this.updateRoutePreview();
      this.el.chatInput.focus();
    }
    this.widgets.close(widgetId);
  }

  // Cancel in the fields goes back to the question as it was.
  keepSCIAction(widgetId) {
    const rec = this.widgets.widgets.get(widgetId);
    if (!rec) return;
    rec.data.content.editing = null;
    this.widgets.refresh(widgetId);
    rec.element.querySelector("[data-sci-confirm]")?.focus?.({ preventScroll:true });
  }

  dismissSCIAction(widgetId) {
    const rec = this.widgets.widgets.get(widgetId);
    const decision = rec?.data?.content?.decision;
    if (decision?.recommendationId) this.sci.recordFeedback(decision.recommendationId, "dismiss");
    this.widgets.close(widgetId);
    // After "no", "it" still means the item the card was about.
    this.noteItems(this.recentItems().map(item => item.id));
    this.renderActionOutput("AATA", "Not changed", "Okay, nothing was changed.");
    if (rec?.data?.content?.route?.action?.rest) this.askRest(rec.data.content.route.action.rest);
    this.updateSCISuggestion(this.sci.decide(SCI_TRIGGERS.STANDBY_TICK));
  }

  renderLockInPlan(text="") {
    const active = (this.tasks.tasks || []).filter(t => t.status === "active");
    const first = active[0];
    const topic = text
      .replace(/^(\/lockin|start\s+lock\s*in|academic\s+lock\s*in|lock\s*in)/i, "")
      .replace(/\block\s*in$/i, "").replace(/^study sprint(?: plan)?$/i, "")
      .trim();
    // "Lock in for chemistry" is about chemistry, whatever is first on the list.
    const now = topic || first?.title || "Pick one thing and focus on it for 25 minutes";
    this.widgets.create({
      type: "study_route",
      title: "Study sprint plan",
      content: {
        progress: 0,
        completed: [],
        current: now,
        next: active.map(t => t.title).filter(title => title !== now).slice(0, 3)
      }
    });
  }

  renderSCINextAction(text="") {
    const snapshot = this.sci.snapshot() || {};
    const active = this.getRankedTasks();
    const next = snapshot.urgentDeadline || snapshot.nextTask || active[0] || null;
    const usefulState = Boolean(next || snapshot.weakTopic || snapshot.activeFile || snapshot.currentGoal);
    if (!usefulState) {
      this.renderClarification({
        question: "You have no tasks yet. What do you want to work on?",
        original: text,
        options: [
          { label: "Add a task", prompt: "add task " },
          { label: "Classwork", prompt: "help me decide what to do for classwork today" },
          { label: "Something easy", prompt: "give me an easy productive next step" }
        ]
      });
      return;
    }
    const due = topicsToReview(this.sci.state), name = snapshot.weakTopic?.topic || snapshot.weakTopic?.title || "";
    const topic = due.find(item => (item.topic || item.title) === name) || due[0], review = topic ? reviewWords(topic) : "";
    const fileTask = snapshot.activeFile?.fileName ? `Look at ${snapshot.activeFile.fileName} again` : "";
    // The snapshot holds a short copy without the day, so the day comes from the task itself.
    const task = active.find(item => item.id === next?.id), when = task?.dueDate ? `due ${whenWords(task.dueDate, task.dueTime)}` : "";
    const now = next?.title || review || fileTask || "Focus for 25 minutes";
    this.widgets.create({
      type: "study_route",
      title: "Do this next",
      content: {
        progress: 0,
        completed: [],
        current: now,
        detail: when ? `${when.charAt(0).toUpperCase()}${when.slice(1)}` : "",
        review: now === review,
        next: [...active.filter(t => t.id !== next?.id).slice(0, 3).map(t => t.title), review, fileTask].filter(item => item && item !== now).slice(0, 4)
      }
    });
    this.report("Next", `Do this next: ${now === review ? now.replace(/^Review: /, "review ") : now === "Focus for 25 minutes" ? "focus for 25 minutes" : now}${when ? `, ${when}` : ""}.`);
    this.updateWidgetCounts();
  }

  renderPriorityFocus(text="") {
    const snapshot = this.sci.snapshot() || {};
    const active = this.getRankedTasks().slice(0, 6);
    const picked = snapshot.urgentDeadline || snapshot.nextTask;
    // The study snapshot holds a short copy without the due date fields, so use the task itself.
    const priority = this.getRankedTasks().find(task => task.id === picked?.id) || active[0] || null;
    this.widgets.minimizeIrrelevantForFocus(priority?.title || snapshot.currentGoal || "");
    this.widgets.create({
      type: "priority_focus",
      title: "Top priority",
      content: {
        title: priority?.title || snapshot.activeFile?.fileName || "Nothing on your list yet",
        reason: priority ? "Picked from your deadlines and how important each task is." : "Add a task and AATA can tell you what to do first.",
        stats: [
          { label: "Tasks to do", value: this.getRankedTasks().length },
          { label: "Due", value: priority?.dueDate ? whenWords(priority.dueDate, priority.dueTime) : "No date" }
        ],
        actions: priority ? [
          { label: "Start focus", prompt: `start focus ${priority.title}` },
          { label: "Show my tasks", prompt: "show my tasks" }
        ] : [
          { label: "Add a task", prompt: "add task " },
          { label: "Show my tasks", prompt: "show my tasks" }
        ]
      }
    });
    this.updateWidgetCounts();
  }

  renderStrictDayPlan(text="") {
    const plan = buildDayPlan({ tasks:this.getRankedTasks(), calendar:this.calendar.data, tomorrow:/\btomorrow\b/i.test(text) });
    this.widgets.create({ type:"strict_plan", title:plan.title, updateKey:"strict_plan", content:plan });
    // A typed request shows this in the chat, also when the card was already open.
    this.toast(plan.plan.length ? `Here is your ${plan.title.toLowerCase()}.` : plan.reason, "success");
    this.updateWidgetCounts();
  }

  renderInputHistory() {
    const inputs = this.chatLog.filter(m => m.role === "user").slice(-30).map(m => m.text);
    this.widgets.create({ type:"input_history", title:"Past inputs", content:{ inputs } });
    this.updateWidgetCounts();
  }

  openGraphWidget(expression="") {
    const parsed = parseGraphExpressions(expression);
    // "Graph" with nothing to draw only brings back the one that is open, with its equations.
    const open = parsed.length ? null : [...(this.widgets.widgets?.values?.() || [])].find(rec => rec.type === "graph_widget");
    if (open) { this.widgets.bringForward(open.id); return; }
    const expressions = parsed.length ? parsed.map(text => ({ text })) : null;
    this.widgets.create({ type:"graph_widget", title:"Graph", pinned:false, content:{ expressions } });
    this.recordContextEvent("graph_opened", { expression, expressions: parsed, widgetType: "graph_widget" });
    this.updateWidgetCounts();
  }

  openLocationGlobe(location="", query="") {
    const place=String(location||"").trim();
    const parts=place.split(",").map(part=>part.trim()).filter(Boolean);
    const attempts=[place,parts.length>2?`${parts[0]}, ${parts.at(-1)}`:"",parts[0]||""].filter((value,index,list)=>value&&list.indexOf(value)===index);
    let focusLocation=place, resolved=null;
    for(const attempt of attempts){
      resolved=window.AATAGlobe?.resolvePlace?.(attempt)||null;
      if(resolved){focusLocation=attempt;break;}
    }
    if(place && !resolved){
      this.toast(`AATA could not find ${place}. Try a city, a country or a US state.`,"error");
      return null;
    }
    const label=resolved?.label||place||"Globe";
    const record=this.widgets.create({
      type:"location_globe",
      title:label,
     
      pinned:false,
      updateKey:"location_globe:active",
      content:{location:focusLocation,label,query:String(query||""),resolvedType:resolved?.type||"world"}
    });
    this.recordContextEvent("globe_opened",{location:place,label,widgetType:"location_globe"});
    this.updateWidgetCounts();
    return record;
  }

  renderLocationGlobeForRoute(result={}) {
    const route=this.pendingRoute||{};
    const routeLocation=route.intent?.params?.location||"";
    const location=String(routeLocation).trim();
    // The weather card has its own "Show on globe" button.
    if(!location || result.widget?.type==="weather")return null;
    return this.openLocationGlobe(location,route.originalInput||route.cleanedInput||result.widget?.content?.query||"");
  }

  openClaimVerifier(claim="") {
    const clean = String(claim || "").trim();
    if (!clean) {
      this.renderClarification({
        question: "What claim should AATA check? Type it below.",
        original: "verify claim",
        resumePrefix: "verify claim"
      });
      return;
    }
    this.widgets.create({
      type: "claim_verifier",
      title: "Check a claim",
      content: {
        claim: clean,
        verdict: "needs evidence",
        evidence: [{ text: "AATA has not looked anything up. Research reads Wikipedia articles about it and links to them. Asking the AI is faster, but it can be wrong." }],
        actions: [
          { label: "Research on Wikipedia", prompt: `/research ${clean}` },
          { label: "Ask the AI", prompt: `Is this true? ${clean}` }
        ]
      }
    });
    this.updateWidgetCounts();
  }

  openComparisonMatrix(text="") {
    const clean = String(text || "").trim();
    const columns = parseComparisonEntities(clean);
    const named = columns.join() !== "Option A,Option B";
    this.renderClarification(named ? {
      question: `Compare ${columns.join(" and ")}?`,
      original: clean,
      options: [
        { label: "Ask the AI", prompt: `compare ${columns.join(" vs ")}` },
        { label: "Research on Wikipedia", prompt: `/research compare ${columns.join(" vs ")}` }
      ]
    } : { question: "Which two things should AATA compare? Type them below, like: mitosis vs meiosis", original: "compare", resumePrefix: "compare" });
  }

  openTemplateGraphs() {
    const active = this.getRankedTasks().slice(0, 6);
    const completed = (this.tasks.tasks || []).filter(t => t.status === "completed").length;
    const deleted = (this.tasks.tasks || []).filter(t => t.status === "deleted").length;
    const total = (this.tasks.tasks || []).filter(t => t.status !== "deleted").length;
    const widgetState = this.widgets.getContextSnapshot?.() || {};
    const widgets = [
      {
        title: "Tasks",
        variant: "bar",
        headline: `${total} task${total===1?"":"s"}`,
        subhead: "on your list",
        bars: [
          { label: "To do", value: total - completed },
          { label: "Done", value: completed },
          { label: "Deleted", value: deleted }
        ]
      },
      widgetState.count ? {
        title: "Open cards",
        variant: "donut",
        headline: `${Number(widgetState.count || 0)}`,
        subhead: "cards",
        segments: [
          { label: "Open", value: Number(widgetState.visibleCount || 0), color: "#c7b88a" },
          { label: "Collapsed", value: Number(widgetState.minimizedCount || 0), color: "#a18cbc" }
        ],
        stats: [{ label: "pinned", value: Number(widgetState.pinnedCount || 0) }]
      } : null,
      active.length > 1 ? {
        title: "Task priority",
        variant: "line",
        headline: active[0].title,
        subhead: "comes first",
        points: active.map(t => Math.max(0, Math.min(100, Number(t.intelligenceScore || 0)))),
        footer: "Your tasks from most to least important. Higher means do it sooner."
      } : null,
    ].filter(Boolean);
    widgets.forEach(content => {
      this.widgets.create({
        type: "metric_graph",
        title: content.title,
        content
      });
    });
    this.updateWidgetCounts();
  }

  renderDerivativeConcept() {
    this.renderMessage("assistant", "A derivative is the instant rate of change: how fast something is moving at one exact point. On a graph, it is the slope of the tangent line there.", "sage_only", { routeTarget:"SAGE_RESPONSE" });
    this.widgets.create({
      type: "concept_graph",
      title: "Derivative",
      content: {
        concept: "Derivative",
        summary: "Slope at one point",
        equation: "f'(x) = instant slope",
        actions: [
          { label: "Quiz me", prompt: "quiz me on derivatives" }
        ]
      }
    });
    this.updateWidgetCounts();
  }

  renderUnreadableFileNotice(file, action = "study") {
    if (!file) return;
    this.recordContextEvent("file_unreadable", {
      fileId: file.fileId,
      fileName: file.fileName,
      action,
      extractionStatus: file.extractionStatus,
      extractionWarning: file.extractionWarning || ""
    });
    this.renderErrorCard(
      "FILE_TEXT_UNREADABLE",
      `AATA could not read enough text in ${file.fileName || "this file"}.`,
      "It may be a scan or a picture. Upload a PDF with text you can select."
    );
  }

  async renderFileTeach(fileId = null, focusTopic = null, { quiet = false } = {}) {
    const file = this.getActiveFile(fileId);
    if (!file) {
      this.renderClarification({ question:"Upload the PDF first?", original:"teach uploaded file", options:[{label:"Upload PDF", prompt:"upload pdf"}, {label:"Use notes", prompt:"upload notes"}] });
      return;
    }
    if (!file.canTeach) {
      this.renderUnreadableFileNotice(file, "teaching");
      return;
    }
    const studyFile = focusTopic ? scopeFileForStudy(file, { topic: focusTopic }) : file;
    const content = buildFileTeachContent(studyFile);
    // The card holds the key ideas. The AI writes the explanation, from the file.
    const writes = !quiet && !focusTopic && !this.busy && ["ready", "part"].includes(aiReadiness(AATA_AI.getAgentMode(), this.agentStatusCache?.agents?.sage?.status, this.agentStatusCache?.agents?.vera?.status).state);
    if (!quiet) this.report(`From ${file.fileName}`, writes ? "The key ideas are in the card. A short explanation comes next." : content.orientation || buildFileTeachingText(studyFile), "Explanation opened.");
    this.widgets.create({
      type: "file_teach",
      title: focusTopic ? `Review: ${focusTopic}` : `Explained: ${file.fileName}`,
      updateKey: `file_teach:${file.fileId}`,
      content
    });
    this.sci.state.resumeState = {
      version:1,
      mode:"teach",
      fileId:file.fileId,
      fileName:file.fileName,
      focusTopic:focusTopic || null,
      activeSection:content.activeSection || "orientation",
      updatedAt:Date.now()
    };
    await this.saveStudyState();
    this.recordContextEvent("file_teach_started", { fileId: file.fileId, fileName: file.fileName, canTeach: file.canTeach, focusTopic: focusTopic || null, conceptCount: (studyFile.concepts || []).length });
    this.updateWidgetCounts();
    if (writes) setTimeout(() => this.explainFile(), 0);
  }

  async explainFile() {
    if (this.busy) return;
    const typed = this.el.chatInput.value;
    this.el.chatInput.value = "explain this file in simple words";
    await this.sendMessage({ echo:false });
    if (typed && !this.el.chatInput.value) { this.el.chatInput.value = typed; this.resizeInput(); }
  }

  renderFileStudyPlanWidget(fileId = null) {
    const file = this.getActiveFile(fileId);
    if (!file) {
      this.renderClarification({ question:"Upload the PDF first?", original:"plan uploaded file", options:[{label:"Upload PDF", prompt:"upload pdf"}, {label:"Open tasks", prompt:"show tasks"}] });
      return;
    }
    if (!file.canTeach) {
      this.renderUnreadableFileNotice(file, "planning");
      return;
    }
    const plan = file.canTeach ? (file.studyPlan || []) : ["Upload a text-readable PDF or text export before making a real study plan."];
    this.report(`Study plan for ${file.fileName}`, buildFileStudyPlanText(file).replace(/^Study plan for .*\n+/, ""), "Study plan opened.");
    this.widgets.create({
      type: "study_route",
      title: "Study plan",
      content: {
        fileId: file.fileId,
        course: file.fileName,
        progress: 0,
        completed: file.extractionWarning ? [file.extractionWarning] : [],
        current: plan[0] || "Review extracted text",
        next: plan.slice(1, 5)
      }
    });
    this.recordContextEvent("file_plan_started", { fileId: file.fileId, fileName: file.fileName, canTeach: file.canTeach, planSteps: plan.length });
    this.updateWidgetCounts();
  }

  async renderFileDiagnosticQuiz(mode="diagnostic", fileId = null, scope = null, { fresh = false } = {}) {
    const file = this.getActiveFile(fileId);
    if (!file) {
      this.renderClarification({ question:"What should I quiz you from?", original:"quiz from file", options:[{label:"Upload PDF", prompt:"upload pdf"}, {label:"Use notes", prompt:"upload notes"}] });
      return;
    }
    if (!file.canTeach) {
      this.renderUnreadableFileNotice(file, "quizzing");
      return;
    }
    const studyFile = scope ? scopeFileForStudy(file, scope) : file;
    if (studyFile.scopeNotFound) {
      this.renderErrorCard("FILE_SCOPE_NOT_FOUND", studyFile.extractionWarning, "Choose a page, chapter or topic that is in the file.");
      return;
    }
    const scopeLabel = describeFileScope(scope), saved = file.quizSets?.[scopeLabel || "all"];
    const resume = this.sci.state.resumeState;
    const canResume = !fresh && canResumeFrom(resume, file.fileId, scopeLabel) && Array.isArray(resume.questions) && resume.questions.length && !resume.completedAt && !resume.questions.some(isOldPlainQuestion);
    let questions = canResume ? structuredClone(resume.questions) : !fresh && saved?.questions?.length ? restartQuestions(saved.questions, studyFile.weakTopicFlags) : [];
    if (!questions.length && looksLikeCodeFile(studyFile)) questions = buildAdaptiveFileQuestions(studyFile, mode);
    const writing = !questions.length;
    this.openQuizCard(file, { mode, scope, scopeLabel, questions, writing, resumed:canResume, startedAt:canResume ? resume.startedAt : 0 });
    // New questions were asked for, so the old quiz is not the one to go on with later.
    if (writing && canResumeFrom(resume, file.fileId, scopeLabel)) this.sci.state.resumeState = null;
    if (writing) void this.writeFileQuiz(file.fileId, studyFile, { mode, scope, scopeLabel, round:fresh ? Number(saved?.round || 0) + 1 : 0, before:fresh ? saved?.questions || [] : [] });
    else await this.saveStudyState();
    this.recordContextEvent("file_quiz_started", { fileId: file.fileId, fileName: file.fileName, mode, scope: scope || null, questionCount: questions.length, topics: (studyFile.concepts || []).slice(0, 8).map(c => c.term) });
    if (!this.standby?.active) {
      const line = this.renderActionOutput("FILE", "Quiz", writing
        ? `Writing questions from ${scopeLabel ? `${scopeLabel} in ` : ""}${file.fileName}. They show on the quiz card when they are ready.`
        : quizReadyWords(file, scopeLabel, questions));
      if (writing && line) { line.entry.look.writing = true; (this.quizLines ||= []).push({ key:quizCardKey(file.fileId, scopeLabel), ...line }); this.keepChat(); }
    }
    this.updateWidgetCounts();
  }

  // Shows the quiz card. While the questions are being written the card says so and stays usable.
  openQuizCard(file, { mode = "hard", scope = null, scopeLabel = "", questions = [], writing = false, resumed = false, startedAt = 0, title = "" } = {}) {
    this.foldFileCards(file.fileId, quizCardKey(file.fileId, scopeLabel));
    const currentQuestionId = (questions.find(question => !question.status || question.status === "unanswered") || questions[0])?.id || null;
    this.widgets.create({
      type: "file_quiz",
      title: title || quizTitle(file, scopeLabel),
      updateKey: quizCardKey(file.fileId, scopeLabel),
      content: {
        fileId: file.fileId,
        mode,
        fileName: file.fileName,
        sourceGrounded: Boolean(file.canTeach && file.chunks?.length),
        scope: scope || null,
        scopeLabel,
        weakTopics: file.weakTopicFlags || [],
        topics: (file.concepts || []).slice(0, 8).map(c => c.term),
        questions,
        writing,
        canRenew: mode !== "review" && !looksLikeCodeFile(file),
        resumed,
        currentQuestionId,
        actions: [
          { label:"Explain it", prompt:`teach me the uploaded file ${file.fileName}` }
        ]
      }
    });
    if (!writing) this.rememberQuiz(file, { mode, scope, scopeLabel, questions, currentQuestionId, startedAt });
  }

  rememberQuiz(file, { mode, scope, scopeLabel, questions, currentQuestionId, startedAt = 0 }) {
    this.sci.state.resumeState = {
      version:1,
      mode:"quiz",
      quizMode:mode,
      fileId:file.fileId,
      fileName:file.fileName,
      scope:scope || null,
      scopeLabel,
      questions:structuredClone(questions),
      currentQuestionId,
      startedAt:startedAt || Date.now(),
      updatedAt:Date.now(),
      completedAt:null
    };
  }

  // The summary, the lesson and another quiz on the same file have the answers in them, so they fold away while a quiz is open.
  foldFileCards(fileId, quizKey = "") {
    for (const record of [...(this.widgets.widgets?.values?.() || [])]) {
      if ((["file_workspace", "file_teach", "file_answer"].includes(record.type) || record.type === "file_quiz" && record.data?.updateKey !== quizKey) && record.data?.content?.fileId === fileId) this.widgets.toggleMinimize(record.id, true);
    }
  }

  // One writer per quiz: pressing "Quiz me" again while it works only brings the card back.
  writeFileQuiz(fileId, studyFile, options = {}) {
    this.quizWriters ||= new Map();
    const key = quizCardKey(fileId, options.scopeLabel);
    if (!this.quizWriters.has(key)) this.quizWriters.set(key, makeFileQuestions(studyFile, options)
      .then(made => this.fillQuizCard(fileId, key, made, options))
      .finally(() => this.quizWriters.delete(key)));
    return this.quizWriters.get(key);
  }

  // "Writing questions..." in the chat becomes what came of it.
  settleQuizLine(key, text) {
    for (const { node, entry } of (this.quizLines || []).filter(line => line.key === key)) {
      const words = node.querySelector(".reading-panel");
      if (words) words.textContent = text;
      entry.text = text;
      delete entry.look.writing;
    }
    this.quizLines = (this.quizLines || []).filter(line => line.key !== key);
    this.keepChat();
  }

  // The student tries the missed questions again, so this quiz is the one to go on with after a reload.
  async reopenQuiz(content = {}) {
    const resume = this.sci.state.resumeState;
    if (resume?.mode !== "quiz" || resume.fileId !== content.fileId || String(resume.scopeLabel || "") !== String(content.scopeLabel || "")) return;
    this.sci.state.resumeState = { ...resume, questions:structuredClone(content.questions), currentQuestionId:content.questions[content.activeQuestion]?.id || null, updatedAt:Date.now(), completedAt:null, closed:false };
    await this.saveStudyState();
  }

  // Puts finished questions on the card. The student may have closed it, so they are kept with the file too.
  async fillQuizCard(fileId, key, made, { mode = "hard", scope = null, scopeLabel = "", round = 0 } = {}) {
    const file = (this.sci.state.activeFiles || []).find(item => item.fileId === fileId);
    if (!file) return;
    if (made.written) file.quizSets = Object.fromEntries([...Object.entries(file.quizSets || {}).filter(([label]) => label !== (scopeLabel || "all")), [scopeLabel || "all", { questions:made.questions, round, writtenAt:Date.now() }]].slice(-6));
    this.settleQuizLine(key, made.questions.length ? quizReadyWords(file, scopeLabel, made.questions) : made.note || `AATA could not make questions from ${file.fileName}.`);
    const record = [...this.widgets.widgets.values()].find(item => item.data?.updateKey === key);
    if (record?.data.content?.writing) {
      const currentQuestionId = made.questions[0]?.id || null;
      Object.assign(record.data.content, { writing:false, questions:made.questions, note:made.note || "", currentQuestionId, activeQuestion:0 });
      this.widgets.refresh(record.id);
      this.widgets.persistPinned?.();
      if (made.questions.length) {
        this.rememberQuiz(file, { mode, scope, scopeLabel, questions:made.questions, currentQuestionId });
        this.toast("Your quiz is ready.", "success");
      }
    } else if (!record && made.written) this.toast(`Your quiz on ${scopeLabel || file.fileName} is ready. Press "Quiz me" to start it.`, "success");
    await this.saveStudyState();
    this.updateWidgetCounts();
  }

  // A quiz card that was closed while AATA was writing and then brought back. The questions may have come in the
  // meantime, so it does not wait for them forever.
  async resumeWaitingQuiz(data = {}) {
    const { writing, mode, fileId, scope } = data.content || {};
    if (writing && this.getActiveFile(fileId) && !this.quizWriters?.has(data.updateKey)) await this.renderFileDiagnosticQuiz(mode, fileId, scope || null);
  }

  // "Start now" on the waiting card: questions AATA makes itself. The better ones are still saved for next time.
  async startQuizWithoutAI(widgetId) {
    const content = this.widgets.widgets.get(widgetId)?.data?.content, file = content && this.getActiveFile(content.fileId);
    if (!content?.writing || !file) return;
    const questions = buildAdaptiveFileQuestions(content.scope ? scopeFileForStudy(file, content.scope) : file, "diagnostic");
    if (!questions.length) { this.toast("AATA found no full sentences to make questions from. The AI is still writing."); return; }
    Object.assign(content, { writing:false, questions, note:"", currentQuestionId:questions[0].id, activeQuestion:0 });
    this.widgets.refresh(widgetId);
    this.settleQuizLine(quizCardKey(file.fileId, content.scopeLabel), quizReadyWords(file, content.scopeLabel, questions));
    this.rememberQuiz(file, { ...content, startedAt:0 });
    await this.saveStudyState();
  }

  // Home's review button. It opens the questions about the topics that are due, from the file they came from.
  // "What are my weak topics", from the student's own quiz answers. The AI cannot see them.
  sayTopics() {
    const names = [...new Set(topicsToReview(this.sci.state).map(topic => topic.topic || topic.title))];
    this.report("Review", names.length ? `Topics to review, from your quiz answers:\n${names.slice(0, 8).join("\n")}${names.length > 8 ? `\nand ${names.length - 8} more` : ""}\nSay "start review" to practice them.` : NOTHING_TO_REVIEW);
  }

  async reviewWeakTopics() {
    const due = topicsToReview(this.sci.state), files = this.sci.state.activeFiles || [];
    if (!due.length) { this.report("Review", NOTHING_TO_REVIEW); return; }
    const fileOf = topic => files.find(file => file.canTeach && (file.fileId === topic.fileId || topic.fileName && file.fileName === topic.fileName));
    const file = due.map(fileOf).find(Boolean);
    if (!file) {
      const topic = due[0], name = topic.topic || topic.title;
      this.renderClarification({ question:topic.fileName ? `Add ${topic.fileName} again to review ${name}. AATA only keeps your newest files.` : `Add your notes about ${name} to review it.`, original:"review", options:[{ label:"Add file", prompt:"upload pdf" }] });
      return;
    }
    const topics = due.filter(topic => fileOf(topic) === file).map(topic => topic.topic || topic.title);
    const questions = reviewQuestions(file, topics, this.sci.state.learningAttempts || []);
    this.standby?.exit();
    if (!questions.length) { await this.renderFileDiagnosticQuiz("hard", file.fileId, { topic:topics[0] }); return; }
    const scopeLabel = topics.length === 1 ? topics[0] : "Review";
    this.openQuizCard(file, { mode:"review", scopeLabel, questions, title:topics.length === 1 ? `Review: ${topics[0]}` : "Review" });
    await this.saveStudyState();
    this.recordContextEvent("file_quiz_started", { fileId:file.fileId, fileName:file.fileName, mode:"review", scope:null, questionCount:questions.length, topics });
    this.updateWidgetCounts();
  }

  focusNextFileQuizQuestion(fileId = null) {
    const widgets = [...this.widgets.widgets.values()].filter(record => record.type === "file_quiz" && (!fileId || record.data?.content?.fileId === fileId));
    const record = widgets.sort((a, b) => Number(b.lastInteractedAt || b.createdAt || 0) - Number(a.lastInteractedAt || a.createdAt || 0))[0];
    if (!record) {
      this.renderFileDiagnosticQuiz("hard", fileId);
      return;
    }
    this.widgets.bringForward(record.id);
    if (record.data.content?.writing) { this.toast("AATA is still writing your questions."); return; }
    const next = (record.data.content?.questions || []).find(question => !question.status || question.status === "unanswered");
    if (!next) {
      this.toast("You finished this quiz.", "success");
      this.renderFileMasterySelector(fileId);
      return;
    }
    this.widgets.showQuizQuestion(record.id, record.data.content.questions.indexOf(next));
    const input = [...record.element.querySelectorAll("[data-quiz-answer]")].find(element => element.dataset.quizAnswer === String(next.id));
    input?.focus?.();
  }

  renderFileGroundedAnswer(fileId = null, query = "", scope = null, mode = "query") {
    const file = this.getActiveFile(fileId);
    if (!file) {
      this.renderClarification({ question:"Which file should AATA use?", original:query, options:[{label:"Upload PDF", prompt:"upload pdf"}] });
      return;
    }
    if (!file.canTeach) {
      this.renderUnreadableFileNotice(file, "answering from it");
      return;
    }
    const answer = buildGroundedFileAnswer(file, query, scope, mode);
    this.widgets.create({
      type:"file_answer",
      title:"File answer",
      updateKey:`file_answer:${file.fileId}:${String(query).toLowerCase().slice(0,80)}`,
      content:answer
    });
    this.renderActionOutput("FILE", `From ${file.fileName}`, answer.response);
    this.recordContextEvent("file_query_answered", { fileId:file.fileId, fileName:file.fileName, query, mode, scope:scope || null, notFound:answer.notFound, citations:answer.citations.map(item=>item.label) });
    this.updateWidgetCounts();
  }

  async recordQuizScore(fileId, topic, isCorrect, meta = {}) {
    const file = this.getActiveFile(fileId) || {};
    const entry = recordWeakTopicScore(this.sci.state, fileId, file.fileName || meta.fileName || "", topic, isCorrect, meta);
    const files = this.sci.state?.activeFiles || [];
    for (const item of files) {
      if (item.fileId === fileId) {
        item.weakTopicFlags = this.findWeakTopicFlags(item.concepts || [], item.fileName);
      }
    }
    if (!Array.isArray(this.sci.state.learningAttempts)) this.sci.state.learningAttempts = [];
    this.sci.state.learningAttempts.push({
      id:uid("attempt"),
      fileId,
      fileName:file.fileName || meta.fileName || "",
      topic:entry.topic,
      questionId:meta.questionId || "",
      question:meta.question || "",
      userAnswer:meta.userAnswer || "",
      expectedAnswer:meta.expectedAnswer || "",
      citation:meta.citation || "",
      score:Number(meta.score || 0),
      status:Number(meta.score || 0) >= 0.72 ? "correct" : Number(meta.score || 0) >= 0.45 ? "partial" : "weak",
      misconception:meta.misconception || "",
      correction:meta.correction || "",
      missedKeyPoints:Array.isArray(meta.missedKeyPoints) ? meta.missedKeyPoints.slice(0,8) : [],
      remediation:meta.remediation || "",
      gradingMode:meta.gradingMode || "deterministic",
      markedBy:meta.markedBy || "",
      mode:meta.mode || "diagnostic",
      createdAt:Date.now()
    });
    this.sci.state.learningAttempts = this.sci.state.learningAttempts.slice(-500);
    if (this.sci.state.resumeState?.mode === "quiz" && this.sci.state.resumeState.fileId === fileId && Array.isArray(meta.questions)) {
      const questions=structuredClone(meta.questions);
      const next=questions.find(question => !question.status || question.status === "unanswered");
      this.sci.state.resumeState = {
        ...this.sci.state.resumeState,
        questions,
        currentQuestionId:next?.id || null,
        updatedAt:Date.now(),
        completedAt:next ? null : Date.now()
      };
    }
    await this.saveStudyState();
    this.refreshWidgetsOfType("file_workspace");
    this.renderSCIDashboard(false);
    this.recordContextEvent("file_quiz_scored", {
      fileId,
      fileName: file.fileName || meta.fileName || "",
      topic: entry.topic,
      recallScore: entry.recallScore,
      status: entry.status,
      score: meta.score
    });
    return entry;
  }

  async gradeQuizAnswer(question = {}, userAnswer = "", content = {}) {
    const blank = question.type === "blank";
    if (blank && fitsBlank(question.answer, userAnswer)) return { ok:true, score:1, verdict:"correct", feedback:"Yes, that is the word in your notes." };
    const grade = await this.askForGrade(question, userAnswer, content);
    // One missing word can be checked without the AI too.
    return blank && !grade?.ok ? { ok:true, score:0.2, verdict:"weak", feedback:"That is not the word in your notes.", correction:question.answer } : grade;
  }

  async askForGrade(question, userAnswer, content) {
    try {
      return await AATA_AI.gradeStudyAnswer({
        file_id:content.fileId || "",
        question:question.question || "",
        expected_answer:question.answer || "",
        rubric:question.rubric || "",
        key_points:Array.isArray(question.keyPoints) ? question.keyPoints : [],
        source:question.source || "",
        user_answer:userAnswer,
        citation:question.citation || ""
      });
    } catch {
      return { ok:false, message:"AATA's backend did not answer, so your answer was not checked. Check that AATA is still running, then try again." };
    }
  }

  // A finished quiz comes back only with its chat after a reload: its score and the missed questions are on the card.
  async restoreStudyResume(reloaded=false) {
    const resume=this.sci.state.resumeState;
    if(!resume?.fileId || resume.completedAt && !(reloaded && resume.mode==="quiz") || resume.closed)return false;
    const file=this.getActiveFile(resume.fileId);
    if(!file?.canTeach)return false;
    if(resume.mode==="quiz" && Array.isArray(resume.questions) && resume.questions.some(isOldPlainQuestion))return false;
    if(resume.mode==="quiz" && Array.isArray(resume.questions) && resume.questions.length){
      this.foldFileCards(file.fileId, quizCardKey(file.fileId, resume.scopeLabel));
      this.widgets.create({
        type:"file_quiz",
        title:quizTitle(file, resume.scopeLabel),
        updateKey:quizCardKey(file.fileId, resume.scopeLabel),
        content:{
          fileId:file.fileId,
          mode:resume.quizMode || "diagnostic",
          fileName:file.fileName,
          sourceGrounded:true,
          scope:resume.scope || null,
          scopeLabel:resume.scopeLabel || "",
          weakTopics:file.weakTopicFlags || [],
          topics:(file.concepts || []).slice(0,8).map(concept=>concept.term),
          questions:structuredClone(resume.questions),
          currentQuestionId:resume.currentQuestionId || null,
          resumed:true,
          canRenew:resume.quizMode!=="review" && !looksLikeCodeFile(file),
          actions:[{label:"Explain it",prompt:`teach me the uploaded file ${file.fileName}`}]
        }
      });
      return true;
    }
    if(resume.mode==="teach"){
      await this.renderFileTeach(file.fileId,resume.focusTopic || null,{ quiet:true });
      return true;
    }
    return false;
  }

  renderFileMasterySelector(fileId = null) {
    const file = this.getActiveFile(fileId);
    if (!file) {
      this.renderClarification({ question:"Upload the file first?", original:"make this impossible to fail", options:[{label:"Upload PDF", prompt:"upload pdf"}, {label:"Open tasks", prompt:"show tasks"}] });
      return;
    }
    if (!file.canTeach) {
      this.renderUnreadableFileNotice(file, "mastery");
      return;
    }
    const now = Date.now();
    const reviewEntries = (this.sci.state.weakTopics || []).filter(item => item.fileId === file.fileId);
    const attempts = (this.sci.state.learningAttempts || []).filter(item => item.fileId === file.fileId);
    const dueReviews = reviewEntries.filter(item => Number(item.nextReviewAt || 0) <= now);
    this.widgets.create({
      type:"file_mastery",
      title:"Mastery",
      content:{
        fileId:file.fileId,
        fileName:file.fileName,
        summary:file.summary,
        stats:!attempts.length ? [] : [
          { label:"Topics you know", value:reviewEntries.filter(item => Number(item.recallScore ?? item.score ?? 0) >= 0.72).length, delta:`of ${(file.concepts||[]).length}` },
          { label:"Ready to review", value:dueReviews.length },
          { label:"Answers so far", value:attempts.length }
        ],
        aiMarked:attempts.some(item => item.markedBy === "ai"),
        reviewSchedule:reviewEntries.slice(0,5).map(item=>({
          topic:item.topic,
          score:Math.round(Number(item.recallScore ?? item.score ?? 0) * 100),
          dueAt:item.nextReviewAt || now,
          due:Number(item.nextReviewAt || 0) <= now
        })),
        actions:[
          { label:"Quiz me", prompt:"quiz me from this but dont go easy" },
          { label:"Explain it", prompt:"teach me this before my test" },
          { label:"Study plan", prompt:`make a study plan for the uploaded file ${file.fileName}` }
        ]
      }
    });
    this.updateWidgetCounts();
  }

  renderCheckIn(prompt="", options = {}) {
    const next = this.sci.snapshot()?.nextTask;
    // Build a grounded question with one-tap answers instead of an open-ended prompt.
    const built = buildCheckInPrompt({ prompt: String(prompt || "").trim(), ...options }, this.sci.state);
    this.widgets.create({
      type: "check_in",
      title: "Check-in",
      content: {
        prompt: built.prompt,
        options: built.options,
        subject: built.subject,
        checkInId: options.checkInId || "",
        lastCheckIn: null,
        goalSnapshot: next ? `Your next task: ${next.title}` : ""
      }
    });
  }

  recordCheckInResponse(checkInId, response = {}) {
    const id = String(checkInId || "").trim();
    const answered = String(response.status || "answered") === "answered";
    const list = Array.isArray(this.sci.state.checkIns) ? this.sci.state.checkIns : [];
    const entry = id ? list.find(item => String(item?.id || "") === id) : null;
    if (entry) {
      // Completing it stops isCheckInOverdue from resurfacing the same question forever.
      entry.completedAt = nowIso();
      entry.lastResponse = { choice: response.choice || "", note: response.note || "", at: entry.completedAt };
    }
    this.sci.persist();
    const label = response.choice ? String(response.choice).replace(/_/g, " ") : "";
    if (!answered) { return; }
    this.report("Check-in", label ? `Saved your check-in: ${label}.` : "Saved your check-in.");
    if (response.choice === "review" && this.el?.chatInput) {
      void this.submitPrompt("what should i work on next");
    }
    if (response.choice === "end") this.endFocus();
  }

  renderErrorCard(code, message, next, options = {}) {
    const route = this.pendingRoute || null;
    const error = explainError(code, message, next, options.command || "", route);
    // Trying again only makes sense for a question that went to the AI or the web.
    const canRetry = Boolean(route && !route.handledLocally && route.routeTarget !== "CODE_ACTION" && questionOf(route));
    const canUseVera = canRetry && (route.toolMode || "none") === "none" && route.agentMode === "sage_only" && !error.blocked && this.agentStatusCache?.agents?.vera?.status === "ready";
    const actions = [canRetry && "retry", canUseVera && "retry_vera", code === "FILE_TEXT_UNREADABLE" && "upload_different", "work_offline"].filter(Boolean);
    // Each problem sits under its own message. Only the same one twice in a row replaces the first.
    for (const card of this.widgets.findMatches("error_card")) if (card.element && card.element === this.el.chatMessages.lastElementChild && card.data?.content?.code === error.code) this.widgets.close(card.id);
    this.widgets.create({
      type:"error_card",
      title:"Problem",
      content:{
        code: error.code,
        message: error.message,
        next: error.next,
        detail: error.message === message ? "" : message,
        route,
        copyableCommand: error.command,
        actions
      }
    });
    this.pushChatLog({ role:"system", text:error.message, ts:Date.now() });
    this.updateWidgetCounts();
    if (error.blocked) void this.refreshAgentStatus({ force:true });
  }

  async retryFromError(widgetId, mode = "") {
    if (this.busy) { this.sayStillBusy(); return; }
    const rec = this.widgets.widgets.get(widgetId);
    const route = rec?.data?.content?.route || this.pendingRoute;
    const input = questionOf(route) || this.chatLog.filter(m => m.role === "user").at(-1)?.text || "";
    if (!input) return;
    mode ||= route?.agentMode || AATA_AI.getAgentMode();
    const isLatest = !rec?.element || rec.element === this.el.chatMessages.lastElementChild;
    this.widgets.close(widgetId);
    // The answer comes at the end of the chat, so an older question is asked there again.
    if (!isLatest) { this.interactionSequence += 1; this.renderMessage("user", route?.originalInput || input); }
    const conversationId = this.conversationId;
    this.pendingRoute = route;
    try {
      const toolMode=route?.toolMode || "none";
      const routeMetadata=authoritativeRouteMetadata({ ...(route?.routeMetadata || {}), executionId:uid("execution"), agentMode:mode, toolMode });
      routeMetadata.tic=enforcedToolTIC(routeMetadata.tic || route?.tic || {},toolMode,routeMetadata.executionId);
      const capabilityGrant=await this.issueCapabilityGrant(toolMode,input,routeMetadata,"error_retry");
      const result = await AATA_AI.sendMessage(input, { toolMode, agentMode: mode, sciContext: route?.sciContext || this.sci.snapshot(), routeMetadata, capabilityGrant });
      if (toolMode !== "none" && result?.ok !== false) this.webUsed();
      if (result?.ok !== false) this.aiAnswered();
      this.processResult(result);
    } catch (error) {
      if (conversationId === this.conversationId) this.requestFailed(error, route?.originalInput || input, "MODEL_REQUEST_FAILED", "AATA got no answer.", "Nothing was changed.");
    } finally {
      this.pendingRoute = null;
      this.setBusy(false);
      this.updateStatusBar();
    }
  }

  // A request that ended without an answer: stopped by the student, or something went wrong.
  requestFailed(error, question, code, message, next) {
    if (!error?.stopped) { this.renderErrorCard(code, error?.message || message, next); return; }
    this.renderSystemMessage("Stopped.");
    // The question goes back in the box to change or send again, unless something new is already there.
    if (question && !this.el.chatInput.value.trim()) {
      this.el.chatInput.value = question;
      this.resizeInput();
      this.updateRoutePreview();
    }
    // With a keyboard, ready to type. On a phone this would open the on-screen keys.
    if (globalThis.matchMedia?.("(pointer:fine)").matches) this.el.chatInput.focus();
  }

  stopAnswer() {
    // The second click of a double click on Send must not stop the answer it just asked for.
    if (Date.now() - this.busySince < 400) return;
    AATA_AI.cancelActiveRequest("message");
  }

  sayStillBusy() {
    clearTimeout(this.slowLookupTimer);
    this.setThinkingLine("Still answering your last message. Wait for it, or press the Stop button.");
  }

  // The line takes room at the bottom, so a chat that was at its end is moved up with it.
  setThinkingLine(text) {
    const area = this.el.chatMessages, atEnd = area.scrollHeight - area.scrollTop - area.clientHeight < 80;
    if (text) this.el.typingLabel.textContent = text;
    this.el.typingIndicator.classList.toggle("hidden", !this.busy);
    if (atEnd) this.scrollChat();
  }

  // With a file open, a question about something in it is answered from those pages, not from the AI's own head.
  // The AI gets the passages, and the answer says where they are from.
  useOpenFile(route, question, toolMode = "none") {
    const file = this.getActiveFile(), turn = this.interactionSequence, last = this.fileUse;
    let found = toolMode === "none" && file?.canTeach && file.fileId !== this.fileAside ? passagesFor(file, question) : null;
    // "Why?" and "explain it simpler" after an answer from the file are still about those passages.
    if (!found && toolMode === "none" && last?.turn === turn - 1 && last.fileId === file?.fileId && question.split(/\s+/).length <= 9 && /\b(?:it|that|this|they|them|simpler|shorter|more|why|how|again|example)\b/i.test(question)) found = last;
    const flags = { ...(route.contextFlags || route.routeMetadata?.contextFlags || {}), includeActiveFile:Boolean(found) };
    route.contextFlags = flags;
    if (route.routeMetadata) route.routeMetadata = { ...route.routeMetadata, contextFlags:flags };
    this.fileUse = found ? { ...found, fileId:file.fileId, turn, notRead:file.notRead || "" } : null;
    route.fileUse = this.fileUse;
    if (found) route.sciContext = { ...(route.sciContext || this.sci.snapshot()), activeFile:{ fileName:file.fileName, textPreview:found.text, notRead:file.notRead || "" } };
  }

  // The AI just answered, so "The AI is off" is old news.
  aiAnswered() {
    const mode = AATA_AI.getAgentMode(), { sage = {}, vera = {} } = this.agentStatusCache?.agents || {};
    if (aiReadiness(mode, sage.status, vera.status).state !== "ready") void Promise.resolve(this.refreshAgentStatus({ force:true })).then(() => { this.renderAIControl(); this.updateStatusBar(); });
  }

  // Web is for one message, and that message got its answer.
  webUsed() {
    if (!this.webMode) return;
    this.webMode = false;
    this.updateWebButton();
  }

  async runWeatherQuery(query="weather today", location=""){
    const conversationId=this.conversationId;
    const weatherQuery=location?`${query || "weather today"} in ${location}`:query;
    try{
      const routeMetadata=authoritativeRouteMetadata({ executionId:uid("execution"), type:"weather.lookup", routeTarget:"WEATHER_REQUEST", toolMode:"weather", confidence:1 });
      routeMetadata.tic=enforcedToolTIC({},"weather",routeMetadata.executionId);
      const capabilityGrant=await this.issueCapabilityGrant("weather",weatherQuery,routeMetadata,"weather_location");
      const result=await AATA_AI.sendMessage(weatherQuery,{ toolMode:"weather", agentMode:AATA_AI.getAgentMode(), routeMetadata, capabilityGrant });
      this.processResult(result);
    }catch(error){
      if(conversationId===this.conversationId)this.requestFailed(error,weatherQuery,"WEATHER_REQUEST_FAILED","AATA could not get the weather.","Check your internet connection, then ask again.");
    }finally{
      this.setBusy(false);
      this.updateStatusBar();
    }
  }

  pushChatLog(entry) {
    this.chatLog.push(entry);
    while (this.chatLog.length > 100) { this.chatLog.shift(); this.chatCut = true; }
    this.keepChat();
  }

  // Keeps the words of this chat in the browser, so a reload does not lose them.
  keepChat(thisTabOnly = false) {
    if (!this.chatLog?.length) return;
    const asked = this.busy || Boolean(this.pendingRoute && !this.pendingRoute.handledLocally);
    storeChat({
      id:this.conversationId, savedAt:Date.now(), turn:this.interactionSequence, log:this.chatLog, history:AATA_AI.history, route:this.lastRouteContext, cut:this.chatCut,
      waiting:asked && this.chatLog.at(-1).role === "user", home:Boolean(this.standby?.active), top:this.el.chatMessages?.scrollTop || 0
    }, thisTabOnly);
  }

  // Puts a kept chat back on the page. Only words come back: the cards with buttons are gone, so nothing old can run.
  restoreChat(chat) {
    const area = this.el.chatMessages, line = text => area.appendChild(this.messageNode("system", text));
    area.setAttribute("aria-live", "off"); // Or a screen reader would read the whole chat out again.
    if (chat.cut) line("Older messages of this chat were not kept.");
    chat.log.forEach((item, index) => {
      if (item.look?.writing) { item.text = "The quiz questions were not finished when AATA closed. Ask for the quiz again."; delete item.look.writing; }
      // The cards and the undo steps are gone after a reload, so a line does not offer them any more.
      if (item.role === "assistant" && item.look?.brief || item.look?.title) item.text = item.text.replace(/ Say "undo" to go on with (?:it|them)\.$/, "").replace("Ask about it here, or use the buttons on its card.", "Ask about it here.");
      area.appendChild(this.messageNode(item.role, item.text, item.look));
      if (item.role === "user" && (chat.log[index + 1]?.role || "user") === "user" && !(chat.waiting && index === chat.log.length - 1)) line("AATA showed a card here.");
    });
    this.chatLog = chat.log;
    this.chatCut = chat.cut;
    this.conversationId = chat.id;
    this.interactionSequence = chat.turn;
    this.lastRouteContext = chat.route;
    AATA_AI.history = chat.history;
    const last = chat.log.at(-1), end = chat.waiting ? "AATA was stopped before it answered this. Send it again if you still need it."
      : last.role === "system" && /^AATA (?:asked\b|said: .*\?$)/s.test(last.text) ? "That question is closed now. Nothing was changed." : "";
    if (end) { line(end); this.chatLog.push({ role:"system", text:end, ts:Date.now() }); }
    chat.shown = this.chatLog.length;
    area.scrollTop = chat.top;
    setTimeout(() => area.setAttribute("aria-live", "polite"), 1000);
  }

  // Home's button after AATA was opened again. The stored chat is read now: another tab may have cleared it.
  continueChat() {
    const chat = this.chatLog.length ? null : loadChat();
    if (!chat) { this.standby?.render(); this.toast("That chat was cleared.", "local"); return; }
    this.standby?.exit();
    this.restoreChat(chat);
    this.keepChat(true);
    this.scrollChat();
  }

  // A short plain message from AATA itself, such as "Moved chem test to Fri, Dec 25."
  renderActionOutput(source,label,text){
    this.standby?.exit();
    const look=source==="FILE"?{ title:label }:{ brief:true };
    const node=this.messageNode("assistant",text,look), entry={role:"assistant",text,ts:Date.now(),look};
    this.el.chatMessages.appendChild(node);
    this.pushChatLog(entry);
    this.scrollChat();
    return { node, entry };
  }

  // Says what just happened once: in the chat, or as a notice while home is showing.
  report(label,text,notice=text){
    if(this.standby?.active || this.screens?.current)this.toast(notice,"success");
    else this.renderActionOutput(notice===text?"AATA":"FILE",label,text);
  }

  renderMessage(role,text,agentMode=null,route=null,modelInfo=null){
    this.standby?.exit();
    const isAssistant=role==="assistant";
    let look;
    if(isAssistant){
      const label=String(modelInfo?.label || "").toLowerCase();
      const agent=label.startsWith("vera") || !label && agentMode==="vera_only" ? "VERA" : label.startsWith("sage") || !label && agentMode==="sage_only" ? "SAGE" : "AATA";
      const who=[{ SAGE:"SAGE, the quick AI", VERA:"VERA, the AI that takes longer and goes deeper" }[agent], modelInfo?.model].filter(Boolean).join(": ");
      const from=route?.fileUse && usesPassage(text, route.fileUse.text, questionOf(route) || route.originalInput) ? route.fileUse.label : "", notRead=route?.fileUse?.notRead || "";
      look={ agent, who, second:agentMode==="peer_review", from, notRead };
    }
    const wrapper=this.messageNode(role,text,look);
    this.el.chatMessages.appendChild(wrapper);
    this.pushChatLog({role,text,ts:Date.now(),...(look?{look}:{})});
    // On a phone an open card leaves an answer very little room, so the cards fold to their names.
    if(isAssistant && globalThis.window?.matchMedia?.("(max-width: 639px)")?.matches && document.body.classList.contains("has-right-cards") && !this.el.rightPanelBody?.contains?.(document.activeElement))this.widgets?.foldPanel?.(true);
    if(isAssistant)this.scrollToAnswer(wrapper); else this.scrollChat();
  }
  // One message as it looks in the chat, new or brought back. Every word in it is escaped here.
  messageNode(role,text,look={}){
    const wrapper=document.createElement("div"), isAssistant=role==="assistant", plain=isAssistant && Boolean(look.brief || look.title);
    wrapper.className=`chat-message ${role} ${isAssistant?"output-block":""}${plain?` action-output ${look.brief?"brief":""}`:""}`;
    if(!isAssistant)wrapper.innerHTML=`<div class="message-bubble"></div>`;
    else if(plain)wrapper.innerHTML=`${look.title?`<div class="output-kicker"><span>${escapeHtml(look.title)}</span></div>`:""}<div class="reading-panel"></div>`;
    else wrapper.innerHTML=`<div class="output-kicker ${escapeHtml(String(look.agent||"AATA").toLowerCase())}"><span${look.who?` title="${escapeHtml(look.who)}"`:""}>${escapeHtml(look.agent||"AATA")}</span>${look.second?`<i>second look at SAGE's answer</i>`:""}</div><div class="reading-panel"></div>`;
    const bubble=wrapper.querySelector(isAssistant ? ".reading-panel" : ".message-bubble");
    if(look.from || look.notRead){
      const from=document.createElement("p");
      from.className="answer-source";
      // A small AI says "the file does not mention it" even about pages it never got, so AATA says what was left out.
      from.textContent=[look.from && `The AI wrote this from ${look.from}. Check it against the file.`, look.notRead && `${look.notRead} The rest may say more.`].filter(Boolean).join(" ");
      wrapper.appendChild(from);
    }
    if(isAssistant && !plain) renderFormattedOutput(text, bubble);
    else bubble.textContent=text;
    return wrapper;
  }
  // A long answer is read from its start: the question stays at the top instead of the end showing first.
  scrollToAnswer(answer){
    const box=this.el.chatMessages, before=answer.previousElementSibling, start=before?.classList.contains("user") && before.offsetHeight<box.clientHeight/3 ? before : answer;
    this.scrollChat();
    const over=start.getBoundingClientRect().top-box.getBoundingClientRect().top-12;
    if(over<0)box.scrollTop+=over;
  }
  renderSystemMessage(text){ this.renderMessage("system", text); }
  scrollChat(){ this.el.chatMessages.scrollTop=this.el.chatMessages.scrollHeight; }
  resizeInput(){ const i=this.el.chatInput; if(!i)return; i.style.height="auto"; i.style.height=Math.min(i.scrollHeight,160)+"px"; this.markSendReady(); }
  // Send turns gold once there is something to send. It keeps its place in the Tab order either way.
  markSendReady(){
    const ready=Boolean(this.el.chatInput?.value.trim()) && !this.busy;
    this.el.sendButton?.classList.toggle("ready",ready);
    this.el.sendButton?.setAttribute("aria-disabled",String(!ready && !this.busy));
  }
  clearChat(clearWidgets=false){
    AATA_AI.cancelActiveRequest("message");
    this.widgets.closeInline();
    this.pendingClarification=null;
    this.el.chatMessages.innerHTML="";
    forgetChat();
    this.chatLog=[]; this.chatCut=false;
    AATA_AI.clearHistory();
    this.pendingRoute=null;
    this.lastRouteContext=null;
    this.lastPageUrl="";
    this.lastActionEvidence=null;
    this.contextJournal=[];
    this.routeAuditLog=[];
    this.lastRouteAudit=null;
    this.conversationId=uid("conversation");
    this.interactionSequence=0;
    this.lastItems=null; this.askedCard=null; this.undoneAt=null; this.touched=[]; this.fileUse=null;
    this.fileAside=this.sci.state.activeFiles?.[0]?.fileId || null;
    for(const change of this.undoList || [])change.turn=-2;
    // Timers that are going and pinned cards stay, unless the student asked to clear everything.
    const closed=clearWidgets ? { count:this.widgets.clear("all") } : this.closeLooseCards();
    this.standby?.enter("ready");
    const text=`Chat cleared.${closed.count?` ${closed.count} card${closed.count===1?"":"s"} closed.`:""}`;
    if(closed.count && closed.undo)this.toastUndo(text,closed.undo); else this.toast(text,"local");
  }
  setBusy(active, mode=AATA_AI.getAgentMode(), toolMode="none"){
    if(active && !this.busy)this.busySince=Date.now();
    this.busy=active;
    this.keepChat();
    clearTimeout(this.slowLookupTimer);
    document.body.classList.toggle("aata-processing", active);
    // The AI that is answering right now. Automatic is left open until the answer says who it was.
    document.body.dataset.answering = active ? ({ sage_only:"sage", vera_only:"vera", peer_review:"both" })[this.pendingRoute?.agentMode || mode] || "aata" : "";
    // While an answer is coming, Send is Stop.
    this.el.sendButton.classList.toggle("stop",active);
    this.el.sendButton.setAttribute("aria-label",active ? "Stop" : "Send");
    this.el.sendButton.title = active ? "Stop" : "";
    this.el.sendButton.querySelector("use")?.setAttribute("href",active ? "#icon-stop" : "#icon-arrow-up");
    this.markSendReady();
    this.setThinkingLine(active ? toolLoadingMessage(toolMode, this.pendingRoute?.agentMode || mode) : "");
    if(active && /^web_|^research$/.test(toolMode))this.slowLookupTimer=setTimeout(()=>this.setThinkingLine("Still working on it. Reading the articles and writing the answer can take a minute or more…"), toolMode==="research" ? 60000 : 15000);
  }
  updateWebButton(){
    this.el.webToggleBtn.classList.toggle("active",this.webMode);
    this.el.webToggleBtn.setAttribute("aria-pressed",String(this.webMode));
    this.el.webToggleBtn.querySelector("[data-web-label]").textContent = this.webMode ? "Web: next message" : "Web: off";
    this.updateStatusBar();
  }
  updateWidgetCounts(){
    const count=this.sideCardCount();
    this.el.widgetTotal.textContent=`${count} open card${count===1?"":"s"}`;
    this.widgets.renderTabs();
    this.refreshNumbers();
  }
  updateStatusBar(){
    this.el.statusCenter.textContent=[this.isFocusMode?"Focus session running.":"", `AI: ${formatMode(AATA_AI.getAgentMode())}.`, `Web is ${this.webMode?"on":"off"}.`].filter(Boolean).join(" ");
    this.renderActiveContextStrip();
    this.updateWidgetCounts();
  }
  renderActiveContextStrip(){
    const strip = this.el.activeContextStrip || document.getElementById("active-context-strip");
    if (!strip) return;
    // After "Clear chat" the file is put aside: AATA does not answer from it until it is opened again.
    const open = (this.sci.state.activeFiles || [])[0], file = open && open.fileId !== this.fileAside ? open : null;
    const task = this.getRankedTasks()[0];
    // Web and AI are already shown by their own buttons.
    const pills = [];
    if (file?.fileName) pills.push(`<span class="ctx-pill file" title="${escapeHtml(file.fileName)}">File: ${escapeHtml(truncateText(file.fileName, 28))}</span>`);
    // Home already lists the next task.
    if (task?.title && !this.standby?.active) pills.push(`<span class="ctx-pill task" title="${escapeHtml(task.title)}">Next: ${escapeHtml(truncateText(task.title, 28))}</span>`);
    strip.innerHTML = pills.join("");
  }
  updateSCISuggestion(decision=null){
    document.body.dataset.sciAction = decision?.action || "";
  }
  // One notice at a time. The newest is shown, but an error or one with Undo is not thrown away: a
  // plain notice waits for it, and if another important one comes it is shown again afterwards.
  // A notice with a way back stays longer, so there is time to press it.
  toastUndo(text,undo){ this.heldNotices ? this.heldNotices.push([text,"local",undo]) : this.toast(text,"local",undo); }
  toast(text,type="local",undo=null){
    if(this.heldNotices){this.heldNotices.push([text,type]);return;}
    const next={text,type,undo}, shown=this.shownNotice, matters=item=>Boolean(item?.undo || item?.type==="error");
    this.waitingNotices=(this.waitingNotices||[]).filter(item=>item.text!==text);
    if(matters(shown) && shown.text!==text){
      if(!matters(next)){ this.waitingNotices=[...this.waitingNotices.filter(matters),next]; return; }
      this.waitingNotices=[shown,...this.waitingNotices].slice(0,2);
    }
    this.showNotice(next);
  }
  // Takes back a notice that is no longer true, such as "Checking your answer" once the result is there.
  dropNotice(text){
    this.waitingNotices=(this.waitingNotices||[]).filter(item=>item.text!==text);
    if(this.shownNotice?.text===text)this.closeNotice?.();
  }
  showNotice(item){
    const {text,type,undo}=item, box=this.el.toastContainer, notice=document.createElement("div");
    clearTimeout(this.noticeTimer);
    this.shownNotice=item;
    const done=()=>{
      clearTimeout(this.noticeTimer); notice.remove(); this.shownNotice=null;
      const waiting=this.waitingNotices?.shift(); if(waiting)this.showNotice(waiting);
    };
    this.closeNotice=done;
    notice.className=`toast ${type}`; notice.textContent=text;
    if(undo){
      const button=document.createElement("button");
      button.type="button"; button.textContent="Undo";
      button.addEventListener("click",async()=>{ done(); const back=await undo(); if(back!==false)this.toast(typeof back==="string" ? back : "Brought back.","success"); });
      notice.append(button);
    }
    box.replaceChildren(notice);
    this.noticeTimer=setTimeout(done,undo?10000:type==="error"?7000:4000);
  }
}

const DAY_START = 8 * 60, DAY_END = 22 * 60, LATE = 21 * 60 + 30;

// A plan for one day: events at their real times, and tasks in the free time between them, most
// urgent first. It ends at 10 PM. Late at night it plans the next morning instead.
export function buildDayPlan({ tasks = [], calendar = {}, now = new Date(), tomorrow = false } = {}) {
  const today = dateKey(now), minute = now.getHours() * 60 + now.getMinutes();
  const night = minute < 5 * 60, late = minute >= LATE, next = tomorrow || late;
  const key = next ? dateKey(addDays(parseDateKey(today), 1)) : today;
  const start = next || night ? DAY_START : Math.ceil((minute + 5) / 5) * 5;
  const clock = value => formatClock(`${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`);
  const span = (from, to) => { const a = clock(from), b = clock(to), half = /\s?[AP]M$/i; return `${(a.match(half) || [""])[0] === (b.match(half) || [""])[0] ? a.replace(half, "") : a} - ${b}`; };
  const minutesOf = time => { const match = /^(\d{1,2}):(\d{2})/.exec(time || ""); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };
  const daysFrom = date => Math.round((parseDateKey(date) - parseDateKey(key)) / 86400000);

  const rows = [], allDay = [], busy = [];
  for (const item of dayItems(calendar, [], key, today)) {
    if (item.done) continue;
    const at = minutesOf(item.time), moment = ["deadline", "assignment"].includes(item.type);
    if (at === null) { allDay.push(moment ? `${item.title} (due)` : item.title); continue; }
    const end = Math.min(24 * 60, at + (moment ? 0 : item.minutes || 60));
    if (end < start) continue;
    rows.push({ at, time:item.minutes && !moment ? span(at, end) : clock(at), title:item.title, note:moment ? "Due" : item.place || "", kind:"event", type:item.type });
    // Ten minutes on each side, to get there and back.
    if (!moment) busy.push([at - 10, end + 10]);
  }

  // A test in the next three days gets study time, unless a task is already about it.
  const open = tasks.filter(task => task?.title && (!task.status || task.status === "active"));
  const jobs = open.map((task, index) => ({ title:task.title, date:task.dueDate || "", time:task.dueTime || "", minutes:Math.max(10, Math.min(180, Number(task.estimatedMinutes) || 25)), index }));
  for (let day = 0; day <= 3; day += 1) for (const item of dayItems(calendar, [], dateKey(addDays(parseDateKey(key), day)), today)) {
    const words = item.title.toLowerCase().match(/[a-z]{3,}/g) || [];
    if (item.type !== "test" || item.done || open.some(task => words.some(word => !["test", "quiz", "exam", "the"].includes(word) && task.title.toLowerCase().includes(word)))) continue;
    const at = minutesOf(item.time);
    if (day === 0 && (at === null || at <= start)) continue;
    jobs.push({ title:`Study for ${item.title}`, date:item.date, time:item.time, minutes:45, index:jobs.length, test:true });
  }
  const rank = job => { if (!job.date) return 8; const days = daysFrom(job.date); return days < 0 ? 0 : days <= 7 ? 1 + days / 10 : 9; };
  jobs.sort((a, b) => rank(a) - rank(b) || a.date.localeCompare(b.date) || (a.time || "24").localeCompare(b.time || "24") || a.index - b.index);
  const dueNote = job => {
    if (!job.date) return "";
    const days = daysFrom(job.date), at = job.time ? ` at ${formatClock(job.time)}` : "", when = parseDateKey(job.date);
    if (job.date < today) return `Late, was due ${formatDate(job.date)}`;
    if (job.date === today && job.time && minutesOf(job.time) < minute) return `Late, was due today${at}`;
    const day = job.date === today ? "today" : days === 0 || days === 1 && key === today ? (key === today ? "tomorrow" : "that day") : days < 7 ? new Intl.DateTimeFormat("en-US", { weekday:"long" }).format(when) : formatDate(job.date);
    return `${job.test ? "Test" : "Due"} ${day}${at}`;
  };

  const waiting = [];
  let blocks = 0;
  const free = (from, need) => {
    let at = from;
    for (const [begin, end] of [...busy].sort((a, b) => a[0] - b[0])) {
      if (end <= at) continue;
      if (begin - at >= need) break;
      at = end;
    }
    const stop = Math.min(DAY_END, ...busy.filter(([begin]) => begin >= at).map(([begin]) => begin));
    return stop - at >= need ? [at, stop] : null;
  };
  let cursor = start, first = null;
  for (const job of jobs) {
    let left = job.minutes, placed = false;
    while (left > 0 && blocks < 6) {
      const gap = free(cursor, Math.min(15, left));
      if (!gap) break;
      let length = Math.min(left, 50, gap[1] - gap[0]);
      // No scraps: a rest of a few minutes stays with this block when there is room for it.
      if (left - length > 0 && left - length < 15 && gap[1] - gap[0] >= left) length = left;
      const from = gap[0];
      rows.push({ at:from, time:span(from, from + length), title:job.title, note:placed ? "Continued" : dueNote(job), kind:"task" });
      first ||= job;
      blocks += 1; placed = true; left -= length;
      cursor = from + length + 10;
      if (left < 10) left = 0;
    }
    if (!placed) waiting.push(job.title);
  }
  rows.sort((a, b) => a.at - b.at || (a.kind === "event" ? -1 : 1));

  const reason = !rows.length && !allDay.length ? jobs.length ? `There is no free time left before ${clock(DAY_END)}.` : `You have no tasks, and nothing is in your calendar ${next ? "for tomorrow" : night ? "today" : "for the rest of today"}.`
    : night && !tomorrow ? `It is late, so this starts at ${clock(DAY_START)}, after you sleep.`
    : late && !tomorrow ? `It is late, so this plan is for tomorrow. It starts at ${clock(DAY_START)}.`
    : !jobs.length ? `You have no open tasks. This is what your calendar has ${next ? "tomorrow" : "today"}.`
    : blocks && !open.length ? "You have no open tasks, so this is time to study for what is coming up."
    : blocks ? `Your tasks, in the free time ${busy.length ? "around your calendar" : `before ${clock(DAY_END)}`}.` : `Your calendar is full, so your tasks do not fit ${next ? "tomorrow" : "today"}.`;
  const actions = [
    ...(first && !next && !night ? [{ label:"Start the first one", prompt:`start focus ${first.title}` }] : []),
    ...(jobs.length ? [{ label:"Show my tasks", prompt:"show my tasks" }] : [{ label:"Add a task", prompt:"add task " }])
  ];
  return { title:next ? "Plan for tomorrow" : "Plan for today", date:key, reason, plan:rows.map(({ at, ...row }) => row), allDay, waiting, actions };
}

function describeFileScope(scope = null) {
  if (!scope || typeof scope !== "object") return "";
  if (scope.pageStart) return scope.pageStart === scope.pageEnd ? `Page ${scope.pageStart}` : `Pages ${scope.pageStart}-${scope.pageEnd}`;
  if (scope.chapter) return `Chapter ${scope.chapter}`;
  if (scope.section) return `Section ${scope.section}`;
  if (scope.topic) return String(scope.topic);
  return "";
}

function fileStudySources(file = {}) {
  if (Array.isArray(file.chunks) && file.chunks.length) return file.chunks.map((chunk, index) => ({
    ...chunk,
    label: chunk.label || `Section ${index + 1}`,
    text: String(chunk.text || chunk.preview || ""),
    preview: String(chunk.preview || chunk.text || "").slice(0, 520)
  }));
  return (file.pages || []).map((page, index) => ({
    id: `page_${page.pageNumber || index + 1}`,
    label: `Page ${page.pageNumber || index + 1}`,
    pageStart: Number(page.pageNumber || index + 1),
    pageEnd: Number(page.pageNumber || index + 1),
    text: String(page.text || ""),
    preview: String(page.text || "").slice(0, 520)
  }));
}

export function scopeFileForStudy(file = {}, scope = null) {
  if (!scope || typeof scope !== "object") return file;
  const sources = fileStudySources(file);
  let selected = sources;
  if (scope.pageStart) {
    selected = sources.filter(item => {
      const start = Number(item.pageStart || item.pageEnd || 0);
      const end = Number(item.pageEnd || item.pageStart || start);
      return end >= Number(scope.pageStart) && start <= Number(scope.pageEnd || scope.pageStart);
    });
  } else if (scope.chapter || scope.section) {
    const marker = `${scope.chapter ? "chapter" : "section"} ${scope.chapter || scope.section}`.toLowerCase();
    const start = sources.findIndex(item => String(item.text || item.preview || "").toLowerCase().includes(marker));
    if (start >= 0) {
      selected = [];
      for (let index = start; index < Math.min(sources.length, start + 6); index += 1) {
        const body = String(sources[index].text || sources[index].preview || "").toLowerCase();
        if (index > start && /\b(?:chapter|section)\s+[a-z0-9.-]+/i.test(body) && !body.includes(marker)) break;
        selected.push(sources[index]);
      }
    } else selected = [];
  } else if (scope.topic) {
    const terms = studyQueryTerms(scope.topic);
    selected = sources
      .map(item => ({ item, score: terms.reduce((score, term) => score + (String(item.text || "").toLowerCase().includes(term) ? 1 : 0), 0) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(entry => entry.item);
  }
  const scopedText = selected.map(item => item.text).filter(Boolean).join("\n\n").trim();
  if (!selected.length || countWords(scopedText) < 8) {
    return {
      ...file,
      canTeach: false,
      scopeNotFound: true,
      scope,
      concepts: [],
      chunks: [],
      extractionWarning: `${describeFileScope(scope) || "That scope"} was not found in ${file.fileName || "the active file"}.${file.notRead ? ` ${file.notRead}` : ""}`
    };
  }
  let concepts = (file.concepts || []).filter(concept => {
    if (scope.pageStart && concept.sourcePage) return concept.sourcePage >= scope.pageStart && concept.sourcePage <= (scope.pageEnd || scope.pageStart);
    return selected.some(item => String(item.text || "").toLowerCase().includes(String(concept.term || "").toLowerCase()));
  });
  if (!concepts.length) concepts = citeFileConcepts(extractFileConcepts(scopedText, scopedText.split(/\n+/)), selected);
  const sentences = scopedText.split(/(?<=[.!?])\s+/).map(item => item.trim()).filter(Boolean);
  return {
    ...file,
    scope,
    chunks: selected,
    pages: (file.pages || []).filter(page => !scope.pageStart || (page.pageNumber >= scope.pageStart && page.pageNumber <= (scope.pageEnd || scope.pageStart))),
    concepts,
    weakTopicFlags: scope.topic ? [scope.topic] : (file.weakTopicFlags || []).filter(topic => concepts.some(concept => conceptMatchesWeakTopic(concept.term, topic))),
    textPreview: scopedText.slice(0, 8000),
    summary: sentences.slice(0, 5).join(" ") || file.summary,
    likelyTestPoints: concepts.slice(0, 6).map(concept => `Explain ${concept.term} using evidence from ${concept.sourceCitation || describeFileScope(scope)}.`)
  };
}

export function buildGroundedFileAnswer(file = {}, query = "", scope = null, mode = "query") {
  const scoped = scope ? scopeFileForStudy(file, scope) : file;
  const scopeLabel = describeFileScope(scope);
  if (scoped.scopeNotFound) {
    return { fileId:file.fileId, fileName:file.fileName || "Uploaded file", query, response:scoped.extractionWarning, notFound:true, scopeLabel, citations:[] };
  }
  const sources = fileStudySources(scoped);
  const terms = studyQueryTerms(query);
  const wholeDocumentOverview = /^(?:what does (?:(?:this|the)\s+)?(?:document|pdf|file) say|what(?:'s| is) (?:(?:this|the)\s+)?(?:document|pdf|file) about|(?:tell me|explain) what (?:(?:this|the)\s+)?(?:document|pdf|file) is about|(?:give me )?(?:an? )?overview of (?:(?:this|the)\s+)?(?:document|pdf|file)|what (?:is|are) (?:the )?(?:main idea|main points?|key points?) (?:of|in) (?:(?:this|the)\s+)?(?:document|pdf|file))[?.!]*$/i.test(String(query || "").trim());
  const relevantTerms = wholeDocumentOverview ? [] : terms;
  const summaryMode = mode === "summary" || wholeDocumentOverview || Boolean(scope?.pageStart || scope?.chapter || scope?.section) && /summari[sz]e|what does page/i.test(query);
  const ranked = sources.map(item => {
    const body = String(item.text || item.preview || "").toLowerCase();
    const termScore = relevantTerms.reduce((total, term) => total + (body.match(new RegExp(escapeRegex(term), "g")) || []).length, 0);
    const score = summaryMode ? (relevantTerms.length ? termScore : 1) : termScore;
    return { item, score };
  }).sort((a, b) => b.score - a.score);
  const matches = ranked.filter(entry => entry.score > 0).slice(0, summaryMode ? 4 : 3);
  if (!matches.length) {
    return {
      fileId:file.fileId,
      fileName:file.fileName || "Uploaded file",
      query,
      response:`I could not find that in ${file.fileName || "the active file"}.${file.notRead ? ` ${file.notRead}` : ""}`,
      notFound:true,
      scopeLabel,
      citations:[]
    };
  }
  const sentenceCandidates = matches.flatMap(({ item, score }) => {
    const sentences = String(item.text || item.preview || "").split(/(?<=[.!?])\s+|\n+/).map(sentence => sentence.trim()).filter(Boolean);
    const directScores = sentences.map(sentence => relevantTerms.reduce((total, term) => total + (sentence.toLowerCase().includes(term) ? 1 : 0), 0));
    return sentences.map((sentence, index) => {
      const direct = directScores[index];
      const neighbor = direct ? 0 : Math.max(directScores[index - 1] || 0, directScores[index + 1] || 0) * 0.75;
      const definition = /\b(?:means|refers to|is defined as|describes|separates)\b/i.test(sentence) ? 2 : 0;
      const explanatory = /\b(?:because|therefore|so that|helps?|allows?|requires?|matters|should|exposes?|corrects?)\b/i.test(sentence) ? 0.8 : 0;
      const genericSummary = /^summary\b/i.test(sentence) ? 4 : 0;
      const complete = /[.!?]["')\]]?$/.test(sentence);
      const sentenceScore = relevantTerms.length ? direct * 2 + neighbor + definition + explanatory - genericSummary - (complete ? 0 : 3) : score;
      return { sentence, item, score:sentenceScore, complete };
    }).filter(entry => entry.sentence.length >= 24);
  });
  const rankedSentences = sentenceCandidates
    .filter(entry => relevantTerms.length ? entry.score > 0 : summaryMode || entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((entry, index, all) => all.findIndex(other => other.sentence.toLowerCase() === entry.sentence.toLowerCase()) === index);
  const selectedSentences = [];
  for (const term of relevantTerms) {
    if (selectedSentences.some(entry => entry.sentence.toLowerCase().includes(term))) continue;
    const covering = rankedSentences.find(entry => entry.complete && entry.sentence.toLowerCase().includes(term) && !selectedSentences.includes(entry))
      || rankedSentences.find(entry => entry.sentence.toLowerCase().includes(term) && !selectedSentences.includes(entry));
    if (covering) selectedSentences.push(covering);
  }
  const sentenceLimit = summaryMode ? 5 : Math.min(4, Math.max(2, relevantTerms.length));
  const fillerSentences = [...rankedSentences.filter(entry => entry.complete), ...rankedSentences.filter(entry => !entry.complete)];
  for (const entry of fillerSentences) {
    if (selectedSentences.length >= sentenceLimit) break;
    if (!selectedSentences.includes(entry)) selectedSentences.push(entry);
  }
  const response = applyLocalOutputConstraints(selectedSentences.map(entry => entry.sentence).join(" ") || matches.map(entry => entry.item.preview).filter(Boolean).join(" "), query);
  return {
    fileId:file.fileId,
    fileName:file.fileName || "Uploaded file",
    query,
    response,
    notFound:false,
    scopeLabel,
    citations:matches.map(({ item }) => ({ label:item.label, pageStart:item.pageStart || null, pageEnd:item.pageEnd || null, snippet:String(item.preview || item.text || "").slice(0, 420) }))
  };
}

const ABOUT_THE_FILE = /\b(?:the|this|that|my|these|our) (?:\S+ )?(?:packet|notes?|handout|reading|pdf|file|document|article|slides?|worksheet|textbook|passage|text|page)\b/i;
const PLAIN_ASKING = new Set("many much people thing things explain describe define mean means meaning difference between example examples simple simpler easier short long make makes made happen happens happened can could would should will have has had you they them there then than into just really very some any most more help know think use used work works kind type types name called main point points idea ideas bullet bullets table detail details packet notes note handout reading article slides worksheet textbook passage text good bad first last important did done get got say said".split(" "));

// The parts of the open file that a question is about, or null when it is about something else.
export function passagesFor(file = {}, question = "", room = 2300) {
  const about = ABOUT_THE_FILE.test(question), all = studyQueryTerms(plainWords(question)), terms = all.filter(term => !PLAIN_ASKING.has(term)), parts = studyPassages(file).filter(part => String(part.text || "").trim());
  if (!parts.length || !terms.length && !about) return null;
  const root = word => word.length > 4 ? word.replace(/(?:ies|ing|ed|es|s|e|y)$/, "") : word;
  // "TVA" also stands for "Tennessee Valley Authority".
  const has = (text, term) => new RegExp(`\\b${escapeRegex(root(term))}`, "i").test(text) || /^[a-z]{2,5}$/.test(term) && new RegExp(`\\b${[...term].map(letter => `${letter.toUpperCase()}[a-z]+`).join(" (?:of |the |and |for )?")}\\b`).test(text);
  const scored = parts.map((part, index) => ({ part, index, hits:terms.filter(term => has(String(part.text), term)), small:all.filter(term => has(String(part.text), term)).length }));
  const covered = new Set(scored.flatMap(item => item.hits)), enough = terms.length && covered.size >= Math.max(1, Math.ceil(terms.length * 0.6));
  const best = Math.max(...scored.map(item => item.hits.length));
  let chosen = enough && best >= Math.min(terms.length, 2) ? scored.filter(item => item.hits.length).sort((a, b) => b.hits.length - a.hits.length || b.small - a.small).slice(0, 3) : [];
  if (!chosen.length && !about) return null;
  const whole = !chosen.length;
  if (whole) chosen = scored.slice(0, 12);
  // The best part comes whole. A question about the whole file gets the start of every part.
  let left = room;
  const kept = [];
  for (const item of chosen) {
    const text = String(item.part.text).replace(/\s+/g, " ").trim().slice(0, whole ? Math.max(180, Math.floor(room / chosen.length)) : left);
    if (left < 120 || !text) break;
    kept.push({ ...item, text }); left -= text.length;
  }
  kept.sort((a, b) => a.index - b.index);
  const label = kept[0].part.label, pages = [...new Set(kept.map(item => Number(item.part.pageStart) || 0).filter(Boolean))];
  const place = whole || !pages.length ? "" : pages.length === 1 ? `, page ${pages[0]}` : `, pages ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}`;
  return { text:kept.map(item => item.text).join("\n"), label:`${file.fileName || label}${place}`, whole };
}

// "From depression.pdf, page 2" is only said when the answer has words from there that were not in the question.
export function usesPassage(answer = "", passage = "", question = "") {
  const words = text => new Set((String(text).toLowerCase().match(/[a-z]{5,}|\d[\d,.]*\d|\d/g) || []).map(word => word.replace(/(?:es|s|ed|ing)$/, "")));
  const from = words(passage), asked = words(question);
  return [...words(answer)].filter(word => from.has(word) && !asked.has(word)).length >= 2;
}

function studyQueryTerms(value = "") {
  const stop = new Set([
    "what","where","why","when","which","who","how","does","did","is","are","was","were","be","been",
    "this","that","the","a","an","and","or","but","in","on","at","to","for","of","with","using","only",
    "my","your","its","their","document","file","pdf","page","pages","say","says","about","according","give",
    "summary","summarize","summarise","quiz","test","from","chapter","section","please","tell","exactly",
    "sentence","sentences","word","words","needed","need"
  ]);
  return [...new Set(String(value || "").toLowerCase().match(/\b[a-z0-9][a-z0-9'-]{2,}\b/g) || [])].filter(term => !stop.has(term));
}

function applyLocalOutputConstraints(value = "", query = "") {
  let text = String(value || "").replace(/\s+/g, " ").trim();
  const sentenceLimit = String(query || "").match(/\bexactly\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+sentences?\b/i);
  if (sentenceLimit) {
    const numberWords = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12 };
    const limit = Math.max(1, Math.min(12, Number(sentenceLimit[1]) || numberWords[sentenceLimit[1].toLowerCase()] || 1));
    const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g)?.map(sentence => sentence.trim()).filter(Boolean) || [];
    text = sentences.slice(0, limit).join(" ");
  }
  const wordLimit = String(query || "").match(/\b(?:under|at most|no more than)\s+(\d{1,4})\s+words?\b/i);
  if (wordLimit) {
    const limit = Math.max(1, Math.min(2000, Number(wordLimit[1])));
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length > limit) text = `${words.slice(0, limit).join(" ").replace(/[,:;]$/, "")}.`;
  }
  return text;
}

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Questions AATA can make without the AI: tracing code, or a missing word in a sentence from the notes.
export function buildAdaptiveFileQuestions(file = {}, mode = "diagnostic") {
  if (!file.canTeach) return [];
  if (looksLikeCodeFile(file)) return buildCodeTraceQuestions(file, mode);
  return buildBlankQuestions(file, mode === "hard" ? 8 : 6);
}

const COMMON_WORDS = new Set("all and any are but can did for get had has her him his how its let may new not now old one our out say see she the too two use was way who why yet you about above after again against almost along already also although always among another around because become becomes before began behind being below between both came cause caused causes change changes come comes could different does doing down during each early either enough even every example first found from gave give given goes going have having here however important inside instead into itself just keep kept known large last later least less like little long made main make makes making many mean means might more most mostly much must near need needed needs never next often once only other others over part parts people place places same second several should show shows since small some something still such take taken takes than that their them then there these they thing things this those three through time times together took toward under until upon used uses using usually very ways well went were what when where which while whole will with within without would your".split(" "));

// A sentence that makes sense alone: it starts like one, ends like one and is not a link or a heading.
function noteSentences(file = {}) {
  const found = [];
  let first = true;
  for (const source of studyPassages(file)) {
    let heading = "";
    for (const line of String(source.text || "").split(/\n+/)) {
      const value = line.trim();
      if (!value) continue;
      // The first line is the title: "AP Psych - Unit 2 memory".
      const title = first && !/[.!?:=]/.test(value) && countWords(value) <= 12;
      first = false;
      if (title) continue;
      if (isStudyHeading(value)) { heading = value.replace(/^#+\s*/, "").replace(/:$/, "").replace(/\s+notes?$/i, ""); continue; }
      for (const part of value.split(/(?<=[.!?])\s+(?=[^a-z\s])/)) {
        const text = part.replace(/^(?:[-*\u2022\u25aa]|\d{1,2}[.)])\s+/, "").trim();
        const count = countWords(text);
        if (count < 5 || count > 34 || /https?:|www\.|_{3,}|\.{4,}|\?$/.test(text) || /^AATA\b/.test(text) || /^(?:don'?t forget|remember to|reminder)\b|\b(?:quiz|test|homework) (?:is )?(?:on|due) (?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i.test(text)) continue;
        found.push({ text, heading, label:source.label, whole:/^[A-Z0-9"'(]/.test(text) && /[.!]["')]?$/.test(text) });
      }
    }
  }
  // A sentence that is on many pages is a header, a footer or a note to the reader.
  const seen = new Map();
  for (const item of found) seen.set(item.text, (seen.get(item.text) || 0) + 1);
  return found.filter(item => seen.get(item.text) < 3);
}

const NAMED_LINE = /^([A-Za-z][\w '\u2019()/-]{2,40}?)\s*(?::|=|\s[-\u2013]\s)/;

function bestBlank(sentence = "", terms = [], counts = new Map(), heading = "") {
  let best = null;
  // In "Encoding: getting it in" the word to know is what the line is about, so the blank goes after it.
  const named = NAMED_LINE.exec(sentence)?.[1].length || 0;
  for (const match of sentence.matchAll(/[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)+|\d[\d,.]*\d|\d|[A-Za-z][A-Za-z'-]+/g)) {
    // Leave symbols and formulas whole: a blank inside "ax^2" or "(b/2)" cannot be guessed.
    const before = sentence[match.index - 1] || " ", after = sentence[match.index + match[0].length] || " ";
    if (/[\w^=+*/(<>-]/.test(before) || /[\w^=+*/)<>%-]/.test(after)) continue;
    const word = match[0], lower = word.toLowerCase(), number = /^\d/.test(word);
    // A word from the heading is too easy, and it is what the question is listed under.
    if (/^(?:unit|chapter|page|section|lesson|part|figure|table)$/.test(lower)) continue;
    if (match.index === 0 || heading.includes(lower) || COMMON_WORDS.has(lower) || !number && word.length < 3) continue;
    let score = (number ? (word.length >= 3 ? 3 : 1) : 0) - (match.index < named ? 4 : 0);
    if (/^[A-Z]/.test(word)) score += 3;
    if (word.length >= 6) score += 1;
    if (word.length >= 8) score += 1;
    if (terms.some(term => term.split(/\s+/).includes(lower))) score += 1.5;
    if ((counts.get(lower) || 0) > 1) score += 0.5;
    if (/(?:ly|ing|ed)$/.test(lower) && !/^[A-Z]/.test(word)) score -= 2;
    if (!best || score > best.score) best = { word, score };
  }
  return best?.score >= 1 ? best.word : "";
}

export function buildBlankQuestions(file = {}, limit = 6, taken = []) {
  const all = noteSentences(file);
  // Notes with one fact on each line often have no full stops; then every line counts.
  const whole = all.filter(item => item.whole), pool = whole.length >= 3 && whole.length >= all.length / 2 ? whole : all;
  const terms = (file.concepts || []).map(concept => String(concept.term || "")).filter(Boolean);
  const weak = new Set((file.weakTopicFlags || []).map(topic => String(topic).toLowerCase()));
  const counts = new Map();
  for (const word of pool.map(item => item.text).join(" ").toLowerCase().match(/[a-z][a-z'-]+/g) || []) counts.set(word, (counts.get(word) || 0) + 1);
  const used = new Set(taken.map(text => String(text).toLowerCase()));
  const made = [];
  for (const item of pool) {
    if ([...used].some(text => text.includes(item.text.toLowerCase()))) continue;
    const answer = bestBlank(item.text, terms.map(term => term.toLowerCase()), counts, item.heading.toLowerCase());
    if (!answer) continue;
    used.add(item.text.toLowerCase());
    const blanked = item.text.replace(new RegExp(`(?<![\\w^])${escapeRegex(answer)}(?![\\w^])`, "gi"), "_____");
    const inside = term => new RegExp(`\\b${escapeRegex(term)}\\b`, "i");
    const concept = (file.concepts || []).find(entry => entry.term && inside(entry.term).test(blanked));
    // "Short term memory: holds about 7 items" is about short term memory.
    const before = (NAMED_LINE.exec(blanked)?.[1] || (blanked.match(/^(?!(?:it|they|this|that|these|those|there|he|she|we|you|one|some|many|most|the)\b)([A-Za-z][A-Za-z'-]*(?: [A-Za-z'-]+){0,2}?)\s+(?:\(|(?:is|are|was|were)\s)/i) || [])[1] || "").replace(/\s*\(.*$/, "");
    const name = concept?.term || (countWords(before) <= 5 && !before.includes("__") ? before.trim() : "") || item.heading || (blanked.match(/(?<=[a-z,] )[A-Z][a-z'-]{3,}(?: [A-Z][a-z'-]+)*|[A-Z][a-z'-]+(?: [A-Z][a-z'-]+)+|[A-Za-z][A-Za-z'-]{8,}/g) || []).find(word => !COMMON_WORDS.has(word.toLowerCase()) && !/(?:ly|ed|ing)$/.test(word)) || "Your notes";
    made.push({
      id: uid("quiz"), topic: name === name.toUpperCase() && name.length > 5 ? titleCase(name.toLowerCase()) : name.charAt(0).toUpperCase() + name.slice(1),
      type: "blank", difficulty: "medium", question: `Fill in the blank: ${blanked}`, answer, source: item.text, keyPoints: [answer.toLowerCase()],
      citation: concept?.sourceCitation || item.label || null, rubric: ""
    });
  }
  // Weak topics first, then sentences from the whole file instead of only its start.
  const first = made.filter(item => weak.has(item.topic.toLowerCase())).slice(0, limit);
  const rest = made.filter(item => !first.includes(item)), need = Math.min(limit - first.length, rest.length);
  for (let index = 0; index < need; index += 1) first.push(rest[Math.floor(index * rest.length / need)]);
  return first;
}

// Everything AATA can read in the file. The stored parts stop after a while in a long PDF; its pages go further.
function studyPassages(file = {}) {
  if (!file.scope && (file.pages || []).length) return buildFileChunks("", 145, file.pages, Infinity);
  return fileStudySources(file);
}

function quizTitle(file = {}, scopeLabel = "") {
  return `Quiz: ${scopeLabel || String(file.fileName || "").replace(/\.[a-z0-9]{1,5}$/i, "") || "your notes"}`;
}

function quizCardKey(fileId = "", scopeLabel = "") {
  return `file_quiz:${fileId}:${scopeLabel || "all"}`;
}

// Questions an older version saved that fit any file. They are not worth going on with.
function isOldPlainQuestion(question = {}) {
  return /^(?:What is the main claim or skill this file is trying to teach|What detail would likely show up on a test|Use .+ in a new example, then explain why the example fits|Explain .+ in your own words and name one source-supported detail|Compare .+ with .+\. What is one meaningful difference)/.test(String(question.question || ""));
}

// The same questions again with empty boxes, topics that need work first.
function canResumeFrom(resume, fileId, scopeLabel) {
  return resume?.mode === "quiz" && resume.fileId === fileId && String(resume.scopeLabel || "") === String(scopeLabel || "");
}

export function restartQuestions(questions = [], weakTopics = []) {
  const weak = new Set((weakTopics || []).map(topic => String(topic).toLowerCase()));
  const again = questions.map(question => ({ id:question.id, topic:question.topic, type:question.type, difficulty:question.difficulty, question:question.question, answer:question.answer, source:question.source || "", citation:question.citation, rubric:question.rubric || "", keyPoints:question.keyPoints || [], status:"unanswered" }));
  return again.sort((a, b) => Number(weak.has(String(b.topic || "").toLowerCase())) - Number(weak.has(String(a.topic || "").toLowerCase())));
}

// SAGE writes the questions from the notes and AATA checks each answer against them. When there are
// too few, or the AI is off, fill-in-the-blank questions from the same notes make up the rest.
export async function makeFileQuestions(file = {}, { round = 0, before = [] } = {}) {
  const words = Number(file.scope ? 0 : file.textWordCount) || countWords(studyPassages(file).map(item => item.text).join(" "));
  const count = words < 40 ? 3 : words < 90 ? 5 : words < 500 ? 6 : 8;
  let reply;
  try {
    reply = await AATA_AI.writeStudyQuestions({ file_id:String(file.fileId || "").slice(0, 200), parts:chooseQuizParts(file, round), count, avoid:before.map(item => String(item.question || "").slice(0, 300)).slice(0, 10) });
  } catch { reply = { ok:false, message:"AATA's backend did not answer." }; }
  const old = new Set(before.map(item => String(item.question || "").toLowerCase()));
  const questions = (reply?.ok && Array.isArray(reply.questions) ? reply.questions : []).filter(item => item?.question && item.answer && !old.has(String(item.question).toLowerCase())).map(item => ({
    id:uid("quiz"), topic:item.topic || "Your notes", type:"short_answer", difficulty:"medium", question:item.question, answer:item.answer, source:item.source || "", citation:item.citation || file.fileName || "Your notes", keyPoints:[], rubric:"", status:"unanswered"
  }));
  const written = questions.length;
  if (written < Math.min(5, count)) questions.push(...buildBlankQuestions(file, Math.min(5, count) - written, [...questions, ...before].map(item => item.source || "").filter(Boolean)));
  return { questions, written, note:written ? "" : `${questions.length ? "These are fill-in-the-blank questions from your notes. " : ""}${reply?.message || "The AI could not write questions from this file."}` };
}

function quizReadyWords(file, scopeLabel, questions) { return `Your quiz on ${scopeLabel || file.fileName} is ready: ${questions.length} question${questions.length === 1 ? "" : "s"}.`; }

// "Review: Light, from your photosynthesis quiz". A bare "Light" does not say what to do with it.
export function reviewWords(topic = {}) {
  const from = String(topic.fileName || "").replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[_-]+/g, " ").replace(/\s+(?:notes?|quiz)\s*$/i, "").trim();
  return `Review: ${topic.topic || topic.title}${from ? `, from your ${truncateText(from, 40)} quiz` : ""}`;
}

const NOTHING_TO_REVIEW = "Nothing to review right now. Topics come from your quiz answers, so add your notes and say \"quiz me on this file\".";
function topicsToReview(state = {}) {
  return (state.weakTopics || []).filter(topic => (topic?.topic || topic?.title) && (Number(topic.nextReviewAt || Infinity) <= Date.now() || Number(topic.recallScore ?? topic.score ?? 1) < 0.72));
}

// Questions about these topics: saved ones, ones answered before, then a missing word from the notes.
export function reviewQuestions(file = {}, topics = [], attempts = []) {
  const known = [
    ...Object.values(file.quizSets || {}).flatMap(set => set?.questions || []),
    ...attempts.filter(item => item.fileId === file.fileId || item.fileName && item.fileName === file.fileName).slice().reverse().map(item => ({ topic:item.topic, type:/^Fill in the blank/.test(item.question) ? "blank" : looksLikeCodeFile(file) ? "code_trace" : "short_answer", question:item.question, answer:item.expectedAnswer, citation:item.citation }))
  ].filter(item => item.question && item.answer && !isOldPlainQuestion(item));
  // The same sentence with another word left out is still the same question.
  const sentence = item => String(item.question || "").replace(/^Fill in the blank:\s*/i, "").replace(/_{3,}/g, item.answer || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const picked = [], has = (item, more = []) => [...picked, ...more].some(other => sentence(other) === sentence(item));
  const each = topics.length === 1 ? 5 : topics.length === 2 ? 3 : 2;
  for (const topic of topics.slice(0, 8)) {
    const name = String(topic).toLowerCase();
    const mine = known.filter(item => String(item.topic || "").toLowerCase() === name && !has(item)).filter((item, index, all) => all.findIndex(other => sentence(other) === sentence(item)) === index).slice(0, each);
    if (mine.length < Math.min(3, each)) {
      const scoped = scopeFileForStudy(file, { topic }), words = studyQueryTerms(topic);
      if (!scoped.scopeNotFound && !looksLikeCodeFile(file)) mine.push(...buildBlankQuestions(scoped, 12, mine.map(item => item.source || "").filter(Boolean)).filter(item => words.some(word => item.source.toLowerCase().includes(word)) && !has(item, mine)).slice(0, Math.min(3, each) - mine.length));
    }
    picked.push(...mine.map(item => ({ ...item, topic, citation:item.citation || file.fileName })));
  }
  return restartQuestions(picked.slice(0, 8)).map(item => ({ ...item, id:uid("quiz") }));
}

// The missing word, with small spelling slips allowed. A whole sentence with the word in it counts too.
export function fitsBlank(answer = "", typed = "") {
  const plain = value => String(value).toLowerCase().replace(/(\d),(?=\d{3})/g, "$1").replace(/[^\p{L}\p{N}.\s-]/gu, " ").replace(/\.(?!\d)/g, " ").replace(/-/g, " ").replace(/^\s*(?:the|an?)\s+/, "").replace(/\s+/g, " ").trim();
  const want = plain(answer), got = plain(typed);
  if (!want || !got) return false;
  if (got === want || got.replace(/s$/, "") === want.replace(/s$/, "")) return true;
  if (/\d/.test(want)) return ` ${got} `.includes(` ${want} `) && (got.match(/\d+/g) || []).length === (want.match(/\d+/g) || []).length;
  if (` ${got} `.includes(` ${want} `)) return !/\b(?:not|never|no|or)\b/.test(got);
  return want.length >= 5 && editDistance(want, got) <= (want.length >= 9 ? 2 : 1);
}

function editDistance(a = "", b = "") {
  let row = Array.from({ length:b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

const QUIZ_TEXT_LIMIT = 6000;
// The parts of a file the questions are made from, without contents pages and lists of sources. A short file goes whole. From a long one it takes
// weak topics first, then parts spread over the file, and another round takes other parts.
export function chooseQuizParts(file = {}, round = 0, limit = QUIZ_TEXT_LIMIT) {
  const parts = studyPassages(file).map((item, index) => ({ label:item.label, text:String(item.text || "").replace(/^(?:Source URL:|AATA could not read ).*$/gm, "").trim(), index })).filter((item, _index, all) => countWords(item.text) >= 5 && (all.length === 1 || !/^(?:references|bibliography|works cited|index|table of contents|contents)\b/i.test(item.text) && (item.text.match(/\.{4,}/g) || []).length < 3));
  const size = list => list.reduce((total, item) => total + item.text.length, 0);
  if (size(parts) <= limit && parts.length <= 10) return parts.map(({ label, text }) => ({ label, text }));
  const rich = parts.filter(item => (item.text.match(/[a-z)]{2,}[.!?](?:\s|$)/g) || []).length >= 2);
  const pool = rich.length >= 3 ? rich : parts;
  const weak = (file.weakTopicFlags || []).map(topic => String(topic).toLowerCase());
  const chosen = round ? [] : pool.filter(item => weak.some(topic => item.text.toLowerCase().includes(topic))).slice(0, 2);
  const count = Math.max(1, Math.min(8, Math.floor(limit / Math.max(1, size(pool) / pool.length)))), stride = pool.length / count;
  for (let step = 0; step < count; step += 1) {
    const item = pool[Math.floor(step * stride + (round * 0.381966 % 1) * stride) % pool.length];
    if (!chosen.includes(item) && size(chosen) + item.text.length <= limit) chosen.push(item);
  }
  return chosen.sort((a, b) => a.index - b.index).map(({ label, text }) => ({ label, text }));
}

function buildCodeTraceQuestions(file = {}, mode = "diagnostic") {
  const concepts = (file.concepts || []).slice(0, mode === "hard" ? 8 : 5);
  const snippets = codeSnippetsFromText(file.textPreview || file.summary || "");
  const base = concepts.length ? concepts : snippets.length ? [{ term: file.fileName || "Code", sourceSnippet: snippets[0] }] : [];
  return base.slice(0, mode === "hard" ? 8 : 5).map((concept, index) => {
    const snippet = snippets[index] || concept.sourceSnippet || file.textPreview || "";
    return {
      id: uid("quiz"),
      topic: concept.term || "Code",
      type: "code_trace",
      difficulty: index < 2 && mode !== "hard" ? "warmup" : "hard",
      question: snippet
        ? `Trace this code and explain what ${concept.term || "the selected part"} does:\n${snippet}`
        : `Explain what ${concept.term || "this code"} does and name one edge case.`,
      answer: concept.sourceSnippet || snippet || `Explain the role of ${concept.term || "the code"} and the output or side effect.`,
      citation: concept.sourceCitation || file.chunks?.[index]?.label || file.chunks?.[0]?.label || null,
      rubric: "A strong answer identifies the control flow, important variables, output or return value, and one edge case."
    };
  });
}

export function buildFileTeachContent(file = {}) {
  const sections = [];
  const concepts = (file.concepts || []).slice(0, 8);
  const weakTopics = file.weakTopicFlags || [];
  const chunks = file.chunks || [];
  sections.push({
    id: "orientation",
    title: "Summary",
    body: `${file.summary || "This file is ready for local study."}\n\nBy the end, you should be able to explain ${concepts.slice(0, 3).map(concept => concept.term).join(", ") || "the central claim"} without looking.`,
    prompts: [
      `State the point of ${file.fileName || "this file"} in one sentence.`,
      "Name one idea that seems testable."
    ]
  });
  sections.push({
    id: "concepts",
    title: weakTopics.length ? "Review these first" : "Key ideas",
    body: concepts.map(c => `${c.term}\n${c.definition || c.sourceSnippet || "Important idea from the file."}${c.sourceCitation ? `\nSource: ${c.sourceCitation}` : ""}`).join("\n\n"),
    prompts: concepts.slice(0, 4).map(c => `Explain ${c.term} without looking.`)
  });
  sections.push({
    id: "retrieval",
    title: "Test yourself",
    body: "Answer without looking. Then check your answer in the file.",
    prompts: buildAdaptiveFileQuestions(file, weakTopics.length ? "hard" : "diagnostic").slice(0, 5).map(q => `${q.question}${q.citation ? ` (${q.citation})` : ""}`)
  });
  sections.push({
    id: "practice",
    title: "Study steps",
    body: (file.studyPlan || []).join("\n"),
    prompts: ["Do the ones you missed again tomorrow.", "Stop when you can explain each idea without looking."]
  });
  return {
    fileId: file.fileId,
    fileName: file.fileName || "Uploaded file",
    sourceGrounded: Boolean(file.canTeach && chunks.length),
    orientation: file.extractionWarning ? `${file.extractionWarning} ${file.summary || ""}`.trim() : file.summary || "Teaching panel ready.",
    weakTopics,
    sections,
    citations: chunks.slice(0, 8).map(chunk => ({ label: chunk.label, snippet: chunk.preview, pageStart: chunk.pageStart || null, pageEnd: chunk.pageEnd || null })),
    actions: [
      { label: "Quiz", prompt: `quiz me from ${file.fileName || "this file"} but dont go easy` },
      { label: "Plan", prompt: `make a study plan for ${file.fileName || "this file"}` }
    ]
  };
}

export function buildFileTeachingText(file = {}) {
  if (!file.canTeach) {
    return [
      `I cannot honestly teach from ${file.fileName || "this PDF"} yet because AATA did not extract enough readable text.`,
      file.extractionWarning || "Scanned or compressed PDFs may need OCR or a text export.",
      "Best next move: upload a text-readable PDF, paste the notes as text, or export the PDF pages to selectable text."
    ].filter(Boolean).join("\n\n");
  }
  const concepts = (file.concepts || []).slice(0, 6);
  const quiz = buildAdaptiveFileQuestions(file, "diagnostic").slice(0, 4);
  const lines = [];
  if (file.extractionWarning) lines.push(`Source note: ${file.extractionWarning}`);
  lines.push(`Summary: ${file.summary || "This file is ready for local study."}`);
  lines.push("");
  lines.push("Core Concepts");
  for (const concept of concepts) {
    lines.push(`- ${concept.term}: ${concept.sourceSnippet || concept.definition || "Important idea from the file."}`);
  }
  lines.push("");
  lines.push("How To Learn It");
  for (const step of file.studyPlan || []) lines.push(`- ${step}`);
  lines.push("");
  lines.push("Active Recall");
  for (const prompt of file.activeRecall || []) lines.push(`- ${prompt}`);
  lines.push("");
  lines.push("Quick Check");
  for (const item of quiz) lines.push(`- ${item.question}`);
  lines.push("");
  lines.push("Next 25 Minutes");
  lines.push(`1. Read the summary and concept list for 5 minutes.`);
  lines.push(`2. Answer the quick check without looking for 10 minutes.`);
  lines.push(`3. Open the Quiz button and correct weak answers for 10 minutes.`);
  return lines.join("\n");
}

export function buildFileChunks(text, maxWords = 145, pages = [], limit = 160) {
  const chunks = [];
  const appendSource = (sourceText, pageNumber = null) => {
    // Cut between sentences, so no part starts or stops in the middle of one. Lines stay lines.
    const pieces = [];
    for (const line of String(sourceText || "").split(/\n+/)) {
      const sentences = line.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).filter(Boolean);
      sentences.forEach((sentence, index) => {
        const words = sentence.split(" ");
        for (let at = 0; at < words.length; at += maxWords) pieces.push({ text:words.slice(at, at + maxWords).join(" "), join:index || at ? " " : "\n" });
      });
    }
    const bodies = [];
    let body = "", size = 0;
    for (const piece of pieces) {
      const count = Math.max(countWords(piece.text), piece.text.split(" ").length);
      if (body && (size + count > maxWords || body.length + piece.text.length > 1790)) { bodies.push(body); body = ""; size = 0; }
      body += body ? piece.join + piece.text : piece.text;
      size += count;
    }
    if (body) bodies.push(body);
    bodies.forEach((value, index) => {
      const label = pageNumber
        ? `Page ${pageNumber}${bodies.length > 1 ? ` - Part ${index + 1}` : ""}`
        : `Section ${chunks.length + 1}`;
      chunks.push({
        id: uid("chunk"),
        label,
        pageStart: pageNumber || null,
        pageEnd: pageNumber || null,
        source: pageNumber ? "pdf" : "document",
        wordCount: countWords(value),
        preview: value.slice(0, 420),
        text: value.slice(0, 1800)
      });
    });
  };
  const usablePages = Array.isArray(pages) ? pages.filter(page => String(page?.text || "").trim()) : [];
  if (usablePages.length) {
    for (const page of usablePages) appendSource(page.text, Number(page.pageNumber || 0) || chunks.length + 1);
  } else {
    appendSource(text);
  }
  if (!chunks.length && text) {
    const body = String(text).replace(/\s+/g, " ").trim();
    chunks.push({ id: uid("chunk"), label: "Section 1", pageStart: null, pageEnd: null, source: "document", wordCount: countWords(body), preview: body.slice(0, 420), text: body.slice(0, 1800) });
  }
  // Pages are stored as well, so their parts can stop earlier.
  return chunks.slice(0, usablePages.length && Number.isFinite(limit) ? Math.min(60, limit) : limit);
}

// AATA keeps a limited number of pages. When some are left out, the student and the AI are told.
export function pagesNotRead(source = {}, kept = []) {
  const given = Array.isArray(source.pages) ? source.pages : [], last = list => Number(list.filter(page => String(page?.text || "").trim()).at(-1)?.pageNumber || 0);
  if (!given.length) return source.partial ? "AATA read only the first part of this file." : "";
  const read = last(kept) < last(given) ? last(kept) : given.length, total = Math.max(Number(source.pageCount) || 0, given.length);
  return read && read < total ? `AATA read the first ${read} of ${total} pages.` : "";
}

export function compactFilePages(pages = [], options = {}) {
  const maxPages = Math.max(1, Number(options.maxPages || 80));
  const maxCharsPerPage = Math.max(1000, Number(options.maxCharsPerPage || 12000));
  const maxTotalChars = Math.max(maxCharsPerPage, Number(options.maxTotalChars || 240000));
  const compact = [];
  let storedChars = 0;
  for (const page of Array.isArray(pages) ? pages.slice(0, maxPages) : []) {
    const sourceText = String(page?.text || "").replace(/\r/g, "").trim();
    if (!sourceText || storedChars >= maxTotalChars) continue;
    const remaining = maxTotalChars - storedChars;
    const text = sourceText.slice(0, Math.min(maxCharsPerPage, remaining)).trim();
    if (!text) continue;
    storedChars += text.length;
    compact.push({
      pageNumber: Number(page?.pageNumber || compact.length + 1),
      text,
      wordCount: Number(page?.wordCount || countWords(sourceText)),
      storedWordCount: countWords(text),
      truncated: Boolean(page?.truncated || text.length < sourceText.length)
    });
  }
  return compact;
}

function citeFileConcepts(concepts = [], chunks = []) {
  return concepts.map(concept => {
    const term = String(concept.term || "").toLowerCase();
    const snippet = String(concept.sourceSnippet || "").toLowerCase().slice(0, 80);
    // The place where it is explained, before a place that only names it, like a contents page.
    const told = String(concept.definition || "").toLowerCase().slice(0, 40);
    const chunk = told.length >= 24 && chunks.find(item => String(item.text || "").toLowerCase().includes(told)) || chunks.find(item => {
      const body = String(item.text || item.preview || "").toLowerCase();
      return (term && body.includes(term)) || (snippet.length >= 12 && body.includes(snippet));
    });
    return chunk ? { ...concept, sourceCitation: chunk.label, sourcePage: chunk.pageStart || null } : concept;
  });
}

export function refreshStoredStudyFileConcepts(file = {}) {
  const pageText = (file.pages || []).map(page => page?.text || "").filter(Boolean).join("\n");
  const chunkText = (file.chunks || []).map(chunk => chunk?.text || chunk?.preview || "").filter(Boolean).join("\n");
  const source = normalizeStudyText(pageText.length >= 40 ? pageText : chunkText.length >= 40 ? chunkText : file.textPreview || "");
  if (source.length < 40) return file;
  const concepts = citeFileConcepts(extractFileConcepts(source, source.split(/\n+/)), file.chunks || []);
  return concepts.length ? { ...file, concepts } : file;
}

function looksLikeCodeFile(file = {}) {
  const name = String(file.fileName || file.name || "").toLowerCase();
  const text = String(file.textPreview || file.text || file.summary || "");
  return /\.(java|py|js|ts|html|css|cpp|c|cs)$/.test(name) || codeSignal(text).readable && hasCodeLines(text);
}

// Maths notes have as many symbols as code. Only code has lines that end in ; or { or start like a program.
function hasCodeLines(text = "") {
  const lines = String(text).split(/\n/).filter(line => line.trim());
  const code = lines.filter(line => /[;{}]\s*$/.test(line) || /^\s*(?:(?:public|private|protected|static|import|from \w+ import|return|const|let|var|function|class \w+[ :({]|def \w+\s*\(|#include)\b|(?:if|for|while)\s*\(|(?:if|for|while|else|elif)\b.*:\s*$)/.test(line));
  return code.length >= Math.max(2, lines.length * 0.2);
}

function codeSignal(text = "") {
  const value = String(text || "");
  const lines = value.split(/\n/).filter(line => line.trim());
  const avgLength = lines.length ? lines.reduce((sum, line) => sum + line.length, 0) / lines.length : 0;
  const symbolCount = (value.match(/[{}();=+\-*/[\]<>:]/g) || []).length;
  const codeKeywordCount = (value.match(/\b(public|private|static|void|class|def|for|if|while|return|import|const|let|var|function|new)\b/g) || []).length;
  return {
    symbolCount,
    codeKeywordCount,
    codeLineCount: lines.length,
    avgLength,
    readable: symbolCount > 20 && lines.length > 8 && avgLength > 15 || codeKeywordCount >= 6
  };
}

function codeSnippetsFromText(text = "") {
  const lines = String(text || "").split(/\n/);
  const blocks = [];
  let current = [];
  for (const line of lines) {
    const codeish = /^\s*(public|private|protected|class|def|for|if|while|return|import|const|let|var|function|else|\})\b/.test(line) || /[{}();=]/.test(line);
    if (codeish) current.push(line);
    else if (current.length) {
      blocks.push(current.join("\n"));
      current = [];
    }
    if (current.length >= 8) {
      blocks.push(current.join("\n"));
      current = [];
    }
  }
  if (current.length) blocks.push(current.join("\n"));
  return blocks.map(block => block.trim()).filter(Boolean).slice(0, 8);
}

function conceptMatchesWeakTopic(conceptTerm = "", weakTopic = "") {
  const conceptTokens = expandedStudyTokens(conceptTerm);
  const weakTokens = expandedStudyTokens(weakTopic);
  if (!conceptTokens.size || !weakTokens.size) return false;
  for (const token of conceptTokens) {
    if (weakTokens.has(token)) return true;
  }
  const conceptText = String(conceptTerm || "").toLowerCase();
  const weakText = String(weakTopic || "").toLowerCase();
  return [...conceptTokens].some(token => token.length > 4 && weakText.includes(token)) ||
    [...weakTokens].some(token => token.length > 4 && conceptText.includes(token));
}

function expandedStudyTokens(value = "") {
  const tokens = new Set(String(value || "").toLowerCase().match(/\b[a-z0-9][a-z0-9'-]{2,}\b/g) || []);
  const stop = new Set(["the","and","for","that","with","this","from","into","your","about","file","topic","concept","review"]);
  for (const token of [...tokens]) {
    if (stop.has(token)) tokens.delete(token);
  }
  const groups = [
    ["respiration", "mitochondria", "atp", "cellular", "glycolysis", "krebs"],
    ["photosynthesis", "chloroplast", "chlorophyll", "light", "calvin"],
    ["derivative", "differentiation", "slope", "rate", "chain", "product", "quotient"],
    ["integral", "integration", "area", "antiderivative", "accumulation"],
    ["recursion", "recursive", "base", "case", "stack"],
    ["array", "list", "index", "element", "iteration"],
    ["function", "inverse", "domain", "range", "composition"]
  ];
  for (const group of groups) {
    if (group.some(token => tokens.has(token))) {
      for (const token of group) tokens.add(token);
    }
  }
  return tokens;
}

export function recordWeakTopicScore(state = {}, fileId = "", fileName = "", topic = "General", isCorrect = false, meta = {}) {
  if (!Array.isArray(state.weakTopics)) state.weakTopics = [];
  const cleanTopic = String(topic || "General").trim() || "General";
  const key = `${fileId || "global"}:${cleanTopic.toLowerCase()}`;
  const now = Number.isFinite(Number(meta.now)) ? Number(meta.now) : Date.now();
  const rawScore = typeof meta.score === "number" ? meta.score : isCorrect ? 1 : 0.25;
  const score = Math.max(0, Math.min(1, rawScore));
  let entry = state.weakTopics.find(item => item.key === key || (item.fileId === fileId && String(item.topic || "").toLowerCase() === cleanTopic.toLowerCase()));
  if (!entry) {
    entry = {
      key,
      topic: cleanTopic,
      fileId,
      fileName,
      recallScore: 0.68,
      attempts: 0,
      failures: 0,
      lastTestedAt: null,
      status: "developing",
      repetitions: 0,
      intervalDays: 0,
      easeFactor: 2.5,
      nextReviewAt: now
    };
    state.weakTopics.push(entry);
  }
  const previous = Number(entry.recallScore ?? entry.score ?? 0.68);
  const next = Math.max(0, Math.min(1, previous * 0.65 + score * 0.35));
  entry.fileName = fileName || entry.fileName || "";
  entry.recallScore = Number(next.toFixed(2));
  entry.score = entry.recallScore;
  entry.attempts = Number(entry.attempts || 0) + 1;
  entry.failures = Number(entry.failures || 0) + (score >= 0.72 ? 0 : 1);
  entry.lastTestedAt = now;
  entry.lastScore = Number(score.toFixed(2));
  entry.status = entry.recallScore < 0.5 ? "weak" : entry.recallScore < 0.72 ? "developing" : "mastered";
  entry.lastQuestion = meta.question || entry.lastQuestion || "";
  scheduleSpacedReview(entry, score, now);
  state.weakTopics = state.weakTopics
    .sort((a, b) => Number(a.nextReviewAt || Infinity) - Number(b.nextReviewAt || Infinity) || Number(a.recallScore ?? 1) - Number(b.recallScore ?? 1))
    .slice(0, 80);
  return entry;
}

export function scheduleSpacedReview(entry = {}, score = 0, now = Date.now()) {
  const normalized = Math.max(0, Math.min(1, Number(score) || 0));
  let repetitions = Math.max(0, Number(entry.repetitions || 0));
  let intervalDays = Math.max(0, Number(entry.intervalDays || 0));
  let easeFactor = Math.max(1.3, Number(entry.easeFactor || 2.5));

  if (normalized < 0.72) {
    repetitions = 0;
    intervalDays = normalized < 0.45 ? 0.25 : 0.75;
    easeFactor = Math.max(1.3, easeFactor - (normalized < 0.45 ? 0.2 : 0.1));
  } else {
    repetitions += 1;
    if (repetitions === 1) intervalDays = 1;
    else if (repetitions === 2) intervalDays = 3;
    else intervalDays = Math.max(4, Math.round(Math.max(1, intervalDays) * easeFactor));
    easeFactor = Math.max(1.3, Math.min(3, easeFactor + (normalized >= 0.9 ? 0.08 : normalized >= 0.8 ? 0.03 : -0.05)));
  }

  entry.repetitions = repetitions;
  entry.intervalDays = Number(intervalDays.toFixed(2));
  entry.easeFactor = Number(easeFactor.toFixed(2));
  entry.nextReviewAt = now + Math.round(intervalDays * 86400000);
  return entry;
}

function buildFileStudyPlanText(file = {}) {
  if (!file.canTeach) return buildFileTeachingText(file);
  const plan = file.studyPlan || [];
  const tasks = file.generatedTasks || [];
  const lines = [`Study plan for ${file.fileName || "uploaded file"}`];
  if (file.extractionWarning) lines.push(`Source note: ${file.extractionWarning}`);
  lines.push("");
  plan.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
  if (tasks.length) {
    lines.push("");
    lines.push("Tasks to add");
    tasks.slice(0, 4).forEach(task => lines.push(`- ${task.title}`));
  }
  return lines.join("\n");
}

// Home. The box to type in sits exactly in the middle, with the date above it and today below it.
// When a chat starts the box slides down to the bottom of the page.
class StandbyManager {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.clockTimer = null;
  }

  enter() {
    const from = this.boxTop();
    const wasActive = this.active;
    this.active = true;
    document.body.classList.add("aata-standby-active");
    this.app.el.homeBtn?.setAttribute("aria-current", "page");
    this.app.renderActiveContextStrip();
    this.render();
    clearInterval(this.clockTimer);
    this.clockTimer = setInterval(() => this.updateClock(), 1000);
    const scroller = document.querySelector(".chat-console");
    if (scroller) scroller.scrollTop = 0;
    if (!wasActive && this.shown) this.slideFrom(from);
    this.shown = true;
    // On a touch screen this would open the keyboard over the page.
    if (!window.matchMedia("(pointer: coarse)").matches) this.app.el.chatInput?.focus({ preventScroll:true });
  }

  exit() {
    if (!this.active) return;
    const from = this.boxTop();
    this.active = false;
    clearInterval(this.clockTimer);
    document.body.classList.remove("aata-standby-active");
    this.app.el.homeBtn?.removeAttribute("aria-current");
    this.app.renderActiveContextStrip();
    this.slideFrom(from);
  }

  boxTop() { return document.querySelector(".command-input-wrapper")?.getBoundingClientRect().top; }

  // Moves the box from where it was to where it is now.
  slideFrom(from) {
    const form = this.app.el.commandInputForm;
    const distance = Number(from) - Number(this.boxTop());
    if (!form?.animate || !Number.isFinite(distance) || Math.abs(distance) < 4 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    form.animate([{ transform:`translateY(${distance}px)` }, { transform:"none" }], { duration:560, easing:"cubic-bezier(.22,1,.36,1)" });
  }

  runningTimer() {
    return this.app.widgets?.getContextSnapshot?.().activeTimers?.find(timer => timer.remaining > 0) || null;
  }

  timerWords(timer) { return `${timer.paused ? "paused, " : ""}${formatStandbyDuration(timer.remaining)}`; }

  render() {
    const { homeTop, homeBelow } = this.app.el;
    if (!this.active || !homeTop || !homeBelow) return;
    const app = this.app;
    const hour = new Date().getHours();
    const greeting = hour < 5 ? "Up late?" : hour < 12 ? "What's first today?" : hour < 18 ? "What are you working on?" : "What's left for tonight?";
    const last = !app.chatLog.length && Boolean(loadChat());
    const canGoBack = app.chatLog.length > 0 || (app.widgets.widgets.size > 0 && window.matchMedia("(max-width: 999px)").matches);
    const aiNote = app.aiProblem === "AI is off" ? "The AI is off. Open the Ollama app to ask questions. Tasks, calendar, memory and timers still work."
      : app.aiProblem === "AATA is not running" ? "AATA has stopped. Double-click the Start AATA file again."
      : app.aiProblem ? "Some answers will not work yet. Press the button at the top to see why." : "";
    const icon = name => `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
    const top = `<p class="home-date"><span data-standby-date></span><span data-standby-clock></span></p>
      <h2>${greeting}</h2>
      ${aiNote ? `<p class="home-note" role="status"${/^AI is off$|^AATA is not running$/.test(app.aiProblem) ? " data-says-all" : ""}>${aiNote}</p>` : ""}
      ${last ? `<button type="button" class="home-back" data-standby-action="continue">${icon("arrow-left")}Continue last chat</button>` : canGoBack ? `<button type="button" class="home-back" data-standby-action="back">${icon("arrow-left")}Back to your chat</button>` : ""}`;
    const intro = app.settings.introDone === false ? `<p class="home-intro">AATA is a study helper that runs on this computer. Two AIs answer: SAGE is quick, VERA takes longer and goes deeper.</p>` : "";
    const below = `${intro}${this.todayStrip(icon)}
      <div class="home-tools" role="group" aria-label="Tools">
        ${[["Focus timer","focus-25","clock"],["Graph","graph","curve"],["Formula","formula","sigma"],["Plan my day","plan","route"],["All tools","tools","grid"]]
          .map(([label, action, name]) => `<button type="button" data-standby-action="${action}">${icon(name)}<span>${label}</span></button>`).join("")}
      </div>`;
    // Home is drawn again every half minute. Leave it alone when nothing changed, or the button a
    // keyboard user is on would lose focus.
    if (this.drawn !== top + below) {
      const focused = homeBelow.contains(document.activeElement) && document.activeElement.dataset;
      const again = focused && (focused.taskToggle ? `[data-task-toggle="${CSS.escape(focused.taskToggle)}"]` : focused.eventToggle ? `[data-event-toggle="${CSS.escape(focused.eventToggle)}"]` : focused.standbyAction ? `[data-standby-action="${focused.standbyAction}"]` : "");
      if (homeTop.dataset.drawn !== top) { homeTop.innerHTML = top; homeTop.dataset.drawn = top; }
      homeBelow.innerHTML = below;
      this.drawn = top + below;
      if (again) homeBelow.querySelector(again)?.focus({ preventScroll:true });
    }
    this.updateClock();
  }

  // Today in at most four lines, and one line of small links. Only what is really there.
  todayStrip(icon) {
    const app = this.app, today = dateKey(new Date());
    const { rows, more, next } = homePlan(app.calendar.data, app.tasks.tasks, today, app.getRankedTasks());
    const line = item => {
      const when = item.late ? `Late, ${formatDate(item.date)}` : item.done ? "Done" : comingWords(item, today);
      const mark = item.canTick
        ? `<button type="button" class="tick${item.done ? " done" : ""}" data-${item.kind}-toggle="${escapeHtml(item.id)}" aria-pressed="${item.done}" aria-label="${escapeHtml(`${item.done ? "Mark not done" : "Mark done"}: ${item.title}`)}">${icon("check")}</button>`
        : `<i class="event-mark ${escapeHtml(item.type)}" aria-hidden="true"></i>`;
      return `<li class="${item.done ? "done" : ""}${item.late ? " late" : ""}">${mark}<span class="today-title">${escapeHtml(item.title)}</span>${when ? `<span class="today-when">${escapeHtml(when)}</span>` : ""}</li>`;
    };
    const links = [];
    const link = (name, label, action, extra = "") => links.push(`<button type="button"${extra ? ` class="running"` : ""} data-standby-action="${action}">${icon(name)}<span>${escapeHtml(label)}</span>${extra}</button>`);
    const timer = this.runningTimer();
    if (timer) link("clock", timer.title || "Timer", "active-timer", `<b data-standby-timer></b>`);
    const file = (app.sci.state.activeFiles || [])[0];
    if (file?.canTeach) link("paperclip", `Quiz me on ${truncateText(file.fileName, 26)}`, "quiz-file");
    const review = topicsToReview(app.sci.state);
    if (review.length) link("refresh", review.length === 1 ? `Review ${truncateText(review[0].topic || review[0].title, 26)}` : `${review.length} topics to review`, "review");
    const waiting = (app.memoryCandidates || []).filter(item => item.status === "pending").length;
    if (waiting) link("brain", `${waiting} memor${waiting === 1 ? "y" : "ies"} to approve`, "memories");
    const empty = next ? `Nothing left today. Next is ${next.title}, ${whenWords(next.date, next.time)}.` : `Nothing planned. Tell AATA what you have to do, like "bio essay due Friday".`;
    return `<section class="home-today" aria-labelledby="home-today-title">
        <header><h3 id="home-today-title">Today</h3><button type="button" data-standby-action="calendar">${more ? `${more} more in Calendar` : "Open calendar"}</button></header>
        ${rows.length ? `<ul>${rows.map(line).join("")}</ul>` : `<p>${escapeHtml(empty)}</p>`}
        ${links.length ? `<div class="today-links">${links.join("")}</div>` : ""}
      </section>`;
  }

  updateClock() {
    if (!this.active) return;
    const now = new Date();
    const set = (selector, text) => { const node = document.querySelector(selector); if (node && node.textContent !== text) node.textContent = text; };
    set("[data-standby-clock]", new Intl.DateTimeFormat([], { hour:"numeric", minute:"2-digit" }).format(now));
    set("[data-standby-date]", new Intl.DateTimeFormat([], { weekday:"long", month:"long", day:"numeric" }).format(now));
    const timer = this.runningTimer();
    if (Boolean(timer) !== Boolean(document.querySelector("[data-standby-timer]"))) this.render();
    else if (timer) set("[data-standby-timer]", this.timerWords(timer));
  }
}

function formatStandbyDuration(seconds = 0) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function localDateTimeMs(dateValue, timeValue = "") {
  const date = String(dateValue || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const time = /^\d{1,2}:\d{2}/.test(String(timeValue || "")) ? String(timeValue).slice(0, 5) : "09:00";
  return new Date(`${date}T${time}:00`).getTime();
}

function renderFormattedOutput(text, container) {
  if (!container) return;
  container.innerHTML = `<div class="structured-output">${minimalMarkdown(text)}</div>`;
}

// Maths between $ signs, without taking "$5 and $10" for a formula: it must not start or end with a space, a
// digit may not follow it, and ordinary words mean it is a sentence.
const INLINE_MATH = /(?<![\\$\w])\$(?![\s$])([^$\n]{0,200}[^$\s\\])\$(?![\w$])/g;
function looksLikeMath(source) {
  const words = source.replace(/\\(?:text|mathrm|operatorname)\{[^}]*\}|\\[a-zA-Z]+/g, " ");
  if (/[a-z]{3,}/i.test(words.replace(/\b(?:sin|cos|tan|log|lim|max|min|sec|csc|cot)\b/g, ""))) return false;
  return /[\\^_=<>+*/]|^-?\d*[a-z]$|^[a-z]\([a-z\d]+\)$/i.test(source);
}

function mathMarkup(source, displayMode, written) {
  try {
    if (!globalThis.window?.katex?.renderToString) return escapeHtml(written);
    return globalThis.window.katex.renderToString(source.trim(), { displayMode, throwOnError:true, strict:false, trust:false, maxSize:20 });
  } catch { return escapeHtml(written); }
}

// What the AI writes, as page content. Everything is escaped first, so an answer can never become a tag or
// a script. Finished pieces wait in `blocks` until the end, so nothing inside them is changed again.
export function minimalMarkdown(text) {
  const blocks = [];
  const keep = html => `\u0000${blocks.push(html) - 1}\u0000`;
  let safe = String(text ?? "").replace(/\u0000/g, "").replace(/\r\n?/g, "\n")
    .replace(/```([\s\S]*?)(?:```|$)/g, (_, code) => keep(`<pre class="code-block output-code"><code>${escapeHtml(code.replace(/^[\w+#-]+\n/, "").trim())}</code></pre>`))
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`))
    .replace(/\$\$([^$]{1,2000}?)\$\$|\\\[([\s\S]{1,2000}?)\\\]/g, (all, dollars, brackets) => keep(mathMarkup(dollars ?? brackets, true, all)))
    .replace(/\\\(([^\n]{1,400}?)\\\)/g, (all, source) => keep(mathMarkup(source, false, all)))
    .replace(INLINE_MATH, (all, source) => looksLikeMath(source) ? keep(mathMarkup(source, false, all)) : all)
    .replace(/\\\$/g, "$");
  safe = escapeHtml(safe);
  // Only links to Wikipedia articles, which AATA adds under an answer, become clickable.
  safe = safe.replace(/\[([^\[\]\n]{1,200})\]\((https:\/\/[a-z-]{2,12}\.wikipedia\.org\/wiki\/[\w%:,/.~-]+)\)/g, (_, title, url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${title}</a>`));
  safe = safe.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)/g, "<strong>$1</strong>");
  safe = safe.replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g, "<em>$1</em>");
  safe = safe.replace(/(?<![A-Za-z_])_(?=[^\s_])([^_\n]{0,200}[^\s_])_(?![\w])/g, "<em>$1</em>");
  let html = markdownBlocks(safe.split("\n"));
  // A kept piece can hold another one, such as code inside a link's title.
  for (let depth = 0; depth < 3; depth += 1) html = html.replace(/\u0000(\d+)\u0000/g, (_, index) => blocks[Number(index)] || "");
  return html;
}

const LIST_LINE = /^(\s*)([-*+\u2022]|\d{1,4}[.)])\s+(\S.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;

function markdownBlocks(lines) {
  const html = [];
  let sectionOpen = false, index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1] || outputHeading(line);
    if (heading) {
      if (sectionOpen) html.push("</section>");
      html.push(`<section class="output-section"><h4>${heading.replace(/^<strong>(.*)<\/strong>$/, "$1")}</h4>`);
      sectionOpen = true; index += 1;
      continue;
    }
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) { html.push("<hr>"); index += 1; continue; }
    if (line.includes("|") && TABLE_RULE.test(lines[index + 1] || "")) {
      const cells = row => row.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
      const head = cells(line), rows = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|")) rows.push(cells(lines[index++]));
      html.push(`<div class="md-table"><table><thead><tr>${head.map(cell => `<th>${cell}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${head.map((_, column) => `<td>${row[column] || ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (LIST_LINE.test(line)) { index = markdownList(lines, index, html); continue; }
    html.push(`<p>${line.trim()}</p>`);
    index += 1;
  }
  if (sectionOpen) html.push("</section>");
  return html.join("\n");
}

// Adds one list to `html` and returns the line after it. What is indented under an item stays in that item,
// and so do plain bullets right under a numbered step. The numbers are the ones the AI wrote.
function markdownList(lines, start, html) {
  const [, indent, marker] = LIST_LINE.exec(lines[start]);
  const depth = indent.length, ordered = /\d/.test(marker), items = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index], found = LIST_LINE.exec(line);
    if (!line.trim()) {
      while (index + 1 < lines.length && !lines[index + 1].trim()) index += 1;
      const next = lines[index + 1] || "", item = LIST_LINE.exec(next);
      const goesOn = item ? item[1].length > depth || item[1].length === depth && /\d/.test(item[2]) === ordered : /^\s{2,}\S/.test(next) && next.search(/\S/) > depth;
      if (!goesOn) break;
      index += 1; continue;
    }
    if (found && found[1].length <= depth) {
      const numbered = /\d/.test(found[2]);
      if (found[1].length < depth) break;
      if (numbered === ordered) { items.push({ number:Number.parseInt(found[2], 10), text:found[3], under:[] }); index += 1; continue; }
      if (!ordered) break;
      items.at(-1).under.push(line); index += 1; continue;
    }
    if (!found && line.search(/\S/) <= depth) break;
    items.at(-1).under.push(line); index += 1;
  }
  const tag = ordered ? "ol" : "ul";
  let expected = 1;
  html.push(`<${tag}>`);
  for (const item of items) {
    const value = ordered && item.number !== expected ? ` value="${item.number}"` : "";
    expected = item.number + 1;
    html.push(`<li${value}>${item.text}${item.under.length ? `\n${markdownBlocks(item.under)}` : ""}</li>`);
  }
  html.push(`</${tag}>`);
  return index;
}

function outputHeading(line = "") {
  const clean = String(line || "")
    .replace(/^<strong>|<\/strong>$/g, "")
    .replace(/:$/, "")
    .trim();
  const allowed = new Set([
    "Outcome","Priorities","Plan","Deadlines","Next 25 Minutes","Risks",
    "Core Concepts","Explanation","Active Recall","Quiz","Practice Plan","Weak Spots",
    "Summary","Concepts","Likely Test Points","Tasks","Findings","Fix Plan","Verification"
  ]);
  return allowed.has(clean) ? clean : "";
}

// The words a route sends to the AI or the web. A plain question only has them as they were typed.
function questionOf(route) {
  return route?.cleanedInput || route?.intent?.params?.query || route?.originalInput || "";
}

function escapeHtml(v) {
  return String(v ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;");
}

export async function readFileForWorkspace(file) {
  if (!file) throw new Error("No file selected.");
  if (file.size > 8_000_000) throw new Error("File is too large for local parsing. Use a smaller file or export selected pages.");
  const name = String(file.name || "").toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) {
    const buffer = await readFileAsArrayBuffer(file);
    let result = await extractPdfText(buffer);
    const backendResult = await extractPdfTextWithBackend(buffer, file.name);
    if (backendResult) {
      const browserQuality = analyzeFileTextQuality(result.text, result);
      const backendQuality = analyzeFileTextQuality(backendResult.text, backendResult);
      const backendReads = hasMeaningfulFileText(backendResult.text, backendResult);
      // The backend knows why a PDF cannot be read, and which pages were left out of a long one.
      if (backendResult.status === "encrypted" || (backendReads ? result.partial : !hasMeaningfulFileText(result.text, result)) || backendQuality.score > browserQuality.score || backendQuality.score === browserQuality.score && backendQuality.wordCount > browserQuality.wordCount) result = backendResult;
    }
    const quality = analyzeFileTextQuality(result.text, result);
    return {
      text: result.text,
      status: result.status || quality.status,
      warning: result.warning,
      partial: Boolean(result.partial),
      confidence: result.confidence || quality.confidence,
      method: result.method || "browser",
      pageCount: Number(result.pageCount || result.pages?.length || 0),
      pages: Array.isArray(result.pages) ? result.pages : [],
      qualityScore: Number(result.qualityScore ?? quality.score),
      qualityIssues: Array.isArray(result.qualityIssues) ? result.qualityIssues : quality.issues,
      ocrAvailable: Boolean(result.ocrAvailable),
      ocrRequired: Boolean(result.ocrRequired),
      recoveryCommand: String(result.recoveryCommand || "")
    };
  }
  const text = await readFileAsText(file);
  const quality = analyzeFileTextQuality(text);
  return { text, status: quality.status, warning: quality.status === "ready" ? "" : "This file does not contain enough readable text yet.", confidence: quality.confidence, qualityScore:quality.score, qualityIssues:quality.issues };
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error("No file selected."));
    if (file.size > 2_500_000) return reject(new Error("File is too large for local browser parsing. Use a smaller text export."));
    const reader = new FileReader();
    reader.onload = () => resolve(decodeTextFile(reader.result));
    reader.onerror = () => reject(new Error("Could not read this file."));
    reader.readAsArrayBuffer(file);
  });
}

// Older Windows programs save text in their own encoding. Read as UTF-8, its quotes and accents would break.
export function decodeTextFile(buffer) {
  const bytes = new Uint8Array(buffer || []);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal:true }).decode(bytes); }
  catch { return new TextDecoder("windows-1252").decode(bytes); }
}

function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read this PDF."));
    reader.readAsArrayBuffer(file);
  });
}

export async function extractPdfText(buffer) {
  const bytes = new Uint8Array(buffer || []);
  const raw = bytesToBinaryString(bytes);
  const chunks = extractPdfTextOperators(raw);
  const compressedStreams = extractFlateStreams(raw);
  const partial = compressedStreams.length > 80;
  for (const streamBytes of compressedStreams.slice(0, 80)) {
    const inflated = await inflatePdfStream(streamBytes);
    if (inflated) chunks.push(...extractPdfTextOperators(inflated));
  }
  const text = normalizeExtractedPdfText(chunks.join(" "));
  const directQuality = analyzeFileTextQuality(text);
  if (directQuality.status === "ready") {
    return { text, partial, status:"ready", limited: false, warning: "", confidence: directQuality.confidence, qualityScore:directQuality.score, qualityIssues:directQuality.issues, method: compressedStreams.length ? "browser_flate" : "browser_text" };
  }
  const fallback = normalizeExtractedPdfText(raw
    .replace(/[^\x20-\x7E\n\r\t]/g, " ")
    .replace(/\b(?:obj|endobj|xref|trailer|stream|endstream|FlateDecode|Length|Filter|Type|Page|Pages|Catalog|Font|MediaBox)\b/gi, " ")
    .split(/\s+/)
    .filter(x => /[A-Za-z]{3,}/.test(x) && x.length < 34)
    .join(" "))
    .slice(0, 5000)
    .trim();
  const fallbackQuality = analyzeFileTextQuality(fallback);
  return {
    text: fallback || "",
    partial,
    limited: true,
    status: fallbackQuality.status === "ready" ? "limited_pdf_extract" : fallbackQuality.status,
    warning: fallbackQuality.status === "ready"
      ? "PDF extraction was partial. AATA can teach from the readable text, but some formatting or scanned content may be missing."
      : "AATA could not extract readable PDF text with enough confidence to teach or quiz from it.",
    confidence: fallbackQuality.status === "ready" ? "medium" : "none",
    qualityScore:fallbackQuality.score,
    qualityIssues:fallbackQuality.issues,
    method: compressedStreams.length ? "browser_flate_limited" : "browser_limited"
  };
}

function extractPdfTextOperators(raw) {
  const chunks = [];
  const literal = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*T[jJ]/g;
  const arrays = /\[((?:\s*(?:\([^()\\]*(?:\\.[^()\\]*)*\)|<[\da-fA-F\s]+>)\s*-?\d*\.?\d*\s*)+)\]\s*TJ/g;
  const hex = /<([\da-fA-F\s]{4,})>\s*T[jJ]/g;
  let match;
  while ((match = literal.exec(raw))) chunks.push(unescapePdfString(match[1]));
  while ((match = hex.exec(raw))) chunks.push(decodePdfHexString(match[1]));
  while ((match = arrays.exec(raw))) {
    for (const item of match[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)|<([\da-fA-F\s]+)>/g)) {
      chunks.push(item[1] != null ? unescapePdfString(item[1]) : decodePdfHexString(item[2]));
    }
  }
  return chunks.filter(Boolean);
}

function extractFlateStreams(raw) {
  const streams = [];
  const pattern = /<<(?:[\s\S]{0,1600}?)(?:\/Filter\s*(?:\/FlateDecode|\[[^\]]*\/FlateDecode[^\]]*\])|\/FlateDecode)(?:[\s\S]{0,1600}?)>>\s*stream\r?\n?([\s\S]*?)\r?\n?endstream/g;
  let match;
  while ((match = pattern.exec(raw))) {
    const body = match[1] || "";
    const start = body.charCodeAt(0) === 13 && body.charCodeAt(1) === 10 ? 2 : body.charCodeAt(0) === 10 ? 1 : 0;
    const end = body.endsWith("\r\n") ? body.length - 2 : body.endsWith("\n") || body.endsWith("\r") ? body.length - 1 : body.length;
    const bytes = new Uint8Array(Math.max(0, end - start));
    for (let i = start; i < end; i++) bytes[i - start] = body.charCodeAt(i) & 0xff;
    if (bytes.length) streams.push(bytes);
  }
  return streams;
}

async function inflatePdfStream(bytes) {
  if (typeof DecompressionStream === "undefined" || typeof Blob === "undefined" || typeof Response === "undefined") return "";
  for (const format of ["deflate", "deflate-raw"]) {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
      const inflated = new Uint8Array(await new Response(stream).arrayBuffer());
      return bytesToBinaryString(inflated);
    } catch {}
  }
  return "";
}

function bytesToBinaryString(bytes) {
  let out = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    out += String.fromCharCode(...bytes.slice(i, i + chunkSize));
  }
  return out;
}

export function isScheduleImage(file) {
  const type = String(file?.type || "");
  const name = String(file?.name || "");
  return type.startsWith("image/") || /\.(png|jpe?g|heic|webp|tiff?)$/i.test(name);
}

export async function extractScheduleWithBackend(buffer, fileName = "schedule.png") {
  if (typeof fetch === "undefined") return null;
  try {
    const res = await AATA_AI.fetchWithBackendAuth("http://127.0.0.1:8000/schedule/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: fileName, data_base64: arrayBufferToBase64(buffer) })
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      available: Boolean(data.available),
      reason: String(data.reason || ""),
      rowCount: Number(data.rowCount || 0),
      events: Array.isArray(data.events) ? data.events : []
    };
  } catch {
    return null;
  }
}

export async function extractPdfTextWithBackend(buffer, fileName = "upload.pdf") {
  if (typeof fetch === "undefined") return null;
  try {
    const data_base64 = arrayBufferToBase64(buffer);
    const res = await AATA_AI.fetchWithBackendAuth("http://127.0.0.1:8000/extract-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: fileName, data_base64 })
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      text: String(data.text || ""),
      limited: Boolean(data.limited),
      warning: data.warning || "",
      status: data.status || (data.limited ? "limited_pdf_extract" : "ready"),
      confidence: data.confidence || "low",
      method: data.method || "backend",
      ocrAvailable: Boolean(data.ocrAvailable),
      ocrRequired: Boolean(data.ocrRequired),
      recoveryCommand: String(data.recoveryCommand || ""),
      qualityScore: Number(data.qualityScore || 0),
      qualityIssues: Array.isArray(data.qualityIssues) ? data.qualityIssues : [],
      pageCount: Number(data.pageCount || data.pages?.length || 0),
      pages: Array.isArray(data.pages) ? data.pages.map((page, index) => ({
        pageNumber: Number(page?.pageNumber || index + 1),
        text: String(page?.text || ""),
        wordCount: Number(page?.wordCount || countWords(page?.text || ""))
      })) : []
    };
  } catch {
    return null;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer || []);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(i, i + chunkSize));
  }
  if (typeof btoa === "function") return btoa(binary);
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  return "";
}

function normalizeExtractedPdfText(text) {
  return normalizeStudyText(String(text || "").replace(/([a-z])([A-Z])/g, "$1 $2"));
}

function countWords(text) {
  return (String(text || "").match(/\b[A-Za-z0-9][A-Za-z0-9'-]*\b/g) || []).length;
}

export function normalizeStudyText(text = "") {
  return String(text || "")
    .normalize("NFKC")
    .replace(/\r/g, "\n")
    .replace(/(?<=[A-Za-z])-\s*\n\s*(?=[a-z])/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\b([A-Za-z]{3,})\s+s(?=\s*[:;,.!?])/g, "$1s")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isStudyHeading(line = "") {
  const value = String(line).trim().replace(/^#{1,6}\s+/, "").trim();
  if (!value || value.length > 80 || /[.!?;,]$/.test(value)) return false;
  return /^#{1,6}\s/.test(String(line).trim()) || /:$/.test(value) || value === value.toUpperCase() && /[A-Z]{3}/.test(value)
    || countWords(value) <= 4 && /^[A-Z]/.test(value) && !/[=\d]/.test(value);
}

// A PDF breaks a sentence where the page ends. This puts such lines back together. Short lines, lists
// and headings are left alone, and so is text with no full sentences, like quick notes.
// "Unit 7 Reading Packet, Page 1 of 4" is on every page. It is not something to learn.
const pageLine = line => String(line).toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
function pageHeaders(pages = []) {
  const count = new Map();
  for (const page of pages) {
    const lines = String(page || "").split(/\n+/).map(pageLine).filter(Boolean);
    for (const line of new Set([...lines.slice(0, 2), ...lines.slice(-2)])) count.set(line, (count.get(line) || 0) + 1);
  }
  return new Set([...count].filter(([line, times]) => line.length <= 120 && times >= 2 && times >= pages.length / 2).map(([line]) => line));
}
function withoutPageHeaders(text = "", repeats = new Set()) {
  return String(text).split("\n").filter(line => !line.trim() || !repeats.has(pageLine(line)) && !/^\s*page \d+(?: of \d+)?\s*$/i.test(line)).join("\n");
}

// A line of notes that is complete by itself: "Encoding: getting it in", "ATP = energy".
const OWN_FACT = /^[A-Z0-9][^.!?]{0,50}?(?::\s|\s?=\s?|\s[-\u2013]\s)\S/;

export function joinWrappedLines(text = "") {
  const lines = String(text || "").split("\n");
  const lengths = lines.map(line => line.trim().length).filter(Boolean).sort((a, b) => a - b);
  const wide = lengths[Math.floor(lengths.length * 0.8)] || 0;
  const ends = (String(text).match(/[a-z0-9)][.!?](?:\s|$)/g) || []).length;
  if (wide < 40 || ends < lengths.length / 8) return String(text || "");
  const out = [];
  let previous = "";
  for (const raw of lines) {
    const line = raw.trim(), last = out.at(-1) || "";
    const wrapped = previous && line && !OWN_FACT.test(line) && previous.length >= wide * 0.6 && !/[.!?:;]["')\]]?$/.test(previous) && !isStudyHeading(previous)
      && !/^(?:[-*\u2022\u25aa]|\d{1,2}[.)]|[a-z][.)])\s/.test(line) && !/^#{1,6}\s/.test(line) && !(isStudyHeading(line) && !/^[a-z]/.test(line));
    if (wrapped) out[out.length - 1] = `${last} ${line}`;
    else out.push(line);
    previous = line;
  }
  return out.join("\n");
}

// Letters that fell apart, as in "T h i s", are a sign of a badly read PDF. The x and b in a maths line are not,
// and neither is the word "a". The same rule is in pdf_text_quality in the backend.
function countLooseLetters(text = "") {
  let count = 0;
  for (const line of String(text).split("\n")) {
    const apart = line.match(/(?<!\S)[A-Za-z](?: [A-Za-z](?!\S))+/g) || [];
    if (/[=^+*/<>\u221a]/.test(line)) count += apart.join(" ").split(" ").filter(Boolean).length;
    else count += (line.match(/\b[A-Za-z0-9]\b/g) || []).filter(letter => !/[aI]/.test(letter)).length + apart.join(" ").split(" ").filter(letter => /^[aI]$/.test(letter)).length;
  }
  return count;
}

export function analyzeFileTextQuality(text = "", source = {}) {
  const raw = String(text || "");
  const clean = normalizeStudyText(raw);
  const tokens = clean.match(/\b[A-Za-z0-9][A-Za-z0-9'_-]*\b/g) || [];
  const words = clean.match(/\b[A-Za-z][A-Za-z'-]*\b/g) || [];
  const visible = [...raw].filter(char => !/\s/.test(char));
  const controlCount = [...raw].filter(char => {
    const code = char.charCodeAt(0);
    return char !== "\n" && char !== "\r" && char !== "\t" && (code < 32 || code >= 127 && code <= 159);
  }).length + (raw.match(/\ufffd/g) || []).length;
  const printableRatio = 1 - controlCount / Math.max(1, visible.length);
  const alphaRatio = words.length / Math.max(1, tokens.length);
  const spelled = words.filter(word => word.length > 1);
  const vowelRatio = spelled.filter(word => /[aeiouy]/i.test(word)).length / Math.max(1, spelled.length);
  const singleRatio = countLooseLetters(clean) / Math.max(1, tokens.length);
  const longRatio = tokens.filter(token => token.length > 28).length / Math.max(1, tokens.length);
  const code = codeSignal(clean);
  const structuredLines = clean.split(/\n+/).filter(line => line.trim().split(/\s+/).length >= 4).length;
  const structureRatio = Math.min(1, ((clean.match(/[.!?](?:\s|$)/g) || []).length + structuredLines) / Math.max(3, tokens.length / 22));
  const volume = Math.min(1, tokens.length / 120);
  let score = printableRatio * 0.24 + alphaRatio * 0.2 + vowelRatio * 0.22 + structureRatio * 0.16 + volume * 0.18;
  if (code.readable) score = Math.max(score, printableRatio * 0.35 + Math.min(1, code.codeKeywordCount / 12) * 0.35 + Math.min(1, code.symbolCount / 40) * 0.3);
  score = Math.max(0, Math.min(1, score - Math.min(0.45, singleRatio * 0.7 + longRatio * 0.8)));
  const issues = [];
  if (tokens.length < 20) issues.push("too_little_text");
  if (printableRatio < 0.96) issues.push("control_characters");
  if (!code.readable && vowelRatio < 0.58) issues.push("non_language_tokens");
  if (singleRatio > 0.16) issues.push("fragmented_glyphs");
  if (longRatio > 0.05) issues.push("oversized_tokens");
  const suppliedScore = Number(source?.qualityScore);
  if (Number.isFinite(suppliedScore) && suppliedScore >= 0) score = Math.min(score, suppliedScore);
  const blockedStatus = ["corrupted", "needs_ocr", "unreadable", "encrypted"].includes(String(source?.status || ""));
  const severeIssues = issues.some(issue => ["control_characters", "fragmented_glyphs", "non_language_tokens"].includes(issue));
  let status = tokens.length < 20 ? "needs_ocr" : score >= 0.72 && !severeIssues ? "ready" : score >= 0.6 && printableRatio >= 0.96 && !severeIssues ? "limited_pdf_extract" : "corrupted";
  if (blockedStatus) status = String(source.status);
  return { score:Number(score.toFixed(3)), status, issues:[...new Set([...(source?.qualityIssues || []), ...issues])], wordCount:tokens.length, confidence:status === "ready" ? "high" : status === "limited_pdf_extract" ? "medium" : "none" };
}

export function hasMeaningfulFileText(text, source = {}) {
  const value = normalizeStudyText(text);
  const quality = analyzeFileTextQuality(value, source);
  const sourceBlocked = ["corrupted", "needs_ocr", "unreadable", "encrypted"].includes(String(source?.status || ""));
  if (sourceBlocked) return false;
  if (source.confidence === "none") return false;
  if (codeSignal(value).readable) return quality.score >= 0.45 && !quality.issues.includes("control_characters");
  if (["corrupted", "needs_ocr", "unreadable", "encrypted"].includes(quality.status)) return false;
  return quality.wordCount >= 20 && quality.score >= 0.6 && /[A-Za-z]{3,}/.test(value);
}

function unescapePdfString(value) {
  return String(value || "")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\n")
    .replace(/\\t/g, " ")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\")
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .trim();
}

function decodePdfHexString(value) {
  const hex = String(value || "").replace(/\s+/g, "");
  if (hex.length < 2) return "";
  const bytes = [];
  for (let i = 0; i < hex.length - 1; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  if (bytes.length >= 2 && ((bytes[0] === 0xfe && bytes[1] === 0xff) || bytes.every((b, i) => i % 2 === 0 ? b === 0 : true))) {
    let out = "";
    const start = bytes[0] === 0xfe && bytes[1] === 0xff ? 2 : 0;
    for (let i = start; i < bytes.length - 1; i += 2) out += String.fromCharCode((bytes[i] << 8) + bytes[i + 1]);
    return out.trim();
  }
  return String.fromCharCode(...bytes).trim();
}

function summarizeFileText(text = "", chunks = []) {
  const clean = normalizeStudyText(text);
  const candidates = [];
  const addCandidate = value => {
    const sentence = String(value || "").replace(/\s+/g, " ").trim();
    if (sentence.length < 28 || sentence.length > 420) return;
    if (/^[A-Z0-9][A-Z0-9 &:/_-]{3,80}$/.test(sentence) || /\.{4,}/.test(sentence)) return;
    if (!candidates.some(item => item.toLowerCase() === sentence.toLowerCase())) candidates.push(sentence);
  };
  for (const paragraph of clean.split(/\n+/)) {
    const first = paragraph.split(/(?<=[.!?])\s+/).find(sentence => sentence.trim().length >= 28);
    if (first) addCandidate(first);
    if (candidates.length >= 6) break;
  }
  if (candidates.length < 3) {
    const source = chunks.length ? chunks.map(chunk => chunk.text || chunk.preview || "").join("\n") : clean;
    const sentences = source.split(/(?<=[.!?])\s+|\n+/).filter(sentence => sentence.trim().length >= 28);
    const indexes = [0, Math.floor(sentences.length * 0.25), Math.floor(sentences.length * 0.5), Math.floor(sentences.length * 0.75), sentences.length - 1];
    for (const index of indexes) addCandidate(sentences[index]);
  }
  return candidates.slice(0, 5).join(" ") || clean.slice(0, 900);
}

export function extractFileConcepts(text, lines) {
  const source = normalizeStudyText(text);
  const sourceLines = Array.isArray(lines) && lines.length ? lines : source.split(/\n+/);
  const stopWords = new Set(["the","and","for","that","with","this","from","into","your","about","there","their","which","while","because","have","will","should","would","could","file","data","using","used","also","than","then","when","where","what","each","after","before","method","methods","section"]);
  const genericTerms = new Set(["example","examples","feedback","summary","introduction","overview","conclusion","evidence","study","study methods","key fact","key facts","key points","notes","practice loop","core concepts"]);
  const genericHeadingWords = new Set(["evidence","based","study","studies","method","methods","notes","overview","summary","introduction","section","chapter","material","materials"]);
  const boilerplateTitleWords = new Set(["aata","pdf","fixture","topic","document","file","upload","test","sample","study"]);
  const candidates = new Map();
  const normalizeTerm = value => {
    const clean = String(value || "")
      .replace(/^#{1,6}\s*/, "")
      .replace(/^\s*\d+[.)-]?\s*/, "")
      .replace(/[^A-Za-z0-9 &'/-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && words.length % 2 === 0) {
      const midpoint = words.length / 2;
      if (words.slice(0, midpoint).join(" ").toLowerCase() === words.slice(midpoint).join(" ").toLowerCase()) return words.slice(0, midpoint).join(" ");
    }
    return clean;
  };
  const addTerm = (rawTerm, score, definition = "") => {
    const clean = normalizeTerm(rawTerm);
    const words = clean.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || [];
    if (clean.length < 4 || clean.length > 70 || words.length > 7 || !words.some(word => word.length >= 4 && !stopWords.has(word))) return;
    if (genericTerms.has(clean.toLowerCase())) return;
    if (/^(?:a|an|as|when|while|after|before|first|next|then)\b/i.test(clean)) return;
    const flatWords = clean.toLowerCase().match(/[a-z0-9]+/g) || [];
    if (flatWords.length && flatWords.every(word => genericHeadingWords.has(word))) return;
    if (flatWords.length && flatWords.every(word => boilerplateTitleWords.has(word))) return;
    const key = clean.toLowerCase();
    const previous = candidates.get(key) || { term:clean, score:0, definition:"" };
    previous.score += score;
    if (definition.length > previous.definition.length) previous.definition = definition;
    candidates.set(key, previous);
  };

  if (codeSignal(source).readable) {
    for (const match of source.matchAll(/\bclass\s+([A-Z][A-Za-z0-9_]*)|\b(?:public|private|protected)?\s*(?:static\s+)?(?:void|int|double|boolean|String|char|float|long|def|function|const|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
      addTerm(match[1] ? `Class ${match[1]}` : `Method ${match[2]}`, 12);
    }
  }

  for (const match of source.matchAll(/(?:^|\s)\d{1,2}[.)]\s+([A-Z][A-Z0-9 &'/-]{3,70}?)(?=\s+[A-Z][a-z])/g)) {
    const heading = normalizeTerm(match[1]);
    addTerm(heading, 14);
    const parts = heading.split(/\s+AND\s+/i).map(part => part.trim()).filter(part => (part.match(/\b\w+\b/g) || []).length <= 3);
    if (parts.length > 1) for (const part of parts) addTerm(part, 15);
  }

  for (let index = 0; index < sourceLines.slice(0, 180).length; index += 1) {
    const line = String(sourceLines[index] || "").trim();
    const plain = normalizeTerm(line);
    const wordCount = (plain.match(/\b[A-Za-z0-9][A-Za-z0-9'-]*\b/g) || []).length;
    const after = String(sourceLines[index + 1] || "").trim(), above = String(sourceLines[index - 1] || "").trim();
    // "The Dust Bowl" on its own line, with a whole paragraph under it.
    const pageHeading = wordCount >= 1 && wordCount <= 7 && plain.length <= 60 && after.length >= 45 && /^[A-Z"]/.test(after) && !/[.!?;:,=]/.test(line) && (!above || /[.!?]$/.test(above)) && /^[A-Z]/.test(line)
      && line.split(/\s+/).every(word => /^[A-Z0-9&]/.test(word) || /^(?:of|the|and|in|on|to|for|a|an|at|by|from|with)$/.test(word));
    const heading = pageHeading || /^#{1,6}\s+/.test(line) || wordCount >= 1 && wordCount <= 7 && plain.length <= 80 && plain === plain.toUpperCase() && /[A-Z]{3}/.test(plain);
    if (!heading) continue;
    const next = textUnderHeading(sourceLines, index);
    addTerm(plain, pageHeading ? 13 : 8, next.length >= 24 ? next : "");
    const parts = plain.split(/\s+AND\s+/i).map(part => part.trim()).filter(part => (part.match(/\b\w+\b/g) || []).length <= 3);
    if (parts.length > 1) for (const part of parts) addTerm(part, 9, next.length >= 24 ? next : "");
  }

  for (const sentence of source.split(/(?<=[.!?])\s+|\n+/).map(value => value.trim()).filter(Boolean)) {
    const definition = sentence.match(/^([A-Z][A-Za-z0-9'-]*(?:\s+[A-Za-z][A-Za-z0-9'-]*){0,4})\s+(?:is|means|refers to|describes)\s+(.{20,320})/);
    if (definition) addTerm(definition[1], 11, sentence.slice(0, 380));
    const colon = sentence.match(/^([A-Za-z][A-Za-z0-9 &'/-]{2,55}):\s+(.{20,320})/);
    if (colon && countWords(colon[1]) <= 4 && !/\b(?:is|are|was|were|be|has|have|had|do|does|did|can|could|will|would|should|made|make|makes|group|groups|include|includes|called|say|says|said|remember|note|example|answer|question)\b/i.test(colon[1])) addTerm(colon[1], 10, colon[2].slice(0, 360));
    const relationship = sentence.match(/^(?:(?:The|That)\s+)?([A-Z][A-Za-z0-9'-]*(?:\s+[a-z][A-Za-z0-9'-]*){0,4})\s+(?:stores|releases|occurs|uses|produces|converts|transfers|drives|controls|causes|contains|includes|requires|enables|reduces|increases)\b/i);
    if (relationship) addTerm(relationship[1], 9, sentence.slice(0, 380));
  }

  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score || a.term.length - b.term.length);
  const selected = [];
  for (const candidate of ranked) {
    const tokens = new Set(candidate.term.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || []);
    const duplicate = selected.some(item => {
      const other = new Set(item.term.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || []);
      const overlap = [...tokens].filter(token => other.has(token)).length;
      return overlap / Math.max(1, Math.min(tokens.size, other.size)) >= 0.85;
    });
    if (!duplicate) selected.push(candidate);
    if (selected.length >= 10) break;
  }
  return selected.map(candidate => {
    const snippet = sourceSnippetForTerm(source, candidate.term);
    return {
      term: /^(Class|Method)\s+/.test(candidate.term) ? candidate.term : titleCase(candidate.term.toLowerCase()),
      definition: candidate.definition || snippet || `A recurring idea in the source related to ${candidate.term}.`,
      sourceSnippet: snippet || candidate.definition
    };
  });
}

// What stands under a heading, up to the next one, in whole sentences.
function textUnderHeading(lines = [], index = 0) {
  const under = [];
  for (const line of lines.slice(index + 1, index + 12)) {
    if (isStudyHeading(line)) break;
    under.push(String(line).trim());
  }
  const body = under.join(" ").replace(/\s+/g, " ").trim();
  if (body.length <= 360) return body;
  const kept = body.slice(0, 360).match(/^.*[.!?](?=\s)/)?.[0];
  return kept || `${body.slice(0, 360).replace(/\s+\S*$/, "")} ...`;
}

function sourceSnippetForTerm(text, term) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  const clean = String(term || "").replace(/[^\w /-]/g, "").trim();
  if (!value || !clean) return "";
  const lower = value.toLowerCase();
  const needles = [clean.toLowerCase(), clean.split(/\s+/).find(part => part.length > 3)?.toLowerCase()].filter(Boolean);
  let index = -1;
  for (const needle of needles) {
    index = lower.indexOf(needle);
    if (index >= 0) break;
  }
  if (index < 0) return "";
  const start = Math.max(0, index - 90);
  const end = Math.min(value.length, index + clean.length + 130);
  const prefix = start > 0 ? "... " : "";
  const suffix = end < value.length ? " ..." : "";
  return `${prefix}${value.slice(start, end).trim()}${suffix}`;
}

function extractFileDeadlines(text) {
  const value = String(text || "");
  const patterns = [
    /\b(?:due|deadline|exam|test|quiz|submit|submission)\s*(?:date|on|by|is|:)?\s*([A-Z][a-z]+ \d{1,2}(?:,\s*\d{4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|tomorrow|today|next\s+\w+)/gi,
    /\b([A-Z][a-z]+ \d{1,2}(?:,\s*\d{4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b.{0,40}\b(?:exam|test|quiz|deadline|due|submission)\b/gi
  ];
  const found = [];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(value)) && found.length < 8) {
      const label = String(match[1] || "").trim();
      if (label && !found.some(x => x.label.toLowerCase() === label.toLowerCase())) found.push({ label, context: cleanSnippet(value, match.index) });
    }
  }
  return found;
}

function cleanSnippet(text, index) {
  const start = Math.max(0, index - 70);
  const end = Math.min(String(text).length, index + 120);
  return String(text).slice(start, end).replace(/\s+/g, " ").trim();
}

function buildFileQuiz(concepts, topic) {
  const list = concepts.slice(0, 6);
  return list.map((c, i) => ({
    id: `q${i+1}`,
    question: `Explain ${c.term} in your own words, then give one example or use-case from the file.`,
    answer: c.sourceSnippet || c.definition || `A core idea related to ${topic}.`,
    difficulty: i < 2 ? "warmup" : i < 4 ? "medium" : "hard"
  }));
}

function buildFileStudyPlan(topic, concepts, deadlines) {
  const core = concepts.slice(0, 4).map(c => c.term);
  return [
    `First pass: skim the file and mark where ${core[0] || topic} appears.`,
    `Concept pass: explain ${core.slice(0, 3).join(", ") || topic} without looking.`,
    `Practice pass: answer the quiz prompts and correct weak answers.`,
    deadlines.length ? `Deadline pass: prepare before ${deadlines[0].label}.` : "Schedule pass: add one focused review block before this becomes urgent."
  ];
}

function estimateReadMinutes(text) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 180));
}

function inferTaskPriority(text) {
  const value = String(text || "").toLowerCase();
  if (/\b(urgent|asap|today|tonight|due|deadline|exam|test)\b/.test(value)) return "high";
  if (/\b(optional|later|someday)\b/.test(value)) return "low";
  return "medium";
}

// The length in "to monday, takes 2 hours" or "to saturday for 3 hours".
function newLength(when) { return takeLength(when).minutes || /\bfor\s+\d/i.test(when || "") && parseDateTimeFromText(when).durationMinutes || null; }

function inferTaskMinutes(text) {
  const value = String(text || "").toLowerCase();
  const explicit = value.replace(/\b(?:an|one)[\s-]hour\b/, "1 hour").match(/(?<![\d.])(\d{1,3}(?:\.\d+)?)[\s-]*(mins?|minutes?|hours?|hrs?)\b/);
  // "20 minute presentation" says how long the talk is, "how a flight took 40 minutes" what the work is about.
  // Neither is how long the work takes.
  const before = explicit ? value.slice(0, explicit.index) : "", after = explicit ? value.slice(explicit.index + explicit[0].length) : "";
  const topic = /\b(?:how|why|where|what|when|who|that|which|whether)\b[^,;]*$|:[^,;]*$/.test(before) || (/(?:hour|minute|min|hr)$/.test(explicit?.[2] || "") || /^\s+long\b/.test(after)) && /\b(?:on|about|of)\b[^,;]*$/.test(before);
  if (explicit && !topic && !/^\s+(?:[\w'-]+\s+){0,2}(?:presentation|talk|speech|video|film|movie|podcast|skit|debate|documentary|episode|performance|recital|concert|play|game)s?\b/.test(after)) return Math.round(Number(explicit[1]) * (explicit[2].startsWith("h") ? 60 : 1)) || 25;
  if (/\b(review|read|quiz)\b/.test(value)) return 25;
  if (/\bplan|draft|write|build|finish\b/.test(value)) return 45;
  return 25;
}

function titleCase(value) {
  return String(value || "").replace(/\b\w/g, c => c.toUpperCase());
}

function truncateText(value, max = 28) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, Math.max(0, max - 3))}...` : text;
}

function toolLoadingMessage(toolMode = "none", mode = "automatic") {
  const tool = String(toolMode || "none");
  if (tool === "weather") return "Checking the weather…";
  if (tool === "research") return "VERA is reading Wikipedia. This can take a few minutes…";
  if (tool === "browser_read") return "Reading the page…";
  if (tool !== "none") return "Looking it up on Wikipedia…";
  if (mode === "peer_review") return "SAGE and VERA are working on it. This is the slowest option…";
  if (mode === "vera_only") return "VERA is thinking…";
  return mode === "sage_only" ? "SAGE is thinking…" : "AATA is thinking…";
}

// What pressing Send will do, in a few words, shown while typing.
export function describeRoute(route = {}) {
  const tool = String(route.toolMode || "none"), kind = route.action?.kind || "";
  if (kind === "clarification" || route.type === "empty") return "";
  // A question with no lookup in it is answered by the AI, even with Web on.
  if ((kind === "web_required" || tool.startsWith("web_") || tool === "research") && lookupLimit(route.cleanedInput || route.action?.query)) return "Not on Wikipedia";
  if (["web_required", "web_blocked", "weather_location_required", "weather_provider_missing"].includes(kind)) return "Needs the internet";
  if (route.handledLocally) return ({
    task_add:"Adds a task", calendar_add:"Adds to your calendar", calendar_recurrence:"Adds to your calendar every week", focus_start:"Starts a focus session",
    timer_start:"Starts a timer", timer_ask:"Looks at your timer", review_topics:"Looks at your quiz results", pomodoro_start:"Starts a focus timer", memory_create:"Saves to memory", memory_note:"Saves a note in Memory", tasks_add:"Adds these tasks", tasks_open:"Shows your tasks", task_done:"Marks a task done", task_reopen:"Puts a task back on your list", sci_next_action:"Picks what to do next", claim_verify_open:"Checks a claim"
  })[kind] || String(route.label || "").replace(/^Will (\w)/, (_, first) => first.toUpperCase()).replace(/\bwidgets?\b/g, "card").replace(/\bSCI\b/g, "study");
  if (tool === "weather") return "Checks the weather online";
  if (tool === "research") return "Wikipedia research · VERA";
  if (tool === "browser_read") return "Reads that web page";
  if (tool !== "none") return "Looks it up on Wikipedia";
  return ({ peer_review:"Second look · SAGE, then VERA", vera_only:"Detailed answer · VERA", sage_only:"Quick answer · SAGE" })[route.agentMode] || "Answer from the AI";
}

// The router's own refusal wording is for its tests; this is what the student reads.
function refusalWords(intent = {}, question = "") {
  const capability = String(intent.params?.capability || "");
  if (intent.category === "system.security") return "AATA will not run commands that could harm your computer, and it does not show passwords or its own hidden instructions. Nothing was changed.";
  if (/audio|sound|volume|music|speaker|spotify|media/i.test(capability)) return "AATA can't control your computer's sound or music. Nothing was changed.";
  if (/another app/.test(capability)) return "AATA can't open other apps or send things to them. Nothing was changed.";
  return /macOS control/.test(question) ? "AATA can't do that on your computer. Nothing was changed." : question;
}

function agentStatusWords(status) {
  return { ready:"Ready", offline:"Off", missing:"Not installed", not_local:"Set to an online model" }[status] || "Not checked";
}

// "math homework, read chapter 5 and email the coach" is three tasks.
// The words at the end of a line in Today. Work for another day, or for no day, says so.
export function comingWords(item, today = dateKey(new Date())) {
  const time = item.time ? formatClock(item.time) : "";
  if (!item.date) return "No date";
  if (item.date === today) return time || (item.kind === "task" ? "Today" : "All day");
  const days = Math.round((new Date(`${item.date}T12:00:00`) - new Date(`${today}T12:00:00`)) / 86400000);
  const day = days === 1 ? "Tomorrow" : days > 1 && days < 7 ? ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][new Date(`${item.date}T12:00:00`).getDay()] : formatDate(item.date);
  return time ? `${day}, ${time}` : day;
}

export function splitTaskList(text = "") {
  // "An hour and a half" and "1 hour and 20 min" are one length, and ", takes 40 min" belongs to the work before it.
  const count={ a:1, an:1, one:1, two:2, three:3, four:4 };
  const whole=String(text || "").replace(/\b(an?|one|two|three|four|\d+) (?:hours?|hrs?) and a half\b|\b(one|two|three|four|\d+) and a half (?:hours?|hrs?)\b/gi,(_, a, b)=>`${count[(a || b).toLowerCase()] || a || b}.5 hours`).replace(/\b((?:an?|one|two|three|four|\d+) (?:hours?|hrs?)) and (?=\S+ min)/gi,"$1 ");
  const parts=[];
  for(const part of whole.split(/[\n\r;]+|,(?!\s*\d{4}\b)\s*/).map(part=>part.trim()).filter(Boolean)){
    if(parts.length && takeLength(`x1, ${part}`).text==="x1")parts[parts.length-1]+=`, ${part}`; else parts.push(part);
  }
  const last=parts.pop() || "";
  let ends=/^and\s+/i.test(last) ? [last] : last.split(/\s+and\s+(?=\S)/i);
  if(ends.length>2)ends=[ends.slice(0,-1).join(" and "), ends.at(-1)];
  // Without a comma, "and" only starts another task when what follows is work of its own:
  // "essay on cells and genes" is one task, "do the essay and email the coach" is two.
  const verb=/^(?:read|write|do|finish|study|email|call|send|print|pack|practi[cs]e|make|start|review|revise|submit|turn|clean|buy|ask|text|work|complete|prepare|prep|learn|memori[sz]e|check|watch|solve|fill|bring|return|get|sign|draw|build|plan|update|edit|type|register|apply)\b/i;
  const work=/\b(?:homework|hw|essay|worksheet|lab|project|report|reading|packet|assignment|presentation|chapter|problem set|flashcards|outline|draft|chores?|laundry)\b/i;
  if(ends.length===2 && !parts.length && !verb.test(ends[1]) && !(work.test(ends[0]) && work.test(ends[1])))ends=[last];
  return [...parts, ...ends]
    .map(part=>part.replace(/^(?:and\s+|[-*\u2022]\s*|\d{1,2}[.)]\s+)+/i,"").replace(/[.\s]+$/,"").trim()).filter(Boolean).slice(0,20);
}

// The words beside the AI's name: what is really true for the AI that would answer.
export function aiReadiness(mode, sage = "unknown", vera = "unknown") {
  const wanted=mode==="sage_only" ? [sage] : mode==="vera_only" ? [vera] : [sage, vera];
  const ready=wanted.filter(status=>status==="ready").length;
  if(ready===wanted.length)return { state:"ready", words:"Ready" };
  if(ready && mode==="automatic")return { state:"part", words:sage==="ready" ? "SAGE only" : "VERA only" };
  if(wanted.includes("offline"))return { state:"off", words:"Off" };
  if(wanted.includes("missing"))return { state:"off", words:"Not installed" };
  if(wanted.includes("not_local"))return { state:"off", words:"Needs a change" };
  return { state:"checking", words:"Checking" };
}

// A day said in a question. A day next year also shows its year, so a wrong guess is seen at once.
function dayWords(date, time = "") {
  const far = date && Date.parse(date) - Date.now() > 180 * 86400000 ? `, ${String(date).slice(0, 4)}` : "";
  return `${formatDate(date)}${far}${time ? ` at ${formatClock(time)}` : ""}`;
}

// "Friday", "the 28th at 5pm" or "i think friday" and nothing else: the answer to "Which day?". With `clock`, "at 9am" too.
function onlyDay(text, moving = false, clock = false) {
  let words = plainWords(text).trim().replace(/[.!]+$/, ""), before;
  do {
    before = words;
    words = words.replace(/^(?:i (?:think|guess|believe)|probably|prob|maybe|pretty sure|um+|uh+|it'?s|it is|it was|make it|move it to|due|for|on|by|to|at(?= noon| midnight))[,\s]+/i, "").replace(/[,\s]+(?:i (?:think|guess|believe)|probably|maybe|instead|please|pls|plz|thanks|thank you|for sure)$/i, "");
  } while (words !== before);
  // Moving something to today's weekday means the next one, like "move it to wednesday" does.
  const parsed = parseDateTimeFromText(words, { defaultToNext:moving });
  if (parsed.errors.length || !parsed.date && !(clock && parsed.clock && !parsed.vague)) return null;
  return new AATACalendar(emptyCalendar()).parseEventText(words).title ? null : { date:parsed.date, time:parsed.time };
}

// "2/30 is not a real date. Which day is Essay due?"
function dayProblem(error = "", about = "is it") {
  const wrong = /^Invalid calendar date: (?:(?:due|on|by|for) )?(.+?)\.$/.exec(error)?.[1];
  return wrong ? `${wrong.charAt(0).toUpperCase()}${wrong.slice(1)} is not a real date. Which day ${about}?` : error;
}

// Reads the answer to a card's Yes and No, in the many ways people say them. `kind` is what the card would do.
const YES_WORD = "(?:y|ya|yas+|ye+s+|yea+h*|yep+|yup+|sure|ok(?:ay)?|k+|correct|right|perfect|great|good|sounds good|looks good|cool|do it|go ahead|please do|absolutely|definitely|of course|for sure)";
const YES_VERBS = { calendar_add:"add|save|put|schedule", plans_add:"add|save|put", calendar_recurrence:"add|save|put", memory_create:"add|save|remember", calendar_move:"move|change|push", calendar_cancel:"cancel|delete|remove", task_delete:"cancel|delete|remove", task_done:"finish|complete|mark", task_rename:"rename", undo_last:"undo|take" };
export function readAnswer(input = "", kind = "") {
  const words = plainWords(input).toLowerCase().replace(/[.,!]+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim(), them = "(?:it|them|both|that|this|those)", place = "(?: (?:to|on|in) (?:my |the )?(?:calendar|list|tasks|task list|to-?do list|memory))?";
  const act = `(?:${YES_VERBS[kind] || "add|move|delete|cancel|finish|save|do"}) ${them}${place}(?: (?:done|back))?`, polite = "(?:please|pls|plz|thanks|thank you|thx|ty|now|that'?s right|that one)";
  const yes = new RegExp(`^(?:please )?(?:${YES_WORD}|${act})(?: (?:and )?(?:${YES_WORD}|${act}|${polite}))*$`).test(words);
  const other = /_add$|^calendar_recurrence$|^memory_create$/.test(kind) ? `|(?:delete|cancel|remove|scrap) ${them}` : "";
  const never = "(?:do not|don'?t)(?: (?:add|move|delete|cancel|save|finish|change|do|remove|mark)(?: (?:it|them|that|this|both))?)?";
  const no = !yes && new RegExp(`^(?:n|no+|nope|nah+|naw|cancel|stop|never ?mind|nvm|not now|forget it|leave it|${never}${other})(?: (?:no+|nope|thanks|thank you|please|it|leave it|never ?mind|nvm|${never}))*$`).test(words);
  const change = yes || no ? "" : words.match(new RegExp(`^(?:no|nah|nope|wait|actually|${YES_WORD}) (?:(?:but|and|please|can you|make it|change it to|move it to|do it|add it) )*(.+)$`))?.[1] || "";
  return { yes, no, change };
}

function whenWords(date, time = "") {
  return `${formatDate(date) || "no date"}${time ? ` at ${formatClock(time)}` : ""}`;
}

function schoolPlanProblem(plan = {}) {
  return plan.notSetUp ? "No school calendar is set up yet, so AATA does not know your A and B days." : "AATA could not read the school calendar. AATA may have stopped.";
}

// 250 seconds is "4 minutes 10 seconds". Seconds are left out from an hour on.
function secondWords(total) {
  const seconds = Math.max(0, Math.round(total)), rest = seconds % 60;
  return seconds >= 3600 ? minuteWords(Math.floor(seconds / 60)) : [minuteWords(Math.floor(seconds / 60)), rest || !seconds ? `${rest} second${rest === 1 ? "" : "s"}` : ""].filter(Boolean).join(" ");
}

// "5 Minutes Timer" from the router reads as "5 minute timer".
function timerTitle(title = "") {
  return String(title).replace(/\b(Second|Minute|Hour)s?\b/g, unit => unit.toLowerCase().replace(/s$/, "")).replace("Timer", "timer");
}

function webDestination(query = "", route = null) {
  const link = /https?:\/\/\S+/.exec(query)?.[0];
  if (link) return `AATA will open ${safeHostLabel(link)}.`;
  if (/weather/i.test(`${route?.category || ""} ${route?.toolMode || ""}`)) return "The place name goes to Open-Meteo, a weather website.";
  return "AATA will look this up on Wikipedia. Only your search words are sent.";
}

// Turns an error code into words a student can act on. `blocked` means the AI cannot answer until
// something outside AATA is fixed.
export function explainError(code = "", message = "", next = "", command = "", route = null) {
  const known = String(code || "AATA_ERROR"), text = String(message || ""), tool = String(route?.toolMode || "none");
  if (/Backend is not reachable|Failed to fetch|Load failed|NetworkError/i.test(text)) return { code:"AATA_STOPPED", message:"AATA has stopped.", next:"Double-click the Start AATA file again, then press Try again.", command:"", blocked:true };
  if (known === "OLLAMA_OFFLINE") return { code:known, message:"The AI is not running.", next:"Open the Ollama app, then press Try again. Tasks, calendar, memory and timers still work.", command:command || STARTUP_COMMANDS.ollama, blocked:true };
  if (known === "MODEL_MISSING") return { code:known, message:`The AI model ${command.split(" ").pop() || "AATA needs"} is not installed.`, next:"Open the Start AATA file again and answer Y, or run the command under Details.", command, blocked:true };
  if (/timed out/i.test(text)) return { code:"TOOK_TOO_LONG", message:"That took too long, so AATA stopped waiting.", next:"Try again, or ask for something shorter.", command };
  if (known === "CODE_EXECUTION_DISABLED") return { code:known, message:"Running Python is turned off in AATA.", next:"You can copy the code and run it yourself.", command };
  if (["WEB_NO_RESULTS", "RESEARCH_SOURCES_UNAVAILABLE"].includes(known)) return { code:known, message:"AATA found no Wikipedia article about that.", next:"Check the spelling, or name one person, place, event or idea.", command };
  if (known === "WIKIPEDIA_BUSY") return { code:known, message:"Wikipedia asked AATA to slow down.", next:"Nothing was looked up. Wait a minute, then try again.", command };
  if (known === "WEB_PROVIDER_FAILED" || known === "TOOL_FAILED" && (tool.includes("search") || tool.startsWith("web_") || tool === "research")) return { code:known, message:"The Wikipedia lookup did not work.", next:"Nothing was looked up. Check your internet connection, then try again.", command };
  if (known.startsWith("WEATHER") || known === "TOOL_FAILED" && tool === "weather") return { code:known, message:"AATA could not get the weather.", next:"Check the place name and your internet connection, then try again.", command };
  if (known === "ACTION_NOT_EXECUTED") return { code:known, message:"The AI said it did something that AATA did not do, so its answer is hidden.", next:"Nothing was changed. Try again, or say it another way.", command };
  if (/failed before producing|failed before verified|no tool proof|route contract|execution plan|authorized (?:web|weather) tool|neither user-facing/i.test(text)) return { code:known, message:"That did not work.", next:"Nothing was changed. Try again, or say it another way.", command };
  return { code:known, message:text || "Something went wrong.", next, command };
}

function parseComparisonEntities(text) {
  const value = String(text || "").replace(/^(compare|comparison matrix for|make a comparison for)\s+/i, "").trim();
  const match = value.match(/^(.+?)\s+(?:vs\.?|versus|against|and)\s+(.+)$/i);
  if (!match) return ["Option A", "Option B"];
  return [match[1], match[2]]
    .map(item => item.replace(/[?.!]+$/g, "").trim())
    .filter(Boolean)
    .slice(0, 2);
}

function sanitizeJournalPayload(value, depth = 0) {
  if (depth > 3) return "[nested]";
  if (value == null) return value;
  if (typeof value === "string") return value.length > 400 ? `${value.slice(0, 397)}...` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 8).map(item => sanitizeJournalPayload(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 18)) {
      if (["textPreview", "response", "history", "raw", "content"].includes(key) && typeof item === "string") {
        out[key] = sanitizeJournalPayload(item.slice(0, 400), depth + 1);
      } else {
        out[key] = sanitizeJournalPayload(item, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function formatJournalEntry(entry = {}) {
  const payload = entry.payload || {};
  switch (entry.eventType) {
    case "local_action":
      return `local:${payload.kind || payload.action?.kind || "action"}`;
    case "graph_opened":
      return `graph:${(payload.expressions || []).join(", ") || payload.expression || "opened"}`;
    case "file_uploaded":
      return `file:${payload.fileName || payload.name || "uploaded"}`;
    case "file_teach_started":
      return `teach:${payload.fileName || "file"}`;
    case "file_plan_started":
      return `plan:${payload.fileName || "file"}`;
    case "file_quiz_started":
      return `quiz:${payload.fileName || "file"}:${payload.mode || "diagnostic"}`;
    case "file_unreadable":
      return `file_unreadable:${payload.fileName || "file"}:${payload.action || "study"}`;
    case "task_added":
      return `task_added:${payload.title || ""}`;
    case "task_completed":
      return `task_done:${payload.title || ""}`;
    case "calendar_event_added":
      return `calendar:${payload.title || payload.date || ""}`;
    case "memory_stored":
      return `memory:${payload.title || ""}`;
    case "widget_rendered":
      return `widget:${payload.type || ""}`;
    case "model_responded":
      return `model:${payload.agentMode || ""}:${(payload.widgetTypes || []).join(",")}`;
    default:
      return `${entry.eventType || "event"}:${JSON.stringify(payload).slice(0, 120)}`;
  }
}

function safeWebUrl(value) {
  try {
    const url = new URL(String(value || ""), globalThis.location?.href || "http://localhost/");
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function safeHostLabel(value) {
  try { return new URL(String(value || ""), globalThis.location?.href || "http://localhost/").hostname; } catch { return ""; }
}

function isReadOnlyHost(value) {
  const host = safeHostLabel(value).toLowerCase();
  if (!host) return true;
  return [...READ_ONLY_HOSTS].some(blocked => host.includes(blocked));
}

function sanitizeFileName(value) {
  return String(value || "web-resource").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72) || "web-resource";
}

function extractReadableToolText(result = {}) {
  const content = result?.widget?.content || result?.content || {};
  return String(content.text || content.readableText || content.markdown || content.summary || "").trim();
}

export function isSuccessfulToolResult(result = {}) {
  return result?.ok !== false && !result?.action_evidence?.toolProof?.error && result?.widget?.type !== "system_fix";
}

function formatMode(mode){ return {automatic:"Auto",sage_only:"SAGE",vera_only:"VERA",peer_review:"Both"}[mode] || mode; }

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    // After an update a browser can hold on to the old page and pair it with this newer code. That
    // mix does not work, so ask for the page under a fresh address, once.
    if (!document.getElementById("home-top") && !location.search) { location.replace(`${location.pathname}?fresh=${Date.now()}`); return; }
    window.AATA = new AATAApp();
  });
}
