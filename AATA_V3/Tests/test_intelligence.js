import { core, widgets } from "./module_specifiers.js";
const { buildCheckInPrompt, AATARouter, AATAMemoryGraph, AATAFocus, parseFocusText, AATASCI, IdempotencyLedger, applySCIRecommendationPolicy, buildUnderstandingPlan, computeNextAction, computeTaskScore, emptyMemory, emptySCIState, scoreTaskComplexity, validateActionClaim, validateTICContract } = core;
const { WidgetManager, decideWidgetRendering, isWidgetContentEmpty, weatherGlyph, weatherPercent, weatherDayLabel, isAllowedWidgetType, latexToGraphExpression, scoreWidgetUtility, validateWidgetContent, widgetTypesForControl, projectileMetrics, projectilePosition, projectPoint3d, conceptEquationPath, motionAnimationDone } = widgets;
import { describeRoute, explainError, minimalMarkdown, resolveClarificationFollowUp } from "../App/AATA_App.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function fakeClassList() {
  const values = new Set();
  return {
    add(...names) { names.forEach(name => values.add(name)); },
    remove(...names) { names.forEach(name => values.delete(name)); },
    toggle(name, force) {
      const enabled = force === undefined ? !values.has(name) : Boolean(force);
      if (enabled) values.add(name); else values.delete(name);
      return enabled;
    },
    contains(name) { return values.has(name); }
  };
}

function fakeElement() {
  const content = { style: {} };
  return {
    classList: fakeClassList(),
    removed: false,
    querySelector(selector) { return selector === ".widget-content" ? content : null; },
    scrollIntoView() {},
    remove() { this.removed = true; }
  };
}

const app = {
  el: {},
  toast() {},
  updateWidgetCounts() {}
};
const manager = new WidgetManager(app);
const graph = { id: "graph_1", type: "graph_widget", side: "right", data: { title: "Graph", pinned: false, minimized: false, content: { expressions: [{ text:"sin(x)", visible:true }] } }, element: fakeElement(), createdAt: 1 };
const tasks = { id: "tasks_1", type: "tasks", side: "left", data: { title: "Tasks", pinned: true, minimized: false }, element: fakeElement(), createdAt: 2 };
manager.widgets.set(graph.id, graph);
manager.widgets.set(tasks.id, tasks);
manager.markActive(graph.id);

let snapshot = manager.getContextSnapshot();
assert(snapshot.count === 2, "widget context should report the complete widget count");
assert(snapshot.activeWidget?.id === "graph_1", "widget context should track the active widget");
assert(snapshot.activeWidget?.context?.expressions?.[0] === "sin(x)", "active widget context should carry a bounded semantic hint");
assert(snapshot.visibleCount === 2 && snapshot.minimizedCount === 0, "widget context should distinguish visible and minimized widgets");
assert(snapshot.widgetIndex.length === 2, "widget context should expose a lightweight lifecycle index");
assert(widgetTypesForControl("memory").includes("memory_inbox"), "widget control groups should include related memory widgets");
assert(scoreWidgetUtility({ outputStructure:"prose", dataSize:1 }) === 0, "a single prose result should not create a widget");
assert(scoreWidgetUtility({ outputStructure:"interactive", dataSize:1, interactionRequired:true }) >= 50, "interactive output should earn a widget");
assert(decideWidgetRendering({ type:"text", content:{ text:"Four" } }, { originalInput:"what is 2+2?", routeTarget:"SAGE_RESPONSE" }, snapshot).action === "prose", "short text responses should remain prose");
assert(decideWidgetRendering({ type:"graph_widget", content:{ expressions:[] } }, { originalInput:"open graph", routeTarget:"WIDGET_RENDER" }, snapshot).action !== "prose", "explicit graph requests should render a widget");
assert(isAllowedWidgetType("formula_scratchpad"), "formula scratchpad should be a registered typed widget");
assert(validateWidgetContent("formula_scratchpad", { latex:"\\frac{x^2}{4}", history:[] }).valid, "formula scratchpad should accept a valid local formula payload");
assert(validateWidgetContent("study_session_summary", { timerId:"timer_1", title:"Calculus", plannedSeconds:1500, interruptions:0, awaySeconds:0, nextAction:"Review limits" }).valid, "study summaries should accept zero-interruption sessions");
assert(!validateWidgetContent("study_session_summary", { timerId:"timer_1", title:"Calculus", plannedSeconds:1500, interruptions:-1, awaySeconds:0, nextAction:"Review limits" }).valid, "study summaries should reject impossible negative interruption counts");
assert(latexToGraphExpression("f(x)=\\frac{x^2}{4}+\\sin(x)") === "(x^2)/(4)+sin(x)", "formula graph handoff should convert common LaTeX deterministically");
let completionCallbacks = 0;
app.recordStudySessionSummary = () => { completionCallbacks += 1; };
const completedTimerState = { timerId:"timer_once", type:"timer", title:"Review", total:60, remaining:0, status:"running", paused:false, pausedAt:null, intervalId:null, completionRecorded:false };
manager.completeTimer("timer_widget", completedTimerState);
manager.completeTimer("timer_widget", completedTimerState);
assert(completionCallbacks === 1 && completedTimerState.completionRecorded, "timer completion should create exactly one durable study summary");

assert(manager.minimizeType("graph_widget", true) === 1, "minimizing an existing widget should report one state change");
snapshot = manager.getContextSnapshot();
assert(snapshot.widgets.find(widget => widget.id === "graph_1")?.minimized, "minimized widget state should be observable");
assert(snapshot.activeWidget?.id === "tasks_1", "minimized widgets should be excluded from pronoun resolution");
assert(manager.minimizeType("graph_widget", true) === 0, "repeating an idempotent minimize should report no state change");
assert(manager.restoreType("graph_widget") === 1, "explicitly restoring a minimized widget should report a state change");
assert(!manager.getContextSnapshot().activeWidget?.minimized, "restored active widget should be visible");
assert(manager.resizeType("graph_widget", "expanded") === 1, "resizing a widget should report a state change");
assert(manager.getContextSnapshot().activeWidget?.size === "expanded", "widget context should expose the current size");
assert(manager.resizeType("graph_widget", "expanded") === 0, "repeating a resize should be idempotent");
assert(!manager.stepWidgetSize("graph_1", 1), "Bigger should do nothing at the largest size");
assert(manager.stepWidgetSize("graph_1", -1) && manager.stepWidgetSize("graph_1", -1), "Smaller should step down one size at a time");
assert(manager.getContextSnapshot().activeWidget?.size === "compact", "stepping down from expanded should end at compact");

const routeState = {
  webMode: false,
  agentMode: "automatic",
  activeTimers: 0,
  widgetContext: manager.getContextSnapshot(),
  recentActionEvidence: { actionKind: "graph_open", success: true },
  lastRouteContext: null,
  sci: null
};
const router = new AATARouter(() => routeState);

assert(scoreTaskComplexity("what is 2+2?").recommendedMode === "sage_only", "short factual prompts should prefer SAGE");
assert(scoreTaskComplexity("compare the philosophical implications of determinism and free will across Kant, Hume, and modern neuroscience").recommendedMode === "vera_only", "multi-constraint analysis should prefer VERA");

let route = router.route("minimize it");
assert(route.action?.kind === "widget_minimize_type", "minimize it should target the active widget");
assert(route.action?.widgetId === "graph_1", "contextual widget commands should preserve the resolved widget id");
const resolvedGraphId = route.action.widgetId;
assert(route.routeTarget === "LOCAL_ACTION", "widget lifecycle commands should remain local actions, not model-render requests");
assert(route.action.idempotencyKey === route.tic.idempotencyKey, "TIC should carry the exact local execution idempotency key");
assert(route.routeMetadata.executionId === route.action.idempotencyKey, "route metadata should preserve the execution id");
assert(router.route("minimize it").action.idempotencyKey !== route.action.idempotencyKey, "a new user command should receive a fresh execution key");
assert(route.tic?.widgetEffect?.expectedState === "minimized", "TIC should state the expected widget lifecycle effect");
assert(route.sciContext?.widgetContext?.activeWidget?.id === "graph_1", "router context should carry live widget awareness");
assert(route.sciContext?.recentActionEvidence?.success, "router context should carry verified recent action evidence");
assert(route.routeMetadata?.understanding?.authority === "deterministic_pre_route", "every route should carry a pre-route understanding plan");
assert(route.routeMetadata.understanding.requests.includes("workspace_control"), "pre-route understanding should recognize workspace control without becoming a second router");
assert(validateTICContract(route).ok, "a finalized route should satisfy its complete TIC contract");
const tamperedRoute = JSON.parse(JSON.stringify(route));
tamperedRoute.tic.requiredAction = "task_delete";
tamperedRoute.routeMetadata.tic = tamperedRoute.tic;
assert(!validateTICContract(tamperedRoute).ok, "TIC validation should reject action metadata changed after routing");
const unresolvedPlan = buildUnderstandingPlan("explain this", "explain this", {});
assert(unresolvedPlan.unresolvedReferences.includes("context_reference"), "pre-route understanding should expose unresolved pronouns before execution");
const clarificationFollowUp = resolveClarificationFollowUp({ original:"learn", expiresAt:10_000 }, "calculus", 5_000);
assert(clarificationFollowUp.consumed && clarificationFollowUp.input === "learn calculus", "a short clarification answer should complete the pending intent");
const afterRefusal = resolveClarificationFollowUp({ original:"open the study workspace", refusal:true, expiresAt:10_000 }, "what is DNA", 5_000);
assert(afterRefusal.input === "what is DNA" && afterRefusal.replaced && !afterRefusal.consumed, "a message after a refusal should stand on its own");
const clarificationReplacement = resolveClarificationFollowUp({ original:"learn", expiresAt:10_000 }, "open tasks", 5_000);
assert(!clarificationReplacement.consumed && clarificationReplacement.input === "open tasks", "an explicit new command should replace a pending clarification instead of being merged");

route = router.route("restore graph widget");
assert(route.action?.kind === "widget_restore_type", "restore graph widget should use a deterministic local lifecycle action");
assert(route.contextFlags?.includeWidgets, "widget lifecycle routes should request widget context");
route = router.route("make graph widget bigger");
assert(route.action?.kind === "widget_resize_type" && route.action.size === "expanded", "natural widget resize commands should produce a typed local action");
route = router.route("focus graph widget");
assert(route.action?.kind === "widget_focus_type" && route.action.widgetType === "graph_widget", "natural focus commands should resolve a concrete widget type");

routeState.sci = { activeFile: { fileId:"file_1", fileName:"notes.pdf" } };
route = router.route("explain this");
assert(route.action?.kind !== "file_teach", "bare pronouns should not target a stale active file while another widget is active");
assert(route.sciContext?.widgetContext?.activeWidget?.context?.expressions?.includes("sin(x)"), "AI handoff should know the active graph expression");
route = router.route("explain this PDF");
assert(route.action?.kind === "file_teach", "explicit file references should still target the active PDF");
routeState.sci = null;

manager.markActive("tasks_1");
assert(manager.closeType("__active__", resolvedGraphId) === 1, "execution should honor the widget id resolved by the router even if focus changes");
assert(manager.widgets.size === 1, "closed widgets should leave the state map synchronously");
assert(manager.getContextSnapshot().activeWidget?.id === "tasks_1", "widget focus should fall back to the most recent remaining widget");
assert(manager.getContextSnapshot().lifecycleEvidence.some(item => item.widgetId === "graph_1" && item.action === "close"), "widget context should retain lifecycle evidence");

manager.closeType("tasks");
routeState.widgetContext = manager.getContextSnapshot();
route = router.route("close graph widget");
assert(route.tic?.missing?.includes("widget"), "TIC should expose a missing lifecycle target instead of assuming success");
route = router.route("close it");
assert(route.action?.kind !== "widget_close_type", "close it should not invent a widget target when none is active");
route = router.route("upload pdf");
assert(!route.tic?.missing?.includes("file"), "opening the file picker should not require an already-active file");

let standbyEntries = 0;
const restingManager = new WidgetManager({
  el:{}, chatLog:[], busy:false, isFocusMode:false,
  standby:{ enter(){ standbyEntries += 1; } },
  updateWidgetCounts(){}
});
const restingWidget = { id:"resting_1", type:"timer", side:"left", data:{title:"Timer",pinned:false,minimized:false}, element:fakeElement(), createdAt:1 };
restingManager.widgets.set(restingWidget.id, restingWidget);
restingManager.close(restingWidget.id);
await new Promise(resolve => setTimeout(resolve, 180));
assert(standbyEntries === 1, "closing the final widget in an empty workspace should restore standby");

// Notes are gone. What an older version kept in the browser waits there until it is in Memory.md.
const browserStore = new Map();
globalThis.localStorage = { getItem:key => browserStore.get(key) ?? null, setItem:(key, value) => browserStore.set(key, String(value)), removeItem:key => browserStore.delete(key) };
let savedLayout = {
  widgets:[{ id:"n1", type:"notes", title:"Notes", pinned:false, content:{ text:"cells divide" } }, { id:"n2", type:"notes", title:"Notes", content:{ text:"  " } }, { id:"t1", type:"timer", pinned:true, title:"Timer", content:{} }],
  closedNotes:[{ title:"Chemistry notes", text:"acids" }, { title:"Notes", text:"cells divide" }]
};
const notesManager = new WidgetManager({ el:{}, chatLog:[], storage:{ setWidgets(payload){ savedLayout = payload; }, getWidgets(){ return savedLayout; } } });
notesManager.create = () => null;
notesManager.restorePinned();
notesManager.persistPinned();
assert(JSON.stringify(notesManager.oldNotes()) === JSON.stringify([{ title:"Notes", text:"cells divide" }, { title:"Chemistry notes", text:"acids" }]), "old notes should survive a layout save until they are moved, once each");
notesManager.dropOldNotes();
assert(!notesManager.oldNotes().length && !savedLayout.closedNotes, "moved notes should not be offered again");
assert(JSON.parse(browserStore.get("AATA_NotesBackup_v1")).length === 2, "a copy of moved notes should stay in the browser");
savedLayout = [{ type:"notes", title:"Old", content:{ text:"from a bare list" } }];
assert(notesManager.oldNotes()[0]?.text === "from a bare list", "notes in the oldest layout should be found too");
delete globalThis.localStorage;

// A quiz the student closed must not reopen by itself at the next start.
const resumeState = { mode:"quiz", fileId:"file_1" };
const quizManager = new WidgetManager({ el:{}, chatLog:[], sci:{ state:{ resumeState } } });
quizManager.widgets.set("quiz_1", { id:"quiz_1", type:"file_quiz", side:"right", data:{ title:"Quiz", content:{ fileId:"file_1" } }, element:fakeElement(), createdAt:1 });
quizManager.close("quiz_1");
assert(resumeState.closed === true, "closing a quiz should stop it from reopening at start");

// The question asked before a calendar change has to pass the card check, or it never shows.
assert(validateWidgetContent("sci_confirmation", { route:{ action:{ kind:"calendar_add" } }, original:"add event test friday", question:"Add this event?" }).valid, "a confirmation with a question should be shown");

// Errors: plain words first, with the code and command kept for the details.
const aiOff = explainError("OLLAMA_OFFLINE", "Ollama is not running", "", "ollama serve");
assert(/AI is not running/.test(aiOff.message) && aiOff.command === "ollama serve" && aiOff.code === "OLLAMA_OFFLINE", "the AI being off should be said plainly and keep its command");
assert(explainError("MODEL_REQUEST_FAILED", "Backend is not reachable. Check FastAPI on port 8000.").message === "AATA has stopped.", "a stopped backend should not mention FastAPI");
assert(/Wikipedia lookup did not work/i.test(explainError("TOOL_FAILED", "The requested tool failed before producing verified evidence.", "", "", { toolMode:"web_search" }).message), "a failed lookup should say the lookup did not work");
assert(/Python is turned off/.test(explainError("CODE_EXECUTION_DISABLED", "AATA got no answer.").message), "a Run that is turned off should say so");
assert(/no Wikipedia article/.test(explainError("RESEARCH_SOURCES_UNAVAILABLE", "No sources.").message), "research without articles should say Wikipedia has none");
assert(!/internet/.test(explainError("WEB_NO_RESULTS", "").next), "no match should not blame the internet connection");
assert(/Wait a minute/.test(explainError("WIKIPEDIA_BUSY", "").next), "a busy Wikipedia should say when to try again");

// The hint above the box says what will really happen.
for (const [text, webMode, hint] of [
  ["look up photosynthesis", true, /^Looks it up on Wikipedia$/],
  ["look up photosynthesis", false, /^Needs the internet$/],
  ["latest AI news", true, /^Not on Wikipedia$/],
  ["latest AI news", false, /^Not on Wikipedia$/],
  ["/research the causes of World War I", false, /^Wikipedia research/],
  ["who was ada lovelace", true, /^Looks it up on Wikipedia$/],  // Facts are looked up while Web is on.
  ["who was ada lovelace", false, /^Quick answer/]
]) assert(hint.test(describeRoute(new AATARouter(() => ({ webMode })).route(text))), `the hint for "${text}" with web ${webMode ? "on" : "off"} should match ${hint}`);

// Article links under an answer can be clicked. Any other link stays text.
const linked = minimalMarkdown("From Wikipedia: [1] [M*A*S*H (film)](https://en.wikipedia.org/wiki/M%2AA%2AS%2AH_%28film%29)");
assert(/<a href="https:\/\/en\.wikipedia\.org\/wiki\/M%2AA%2AS%2AH_%28film%29" target="_blank" rel="noopener noreferrer">M\*A\*S\*H \(film\)<\/a>/.test(linked), `a Wikipedia link should be clickable: ${linked}`);
for (const text of ["[x](https://evil.example/wiki/A)", "[x](https://en.wikipedia.org.evil.example/wiki/A)", "[x](javascript:alert(1))", '[x](https://en.wikipedia.org/wiki/A"onclick="b)', "[<img src=x>](https://en.wikipedia.org/wiki/A)"]) {
  const shown = minimalMarkdown(text);
  assert(!/<img|onclick="|javascript:[^<]*"/.test(shown) && (!shown.includes("<a ") || text.startsWith("[<img")), `an unsafe link must stay text: ${shown}`);
}
assert(explainError("PROMPT_TOO_LONG", "This is too long.", "Shorten it.").message === "This is too long.", "clear messages should be kept");

routeState.widgetContext = {
  count: 13,
  widgets: Array.from({ length: 12 }, (_, index) => ({ id:`task_${index}`, type:"tasks" })),
  widgetIndex: [...Array.from({ length: 12 }, (_, index) => ({ id:`task_${index}`, type:"tasks" })), { id:"graph_13", type:"graph_widget" }],
  activeWidget: { id:"task_0", type:"tasks" }
};
route = router.route("close graph widget");
assert(!route.tic?.missing?.includes("widget"), "TIC should find lifecycle targets beyond the compact semantic-context limit");
routeState.widgetContext = manager.getContextSnapshot();

const persistedTimers = [];
const removedTimers = [];
const timerApp = {
  el: {},
  toast() {},
  updateWidgetCounts() {},
  persistTimerState(timer) { persistedTimers.push(timer); },
  removeTimerState(timerId) { removedTimers.push(timerId); }
};
const timerManager = new WidgetManager(timerApp);
const timerRecord = {
  id:"timer_widget_1",
  type:"timer",
  side:"right",
  data:{ type:"timer", title:"Durable timer", pinned:true, content:{} },
  element:fakeElement(),
  createdAt:3
};
timerManager.widgets.set(timerRecord.id, timerRecord);
timerManager.startTimer(timerRecord.id, {
  type:"timer",
  title:"Durable timer",
  content:{ timerId:"timer-durable-1", duration_seconds:30, remaining_seconds:10, status:"running", lastUpdatedAt:new Date(Date.now()-20_000).toISOString() }
});
assert(timerManager.timers.get(timerRecord.id)?.status === "completed", "running timers should catch up against wall-clock time after reload");
assert(persistedTimers.at(-1)?.status === "completed", "timer catch-up should persist its completed state through the session owner");
timerManager.timerAction(timerRecord.id, "add-five");
assert(timerManager.timers.get(timerRecord.id)?.remaining === 300, "adding five minutes should extend a completed timer by exactly 300 seconds");
assert(timerManager.timers.get(timerRecord.id)?.status === "running", "extending a completed timer should resume it");
timerManager.close(timerRecord.id);
assert(removedTimers.includes("timer-durable-1"), "closing a timer should remove it from durable session state");

timerManager.widgets.set(timerRecord.id, timerRecord);
timerManager.startTimer(timerRecord.id, { type:"timer", title:"Restarted", content:{ timerId:"timer-old", duration_seconds:60, remaining_seconds:30, status:"paused" } });
timerManager.timerAction(timerRecord.id, "reset");
assert(removedTimers.includes("timer-old") && timerManager.timers.get(timerRecord.id).timerId !== "timer-old", "restarting a timer must drop its old saved copy, or two timers come back after a reload");
timerManager.close(timerRecord.id);

const taskCard = new WidgetManager({
  tasks:{ tasks:[{ id:"a", title:"Open one", status:"active" }, { id:"b", title:"Finished one", status:"completed" }, { id:"c", title:"Removed one", status:"deleted" }] },
  getRankedTasks(){ return this.tasks.tasks.filter(task => task.status === "active"); }
}).renderTasks();
assert(taskCard.includes("Finished one") && /done \(1\)/i.test(taskCard), "the task card must count and list finished tasks");
assert(!taskCard.includes("Removed one"), "deleted tasks must stay out of the task card");

const priorDocument = globalThis.document;
globalThis.document = { body:{ classList:fakeClassList() } };
try {
  let sessionSaves = 0;
  const focusWidgets = new Map();
  const focusApp = {
    sessions:{ focusSessions:[] },
    isFocusMode:false,
    memory:{ createFromText(){ throw new Error("focus must not create memory implicitly"); } },
    calendar:{ addFocusEvent(){ throw new Error("focus must not create calendar events implicitly"); }, markEventComplete(){} },
    widgets:{
      widgets:focusWidgets,
      minimizeIrrelevantForFocus(){},
      create(data){ const id=data.id || `focus-widget-${focusWidgets.size+1}`; const record={id,type:data.type,data}; focusWidgets.set(id,record); return record; },
      openSingleton(){},
      bringForward(){},
      closeType(){ return 1; }
    },
    async saveSessions(){ sessionSaves += 1; },
    async saveCalendar(){},
    toast(){},
    updateStatusBar(){}
  };
  const focus = new AATAFocus(focusApp);
  const firstFocus = await focus.start("calculus 25/5");
  const duplicateFocus = await focus.start("biology 50/10");
  assert(firstFocus.id === duplicateFocus.id, "overlapping focus requests should return the existing session");
  assert(focusApp.sessions.focusSessions.length === 1, "overlapping focus requests must not create duplicate sessions");
  assert(firstFocus.calendarEventId === null && firstFocus.memoryNodeId === null, "focus should not silently create calendar or memory records");
  await focus.end();
  assert(firstFocus.status === "completed" && sessionSaves === 2, "focus start and end should persist only canonical session state");

  // parseFocusText only ever recognised Pomodoro slash notation ("50/5") for a
  // duration, so plain phrasing the router's own parseFocus trigger explicitly
  // promises to support ("start a 25 minute focus block") silently fell back to a
  // hardcoded 50 minutes no matter what number the user typed.
  const plainFocus = await focus.start("start a 25 minute focus block");
  assert(plainFocus.workMinutes === 25, "plain-English minute phrasing must set the requested duration, not the 50-minute default");
  assert(plainFocus.goal === "Deep Work", "a duration-only request with no named topic should not turn the trigger phrase itself into the session goal");
  await focus.end();

  const namedDurationFocus = await focus.start("begin a 90 minute focus block");
  assert(namedDurationFocus.workMinutes === 90, "a second plain-English duration must also be honored, not just the first one tested");
  await focus.end();

  // An unreasonable duration (likely a typo) must fall back to the default rather
  // than silently truncate — an earlier version of this fix matched "9999 minute"
  // by only capturing its first 3 digits ("999"), producing a plausible-looking but
  // wrong number instead of visibly failing.
  const bogusFocus = await focus.start("start a 9999 minute focus block");
  assert(bogusFocus.workMinutes === 50, "an absurd duration must fall back to the default, not a truncated partial match");
  await focus.end();

  // Closing or cancelling the focus card used to leave the session "active" in saved data, which
  // hid the home screen for good and made every later "start focus" do nothing.
  focusApp.focus = focus;
  focusApp.el = {};
  focusApp.updateWidgetCounts = () => {};
  const focusManager = new WidgetManager(focusApp);
  for (const how of ["close", "cancel", "typed cancel"]) {
    focusWidgets.clear();
    const session = await focus.start("chemistry");
    assert(focusApp.isFocusMode && session.status === "active", "starting focus should turn focus mode on");
    const card = { id:"focus-card", type:"focus", side:"right", data:{ title:"Focus", content:{ focusSessionId:session.id } }, element:fakeElement(), createdAt:1 };
    focusManager.widgets.set(card.id, card);
    focusManager.timers.set(card.id, { timerId:session.id, intervalId:null });
    if (how === "close") focusManager.close(card.id);
    else if (how === "cancel") focusManager.timerAction(card.id, "cancel");
    else focusManager.controlTimers("cancel");
    assert(session.status === "completed" && session.endedAt && !focusApp.isFocusMode, `focus session must end after ${how}`);
  }
  assert((await focus.start("biology")).status === "active", "a new focus session must start after the last one was cancelled");
  await focus.end();
} finally {
  if (priorDocument === undefined) delete globalThis.document;
  else globalThis.document = priorDocument;
}

const overdueState = emptySCIState();
overdueState.tasks = [{
  id: "late_1",
  title: "Submit final project",
  status: "active",
  priority: "high",
  dueDate: new Date(Date.now() - 48 * 3600000).toISOString().slice(0, 10),
  dueTime: "09:00",
  estimatedMinutes: 45
}];
const overdueDecision = computeNextAction(overdueState, "STANDBY_TICK");
assert(overdueDecision.action === "FOCUS_SESSION", "overdue active tasks should remain urgent SCI candidates");
assert(/overdue/i.test(overdueDecision.reason), "SCI should label overdue tasks honestly");
assert(Number.isFinite(computeTaskScore({ title: "Malformed", dueDate: "not-a-date", updatedAt: "bad", estimatedMinutes: "bad" })), "malformed task dates should never poison SCI scoring with NaN");
const firstRecommendation = applySCIRecommendationPolicy(overdueDecision, overdueState, "STANDBY_TICK", 1_000_000);
assert(!firstRecommendation.suppressed && ["gentle", "passive", "immediate"].includes(firstRecommendation.interruption), "a fresh urgent SCI recommendation should be eligible to surface");
overdueState.recentRecommendations = [{ id:firstRecommendation.recommendationId, type:firstRecommendation.recommendationType, signature:firstRecommendation.signature, timestamp:1_000_000 }];
const repeatedRecommendation = applySCIRecommendationPolicy(overdueDecision, overdueState, "STANDBY_TICK", 1_000_001);
assert(repeatedRecommendation.suppressed && repeatedRecommendation.suppressionReason === "cooldown", "SCI should suppress duplicate recommendations during cooldown");
overdueState.currentFocus = { id:"focus-1", status:"active" };
const focusSuppressed = applySCIRecommendationPolicy(overdueDecision, overdueState, "STANDBY_TICK", 10_000_000);
assert(focusSuppressed.suppressed && focusSuppressed.suppressionReason === "active_focus", "SCI should not interrupt an active focus session");

const durableSIWrites = [];
const durableSI = new AATASCI({ queueSIState: state => durableSIWrites.push(state) });
durableSI.hydrateDurable({ version:4, outcomeHistory:[], routePerformance:{}, feedbackHistory:[] });
const outcomeRoute = { routeTarget:"LOCAL_ACTION", confidence:0.9, intent:{category:"local.graph"}, action:{kind:"graph_open"} };
durableSI.recordOutcome(outcomeRoute, { actionKind:"graph_open", success:true });
const performance = durableSI.recordOutcome(outcomeRoute, { actionKind:"graph_open", success:false, error:"widget did not open" });
assert(performance.attempts === 2 && performance.successes === 1 && performance.failures === 1 && performance.successRate === 0.5, "SI should aggregate bounded route outcomes without mutating router policy");
assert(durableSIWrites.at(-1)?.outcomeHistory?.length === 2, "SI outcomes should be handed to the backend-owned persistence boundary");

const memory = new AATAMemoryGraph(emptyMemory());
const calculusMemory = memory.createFromText("I prefer studying calculus with worked examples", { source:"manual", importance:"high" });
memory.createFromText("I like short biology flashcards", { source:"manual", importance:"medium" });
assert(calculusMemory.verified, "explicit user memory should be marked verified with provenance");
assert(memory.search("how should I study calculus?")[0]?.id === calculusMemory.id, "memory retrieval should rank the relevant verified memory first");
assert(memory.findConflicts("I do not prefer studying calculus with worked examples").some(item => item.id === calculusMemory.id), "opposite preferences on the same topic should be surfaced as conflicts");

let claim = validateActionClaim("I added the task to your todo list.", { routeTarget: "TASK_ACTION", action: { kind: "task_add" } }, {});
assert(!claim.ok, "route intent alone must not prove that an action completed");
claim = validateActionClaim("I added the task to your todo list.", {}, { action_evidence: { success: true, actionKind: "task_add" } });
assert(claim.ok, "verified successful action evidence should support a completion claim");

const ledger = new IdempotencyLedger();
let executionCount = 0;
const mutation = async () => {
  executionCount += 1;
  await Promise.resolve();
  return { saved: true };
};
const [firstExecution, retriedExecution] = await Promise.all([ledger.run("same-mutation", mutation), ledger.run("same-mutation", mutation)]);
assert(executionCount === 1, "concurrent retries with one idempotency key should execute once");
assert(firstExecution === retriedExecution, "idempotent retries should receive the same completed result");
await ledger.run("same-mutation", mutation);
assert(executionCount === 1, "completed idempotency keys should not execute twice");

console.log("AATA intelligence hardening tests passed.");


// ---- Check-in: specific question + one-tap options ----
const genericCheckIn = buildCheckInPrompt({}, emptySCIState());
assert(genericCheckIn.options.length >= 2, "a check-in must offer clickable answers");
assert(!/how is the current goal going/i.test(genericCheckIn.prompt), "the old unanchored prompt should be gone");

const focusCheckIn = buildCheckInPrompt({}, { ...emptySCIState(), currentFocus:{ goal:"Unit 4 review" } });
assert(/Unit 4 review/.test(focusCheckIn.prompt), "a focus check-in names the thing it asks about");
assert(focusCheckIn.options.some(o => o.value === "end"), "a running focus block can be ended from the check-in");

const taskCheckIn = buildCheckInPrompt({}, { ...emptySCIState(), tasks:[{ id:"t1", title:"Chapter 7 notes", status:"active" }] });
assert(/Chapter 7 notes/.test(taskCheckIn.prompt), "a task check-in names the task");
assert(buildCheckInPrompt({ prompt:"Custom question?" }, emptySCIState()).prompt === "Custom question?", "explicit prompts are preserved");

// ---- Widget choice: an empty card is worse than a sentence ----
assert(isWidgetContentEmpty({}) === true, "no keys is empty");
assert(isWidgetContentEmpty({ forecast: [], location: "" }) === true, "blank values are empty");
assert(isWidgetContentEmpty({ location: "Denver" }) === false, "a real value is not empty");
assert(isWidgetContentEmpty({ count: 0 }) === false, "zero is a real measured value");
assert(scoreWidgetUtility({ outputStructure:"visual", dataSize:0, contentEmpty:true }) === 0, "an empty visual card should not render");
assert(scoreWidgetUtility({ outputStructure:"visual", dataSize:3, contentEmpty:false }) >= 50, "a populated visual card still renders");
assert(scoreWidgetUtility({ outputStructure:"interactive", contentEmpty:true, interactionRequired:true }) >= 50, "empty interactive tools still open");
assert(decideWidgetRendering({ type:"graph_widget", content:{ expressions:[] } }, { originalInput:"open graph", routeTarget:"WIDGET_RENDER" }, snapshot).action !== "prose", "explicitly requested empty grapher still opens");
assert(decideWidgetRendering({ type:"weather", content:{} }, { originalInput:"how are you", routeTarget:"SAGE_RESPONSE" }, snapshot).action === "prose", "an empty weather card falls back to prose");

// ---- Weather rendering helpers ----
assert(weatherGlyph("Heavy rain showers") === "☔", "rain maps to a rain glyph");
assert(weatherGlyph("Clear sky") === "☀", "clear maps to sun");
assert(weatherGlyph("") === "○", "unknown conditions get a neutral glyph");
assert(weatherPercent("80%") === 80, "precipitation percent parses");
assert(weatherPercent("--") === -1, "unavailable precipitation is not shown as zero");
assert(weatherDayLabel("not-a-date") === "not-a-date", "unparseable dates pass through unchanged");

// --- Generative context visuals ---------------------------------------------------
// Projectile numbers are checked against closed-form kinematics, not against whatever
// the implementation happens to produce.
const shot = projectileMetrics({ speed: 25, angle: 40, gravity: 9.81, height: 0 });
const rad40 = (40 * Math.PI) / 180;
const expectedFlight = (2 * 25 * Math.sin(rad40)) / 9.81;
assert(Math.abs(shot.flight - expectedFlight) < 1e-9, "flight time must match 2·v₀·sinθ/g");
assert(Math.abs(shot.range - 25 * Math.cos(rad40) * expectedFlight) < 1e-9, "range must match v₀cosθ·t");
assert(Math.abs(shot.peak - (25 * Math.sin(rad40)) ** 2 / (2 * 9.81)) < 1e-9, "peak must match v₀²sin²θ/2g");
assert(Math.abs(projectilePosition(shot, shot.flight / 2).x - shot.range / 2) < 1e-9, "horizontal motion must stay uniform");
assert(Math.abs(projectilePosition(shot, shot.flight / 2).y - shot.peak) < 1e-9, "apex must occur at half the airtime for a ground launch");
assert(projectilePosition(shot, shot.flight * 5).y >= -1e-9, "position must clamp at landing instead of falling below the ground forever");

// The animation must end at landing rather than looping. requestAnimationFrame is
// throttled in hidden tabs, so the loop cannot be timed from an automated browser
// session; the stop rule is asserted directly instead.
assert(motionAnimationDone(shot, shot.flight) === true, "the loop must stop exactly at landing");
assert(motionAnimationDone(shot, shot.flight + 0.5) === true, "the loop must stay stopped past landing");
assert(motionAnimationDone(shot, shot.flight - 0.01) === false, "the loop must still run just before landing");
assert(motionAnimationDone(shot, 0) === false, "the loop must run at launch");
assert(motionAnimationDone(null, 1) === true, "a widget with no usable metrics must not animate at all");
assert(motionAnimationDone(shot, NaN) === true, "a non-finite timestamp must end the loop rather than spin forever");

const raised = projectileMetrics({ speed: 10, angle: 0, gravity: 9.81, height: 20 });
assert(Math.abs(raised.flight - Math.sqrt((2 * 20) / 9.81)) < 1e-9, "a horizontal launch from height must fall for sqrt(2h/g)");
assert(Math.abs(raised.peak - 20) < 1e-9, "a horizontal launch peaks at its launch height");

for (const bad of [null, {}, { speed: 0, angle: 45, gravity: 9.81 }, { speed: 10, angle: 45, gravity: 0 }, { speed: "fast", angle: 45, gravity: 9.81 }, { speed: 10, angle: NaN, gravity: 9.81 }]) {
  assert(projectileMetrics(bad) === null, "an unusable launch spec must yield no metrics rather than a plausible-looking default trajectory");
}

const cubeCorner = projectPoint3d({ x: 1, y: 0, z: 0 }, 0, 0, 10, 100, 100);
assert(Math.abs(cubeCorner.sx - 110) < 1e-9 && Math.abs(cubeCorner.sy - 100) < 1e-9, "an unrotated point must project to plain screen coordinates");
const spun = projectPoint3d({ x: 1, y: 0, z: 0 }, Math.PI / 2, 0, 10, 100, 100);
assert(Math.abs(spun.sx - 100) < 1e-6, "a quarter turn must swing the x axis onto the view axis");
assert(Math.abs(projectPoint3d({ x: 0, y: 0, z: 0 }, 1.1, 0.4, 10, 100, 100).sx - 100) < 1e-9, "the origin must stay fixed under any rotation");

assert(conceptEquationPath("x^2")?.startsWith("M"), "a plottable equation must produce a real path");
for (const junk of ["", "the derivative of velocity", "photosynthesis", "alert(1)"]) {
  assert(conceptEquationPath(junk) === null, `"${junk}" must draw no curve rather than a decorative fake one`);
}
// Passes the expression allowlist but is undefined across most of the sampled window, so
// there is not enough real curve to honestly draw.
assert(conceptEquationPath("sqrt(x-5)") === null, "an expression defined over only a sliver of the window must not be drawn as if it spanned it");
assert(conceptEquationPath("1/sqrt(x-0.9)") === null, "an expression real over well under half the window must be left undrawn rather than sketched from a few points");
assert(conceptEquationPath("sqrt(x)")?.startsWith("M"), "an expression defined over half the window is still worth plotting");
// ln/log share a prefix after substitution; chained replaces once produced Math.Math.log10
// and ln(x) silently failed to plot anywhere in the app.
assert(conceptEquationPath("ln(x)")?.startsWith("M"), "ln(x) must actually plot over the half of the window where it is defined");
assert(conceptEquationPath("log(x)")?.startsWith("M"), "log(x) must plot alongside ln(x)");

const visualSchema = (content) => validateWidgetContent("concept_visual", content);
assert(!visualSchema({ variant: "timeline", events: [] }).valid, "an empty timeline must be refused, not rendered as an empty shell");
assert(!visualSchema({ variant: "nonsense", events: [{ date: "1789-07-14", label: "x" }] }).valid, "an unknown visual variant must be refused");
assert(visualSchema({ variant: "timeline", events: [{ date: "1789-07-14", label: "Bastille" }] }).valid, "a dated event is a valid timeline");
assert(visualSchema({ variant: "timeline", events: [{ date: "1789-07-14", label: "Bastille" }, { label: "no date" }] }).content.events.length === 1, "entries missing a date must be dropped rather than dated arbitrarily");
assert(!visualSchema({ variant: "vectors", vectors: [{ label: "F", magnitude: "heavy", angle: 30 }] }).valid, "a non-numeric magnitude must not become a drawn arrow");
assert(!visualSchema({ variant: "motion", motion: { speed: -5, angle: 45 } }).valid, "an impossible launch must be refused at the schema, not silently defaulted");
assert(visualSchema({ variant: "structure3d", points3d: [{ x: 0, y: 0, z: 0 }], edges3d: [[0, 9]] }).content.edges3d.length === 0, "edges pointing at missing vertices must be dropped rather than crashing the renderer");
assert(isAllowedWidgetType("concept_visual"), "concept_visual must be a registered widget type");

// A 5,000-entry timeline built 5,000 DOM nodes before these caps existed.
const hugeTimeline = new WidgetManager({}).renderConceptVisual({ id: "w", content: visualSchema({
  variant: "timeline", events: Array.from({ length: 500 }, (_, i) => ({ date: "2020-01-01", label: `e${i}` }))
}).content });
const renderedNodes = (hugeTimeline.match(/visual-timeline-node/g) || []).length;
assert(renderedNodes > 0 && renderedNodes <= 60, `an oversized timeline must be capped, rendered ${renderedNodes} nodes`);
assert(/Showing the first 60 of 500/.test(hugeTimeline), "a truncated visual must say so rather than silently dropping entries");

// Truncating the arrows must not silently truncate the physics with them.
const manyVectors = Array.from({ length: 20 }, () => ({ label: "F", magnitude: 1, angle: 0 }));
const vectorCard = new WidgetManager({}).renderConceptVisual({ id: "w", content: visualSchema({ variant: "vectors", vectors: manyVectors }).content });
assert(/20\.00/.test(vectorCard), "the resultant must sum every vector, not just the ones the diagram could draw");
assert(/resultant covers all 20/.test(vectorCard), "a partially drawn diagram must say what the resultant actually covers");

// --- Focus session titles ------------------------------------------------------
// The trigger phrasings were only stripped when they made up the entire input, so
// "start a 25 minute focus block for calculus" kept "Start a  focus block" as the
// session title — which then read back verbatim inside the check-in prompt.
for (const [input, minutes, goal] of [
  ["start a 25 minute focus block for VERIFY", 25, "VERIFY"],
  ["start a 25 minute focus block", 25, "Deep Work"],
  ["begin a 90 minute focus block", 90, "Deep Work"],
  ["/focus 50/10 calculus", 50, "Calculus"],
  ["I need 45 minutes of focus", 45, "Deep Work"],
  ["focus 40 minutes on chemistry", 40, "Chemistry"],
  ["/focus apush reading", 50, "Apush reading"],
  // An out-of-range duration is refused, but the phrase must not survive as the title.
  ["start a 9999 minute focus block", 50, "Deep Work"],
  ["start a 0 minute focus block", 50, "Deep Work"],
]) {
  const parsed = parseFocusText(input);
  assert(parsed.workMinutes === minutes, `"${input}" should run ${minutes} minutes, got ${parsed.workMinutes}`);
  assert(parsed.goal === goal, `"${input}" should be titled ${goal}, got ${parsed.goal}`);
}
// An unanchored /for\s+/ used to strip "for" from the middle of a real topic.
assert(parseFocusText("start a 30 minute focus block to study for finals").goal === "Study for finals",
  "a topic containing 'for' must not be mangled");
assert(!/\s{2}/.test(parseFocusText("start a 25 minute focus block for x").goal),
  "a session title must not contain doubled spaces");

console.log("check-in, widget-choice, and weather checks passed");

// ---- Categorical series colours (2026-08-23) -------------------------------------------
// The old GRAPH_COLORS failed a colour-vision audit against the #151815 surface, and the
// grapher allows 12 expressions against 6 slots, so expressions 1 and 7 rendered
// identically. Colour may repeat; identity may not.
{
  const { graphSeriesStyle } = widgets;
  const first = Array.from({ length: 6 }, (_, i) => graphSeriesStyle(i));
  const hexes = first.map(s => s.color.toLowerCase());
  assert(new Set(hexes).size === 6, "the first six series must all get different colours");
  assert(first.every(s => s.dash.length === 0), "the first six series are solid");

  const seventh = graphSeriesStyle(6);
  assert(seventh.color.toLowerCase() === hexes[0],
    "slot 7 reuses slot 1's colour - the ramp is fixed, never generated");
  assert(seventh.dash.length > 0,
    "a repeated colour must carry a second cue, or two curves are indistinguishable");

  const signature = i => `${graphSeriesStyle(i).color}|${graphSeriesStyle(i).dash.join(",")}`;
  const twelve = Array.from({ length: 12 }, (_, i) => signature(i));
  assert(new Set(twelve).size === 12,
    "all 12 graph expressions must be visually distinguishable from each other");

  assert(!hexes.includes("#9e7ab5") && !hexes.includes("#b56e6e"),
    "the audited-out purple/red pair (deltaE 10.6 in normal vision) must not return");
}

// Every registered widget type must declare what it is.
//
// Structure lived in three Sets inside decideWidgetRendering, and a type in none of them
// silently became "prose" and scored -30 - low enough that even an explicit request (+40)
// could not clear the threshold of 50. A supported, renderable widget was therefore
// dropped with no error anywhere: "what is a derivative" routes to a concept_visual
// carrying points and an equation, and it scored 10 and never appeared on screen.
{
  const undeclared = [...widgets.WIDGET_TEMPLATE_REGISTRY].filter(type => !widgets.WIDGET_STRUCTURE[type]);
  assert(undeclared.length === 0,
    `every registered widget type needs a structure, missing: ${undeclared.join(", ")}`);

  const unknown = Object.keys(widgets.WIDGET_STRUCTURE).filter(type => !widgets.WIDGET_TEMPLATE_REGISTRY.has(type));
  assert(unknown.length === 0,
    `structure declared for types that are not registered: ${unknown.join(", ")}`);

  const structures = new Set(Object.values(widgets.WIDGET_STRUCTURE));
  for (const structure of structures) {
    assert(["interactive", "visual", "list", "prose"].includes(structure),
      `unknown widget structure: ${structure}`);
  }

  const derivative = widgets.decideWidgetRendering(
    { type: "concept_visual", content: { concept: "derivative", points: [[0, 0], [1, 1]], equation: "f(x)=x^2" } },
    { originalInput: "what is a derivative", routeTarget: "WIDGET_RENDER" },
    { widgets: [] });
  assert(derivative.action !== "prose",
    "a concept_visual with real content must render - this is what the router asks for");

  // The deliberate fallback stays deliberate.
  assert(widgets.WIDGET_STRUCTURE.text === "prose", "a plain answer is a sentence, not a card");
  const plain = widgets.decideWidgetRendering(
    { type: "text", content: { text: "Four" } },
    { originalInput: "what is 2+2?", routeTarget: "SAGE_RESPONSE" }, { widgets: [] });
  assert(plain.action === "prose", "short answers must stay prose");
}
