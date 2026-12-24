// Calmer screens: the column of cards, Clear chat, saved formulas, the Tools list, notices, Enter in
// Memory, the system check and the numbers. Cards are made for real on a very small stand-in page.
import { readFileSync } from "node:fs";
import { core, widgets } from "./module_specifiers.js";
import * as appModule from "../App/AATA_App.js";
import { ScreenManager, TOOLS, findTools } from "../App/AATA_Screens.js";
const { AATAApp } = appModule;
const { AATA_AI, AATARouter } = core;
const { WidgetManager } = widgets;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const same = (left, right, message) => assert(JSON.stringify(left) === JSON.stringify(right), `${message}: ${JSON.stringify(left)}`);
const later = ms => new Promise(done => setTimeout(done, ms));

// ---- A stand-in page: just enough of a document to make, find and remove cards
const VOID = new Set(["input", "br", "img"]);
const unesc = text => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, "&");
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
class Node {
  constructor(tag = "div") {
    const node = this;
    this.tag = tag; this.attrs = {}; this.kids = []; this.parentElement = null; this.style = {}; this.on = {}; this.value = "";
    this.classList = {
      list:() => (node.attrs.class || "").split(/\s+/).filter(Boolean),
      set(names) { node.attrs.class = [...new Set(names)].join(" "); },
      add(...names) { this.set([...this.list(), ...names]); }, remove(...names) { this.set(this.list().filter(name => !names.includes(name))); },
      contains(name) { return this.list().includes(name); }, toggle(name, force) { const on = force ?? !this.contains(name); on ? this.add(name) : this.remove(name); return on; }
    };
    this.dataset = new Proxy({}, {
      get:(_, key) => node.attrs[`data-${String(key).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`],
      set:(_, key, value) => { node.attrs[`data-${String(key).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`] = String(value); return true; }
    });
  }
  get className() { return this.attrs.class || ""; } set className(value) { this.attrs.class = value; }
  get hidden() { return "hidden" in this.attrs; } set hidden(on) { if (on) this.attrs.hidden = ""; else delete this.attrs.hidden; }
  get disabled() { return "disabled" in this.attrs; } set disabled(on) { if (on) this.attrs.disabled = ""; else delete this.attrs.disabled; }
  get children() { return this.kids.filter(kid => kid instanceof Node); }
  get childElementCount() { return this.children.length; }
  get textContent() { return this.kids.map(kid => kid instanceof Node ? kid.textContent : kid).join(""); }
  set textContent(text) { this.kids = [String(text)]; }
  set innerHTML(html) {
    this.kids = []; let at = this;
    for (const [, close, tag, rest, text] of String(html).matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|[^>"])*)>|([^<]+)/g)) {
      if (text) { at.kids.push(unesc(text)); continue; }
      if (close) { at = at.parentElement || this; continue; }
      const node = new Node(tag.toLowerCase());
      for (const [, name, value] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.attrs[name] = unesc(value || "");
      node.parentElement = at; at.kids.push(node);
      if (!VOID.has(node.tag) && !rest.endsWith("/")) at = node;
    }
    for (const area of this.querySelectorAll("textarea")) area.value = area.textContent;
  }
  fits(simple) {
    const not = [...simple.matchAll(/:not\(([^)]*)\)/g)].map(match => match[1]), plain = simple.replace(/:not\([^)]*\)/g, "");
    return not.every(part => !this.fits(part)) && (plain.match(/[.#]?[\w-]+|\[[^\]]+\]/g) || []).every(part => {
      if (part[0] === ".") return this.classList.contains(part.slice(1));
      if (part[0] === "#") return this.attrs.id === part.slice(1);
      if (part[0] !== "[") return this.tag === part;
      const [, name, value] = part.match(/^\[([\w-]+)(?:=["']?([^"']*)["']?)?\]$/);
      return name in this.attrs && (value === undefined || this.attrs[name] === value);
    });
  }
  matches(selector) {
    return selector.split(",").some(one => {
      const parts = one.trim().split(/\s+/); if (!this.fits(parts.pop())) return false;
      let up = this.parentElement;
      while (parts.length && up) { if (up.fits(parts.at(-1))) parts.pop(); up = up.parentElement; }
      return !parts.length;
    });
  }
  querySelectorAll(selector) { return this.children.flatMap(kid => [...(kid.matches(selector) ? [kid] : []), ...kid.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  contains(node) { return node === this || this.children.some(kid => kid.contains(node)); }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  setAttribute(name, value) { this.attrs[name] = String(value); } getAttribute(name) { return this.attrs[name] ?? null; }
  remove() { if (this.parentElement) this.parentElement.kids = this.parentElement.kids.filter(kid => kid !== this); this.parentElement = null; }
  append(...nodes) { for (const node of nodes) { node.remove?.(); node.parentElement = this; this.kids.push(node); } }
  appendChild(node) { this.append(node); return node; }
  prepend(node) { node.remove(); node.parentElement = this; this.kids.unshift(node); }
  replaceChildren(...nodes) { this.kids = []; this.append(...nodes); }
  addEventListener(type, run) { (this.on[type] ||= []).push(run); }
  fire(type, event = {}) { return Promise.all((this.on[type] || []).map(run => run({ target:this, preventDefault() {}, ...event }))); }
  scrollTo() {} scrollIntoView() {} getBoundingClientRect() { return { top:0, left:0, width:0, height:0 }; } focus() { document.activeElement = this; }
}
const store = new Map(); let full = false, narrow = false;
globalThis.localStorage = { getItem:key => store.get(key) ?? null, setItem(key, value) { if (full) throw new Error("full"); store.set(key, String(value)); }, removeItem:key => store.delete(key) };
globalThis.document = { body:new Node("body"), createElement:tag => new Node(tag), getElementById:() => null, querySelector:() => null, querySelectorAll:() => [] };
globalThis.window = { matchMedia:query => ({ matches:/999px/.test(query) && narrow }), confirm:() => true, addEventListener() {}, dispatchEvent() {} };
globalThis.requestAnimationFrame = () => 0; globalThis.cancelAnimationFrame = () => {};

function newApp(more = {}) {
  const panel = () => new Node(), notices = [];
  const app = Object.assign(Object.create(AATAApp.prototype), {
    el:{ rightPanelBody:panel(), leftPanelBody:panel(), widgetTabs:panel(), cardTools:panel(), chatMessages:panel(), widgetTotal:panel(), statusCenter:panel() },
    settings:{}, chatLog:[], tasks:{ tasks:[] }, sessions:{ focusSessions:[] }, calendar:{ data:{ events:[] } }, memory:{ data:{ nodes:[] } }, memoryCandidates:[], contextJournal:[], routeAuditLog:[],
    sci:{ state:{ activeFiles:[], weakTopics:[] }, snapshot:() => ({}), decide:() => ({}) }, storage:{ getWidgets:() => JSON.parse(localStorage.getItem("AATA_Widgets_v2") || "null"), setWidgets:value => core.safeStorageSet("AATA_Widgets_v2", JSON.stringify(value)) },
    backendStatus:{ status:"online" }, agentStatusCache:{ agents:{ sage:{ status:"ready", model:"small" }, vera:{ status:"ready", model:"big" } } }, notices,
    localExecutionLedger:{ run:(key, run) => run() }, standby:null, persistTimerState() {}, removeTimerState() {}, renderActiveContextStrip() {}, scrollChat() {}, async refreshAgentStatus() {}, async saveStudyState() {}, async saveSettings() {},
    toast(text, type, undo) { notices.push({ text, type, undo }); }, ...more
  });
  app.widgets = new WidgetManager(app);
  return app;
}
const open = app => [...app.widgets.widgets.values()].map(record => record.type);
const titleOf = record => record.element.querySelector(".widget-title").textContent;
const card = (app, type) => [...app.widgets.widgets.values()].find(record => record.type === type);
const timer = { type:"timer", title:"5 minute timer", content:{ duration_seconds:300, remaining_seconds:300, running:true } };
const stopTimers = app => app.widgets.clear("all");

// ---- One card of each kind, and old reports close by themselves
let app = newApp();
for (let round = 0; round < 3; round += 1) { app.renderStrictDayPlan(); app.renderPriorityFocus(); app.renderInputHistory(); app.renderLockInPlan(); }
for (const type of ["strict_plan", "priority_focus", "input_history", "study_route"]) assert(open(app).filter(item => item === type).length <= 1, `pressing a tool again must not add another ${type} card: ${open(app)}`);
app = newApp();
app.openTemplateGraphs(); app.openTemplateGraphs();
same([...app.widgets.widgets.values()].map(titleOf).sort(), ["Open cards", "Tasks"], "each chart is there once");
app = newApp();
app.widgets.create({ type:"study_route", title:"Study plan", content:{ fileId:"a", current:"x" } });
app.widgets.create({ type:"study_route", title:"Study plan", content:{ fileId:"b", current:"x" } });
assert(open(app).length === 2, "plans for two files are two cards");

app = newApp();
app.widgets.create(timer);
app.widgets.create({ type:"graph_widget", title:"Graph", content:{ expressions:[{ text:"x" }] } });
app.widgets.create({ type:"formula_scratchpad", title:"Formula", content:{ latex:"x" } });
app.widgets.create({ type:"file_quiz", title:"Quiz", content:{ fileId:"f", questions:[{ id:"1", question:"?", answer:"!" }] } });
app.widgets.create({ type:"file_workspace", title:"a.pdf", content:{ fileId:"f", fileName:"a.pdf" } });
app.renderInputHistory(); app.widgets.togglePin(card(app, "input_history").id, true);
const reports = [() => app.renderStrictDayPlan(), () => app.renderLockInPlan(), () => app.renderPriorityFocus(), () => app.renderRouteAudit(), () => app.renderSCIDashboard(), () => app.renderStartupDiagnostics([], {})];
for (const report of reports) { report(); await later(2); }
for (const kept of ["timer", "graph_widget", "formula_scratchpad", "file_quiz", "file_workspace", "input_history"]) assert(open(app).includes(kept), `a ${kept} card must never close by itself`);
same(open(app).slice(6), ["diagnostics", "sci_dashboard", "startup_diagnostics"], "only the three newest reports stay");
narrow = true; app.renderStrictDayPlan(); narrow = false;
same(open(app).slice(6), ["sci_dashboard", "startup_diagnostics", "strict_plan"], "on a small screen old reports close too");
app.widgets.create({ type:"input_history", title:"Past inputs", pinned:false, content:{ inputs:["a"] } });
assert(card(app, "input_history").data.pinned, "giving a pinned card new content must not unpin it");

// ---- Close all keeps timers that are going and pinned cards, and can be undone
assert(!app.el.cardTools.classList.contains("hidden") && app.el.widgetTabs.querySelector("[data-close-cards]"), "Close all shows when there are cards to close, wide and narrow");
card(app, "file_quiz").element.querySelector("[data-quiz-answer]").value = "my half answer";
const before = open(app).length;
app.closeCards();
same(open(app), ["timer", "input_history"], "Close all leaves the timer and the pinned card");
assert(app.el.cardTools.classList.contains("hidden"), "with nothing left to close the button goes away");
assert(app.notices.at(-1).text === `${before - 2} cards closed.`, "it says how many closed");
app.notices.at(-1).undo();
assert(open(app).length === before && card(app, "graph_widget").data.content.expressions.length === 1, "Undo brings every card back with what was in it");
assert(card(app, "file_quiz").element.querySelector("[data-quiz-answer]").value === "my half answer", "an answer typed but not checked comes back too");
app.widgets.timers.get(card(app, "timer").id).status = "completed";
app.closeCards();
same(open(app), ["input_history"], "a finished timer closes like any other card");
stopTimers(app);

// ---- Clear chat closes the cards too, and says so
app = newApp(); let asked = ""; window.confirm = text => { asked = text; return true; };
app.askClearChat();
assert(!asked && /already empty/.test(app.notices.at(-1).text), "with nothing to clear, nothing is asked");
app.widgets.create(timer); app.renderInputHistory(); app.renderSCIDashboard(); app.widgets.togglePin(card(app, "sci_dashboard").id, true);
app.renderPriorityFocus();
app.askClearChat();
assert(/its cards/.test(asked) && /running timers and pinned cards stay/.test(asked), `the question says what closes and what stays: ${asked}`);
same(open(app), ["timer", "sci_dashboard"], "Clear chat closes the cards but not a running timer or a pinned card");
assert(/^Chat cleared\. 2 cards closed\.$/.test(app.notices.at(-1).text) && app.notices.at(-1).undo, "the notice says how many cards closed and can bring them back");
app.renderInputHistory(); app.clearChat(true);
same(open(app), [], "'clear everything' still closes everything");
assert(app.notices.at(-1).text === "Chat cleared. 3 cards closed.", "and says so");

// ---- Formula: nothing pins itself, and no saved formula is ever lost
store.clear(); app = newApp();
app.openFormulaScratchpad();
let formula = card(app, "formula_scratchpad");
assert(!formula.data.pinned && !formula.element.classList.contains("pinned"), "Formula must not pin itself");
const write = async text => { const input = formula.element.querySelector("[data-formula-input]"); input.value = text; await input.fire("input"); };
for (let n = 1; n <= 20; n += 1) { await write(`x^${n}`); await app.widgets.formulaAction(formula.id, "save"); }
await write("half finished");
app.widgets.close(formula.id);
app = newApp(); app.widgets.restorePinned();
same(open(app), [], "after a reload the card does not come back by itself");
app.openFormulaScratchpad(); formula = card(app, "formula_scratchpad");
const shownFormulas = () => formula.element.querySelectorAll("[data-formula-history]").map(button => button.dataset.formulaHistory);
assert(shownFormulas().length === 20 && shownFormulas()[0] === "x^20" && shownFormulas().includes("x^1"), `every saved formula is still there, newest first: ${shownFormulas()}`);
assert(formula.element.querySelector("[data-formula-input]").value === "half finished", "what was typed is still there too");
full = true; await write("z"); await app.widgets.formulaAction(formula.id, "save"); full = false;
assert(app.notices.at(-1).type === "error" && !shownFormulas().includes("z"), "if the browser cannot save, AATA says so");

// Formulas saved by the version before this one, in the card that pinned itself, and by the one before that.
const old = { id:"f1", type:"formula_scratchpad", title:"Formula", pinned:true, order:0, content:{ latex:"E=mc^2", history:["a", "b", "\\frac{1}{2}"] } };
const oldStore = () => { store.clear(); store.set("AATA_Widgets_v2", JSON.stringify({ version:1, widgets:[old, { id:"s1", type:"sci_dashboard", title:"Study overview", pinned:true, order:1, content:{} }] })); store.set("AATA_PinnedWidgets_v2", JSON.stringify([{ id:"f0", type:"formula_scratchpad", pinned:true, content:{ latex:"", history:["first", "a"] } }])); };
oldStore(); app = newApp(); app.widgets.restorePinned();
same(app.widgets.savedFormulas(), ["first", "a", "b", "\\frac{1}{2}"], "formulas from older versions are moved to their own place");
assert(!card(app, "formula_scratchpad").data.pinned && card(app, "sci_dashboard").data.pinned, "the card that pinned itself is not pinned any more, and a card the student pinned is");
app = newApp(); app.widgets.restorePinned();
same(open(app), ["sci_dashboard"], "the next time only the student's pinned card opens");
app.openFormulaScratchpad(); formula = card(app, "formula_scratchpad");
assert(shownFormulas().length === 4 && formula.data.content.latex === "E=mc^2", "saved formulas and the unfinished one are still in Formula");
app.widgets.togglePin(formula.id, true); app = newApp(); app.widgets.restorePinned();
assert(card(app, "formula_scratchpad")?.data.pinned, "Formula stays when the student pins it");
oldStore(); full = true; app = newApp(); app.widgets.restorePinned(); full = false;
formula = card(app, "formula_scratchpad");
assert(formula.data.pinned && shownFormulas().length === 3 && JSON.parse(store.get("AATA_Widgets_v2")).widgets[0].content.history.length === 3, "if they cannot be moved, the old card stays as it was");

// ---- App numbers and the Command log show the present, under their own names
store.clear(); app = newApp();
AATA_AI.setAgentMode("automatic");
await app.openStats();
const facts = () => card(app, "diagnostics").element.querySelector(".widget-content").textContent;
assert(/AI modeAuto/.test(facts()) && /small/.test(facts()), `App numbers shows the mode and the models: ${facts()}`);
AATA_AI.setAgentMode("peer_review"); app.webMode = true; app.updateStatusBar();
assert(/AI modeBoth/.test(facts()) && /WebOn/.test(facts()), "an open App numbers card follows the AI and Web buttons");
AATA_AI.setAgentMode("automatic");
app.routeAuditLog = [{ id:"1", type:"action_evidence", actionKind:"graph_open", createdAt:1 }, { id:"2", input:"past inputs", confidence:0.95, category:"local", createdAt:1 }];
app.renderRouteAudit();
const log = card(app, "diagnostics");
assert(open(app).length === 1 && titleOf(log) === "Command log" && log.element.getAttribute("aria-label") === "Command log" && log.element.querySelector('[data-action="close"]').getAttribute("aria-label") === "Close Command log", "the Command log takes the card over, heading and all");
same([log.data.content.total_routes, log.data.content.confidence.high, log.data.content.confidence.low, log.data.content.recent.length], [1, 1, 0, 1], "a pressed button is not logged as a message that was hard to understand");

// ---- A typed command that updates an open card worked, so it is not logged as a failure
app = newApp();
for (const kind of ["input_history_open", "priority_focus", "strict_day_plan", "template_graphs_open"]) for (const round of ["first", "second"]) {
  const evidence = await app.executeLocal({ kind }, kind);
  assert(evidence.success && evidence.widgetId, `the ${round} ${kind} should count as opening its card`);
  await later(12);
}

// ---- Every card has a small mark before its title, and the mark is on the page
const html = readFileSync(new URL("../App/AATA.html", import.meta.url), "utf8"), css = readFileSync(new URL("../App/AATA.css", import.meta.url), "utf8");
for (const type of ["timer", "focus", "graph_widget", "formula_scratchpad", "location_globe", "file_quiz", "file_workspace", "study_route", "strict_plan", "sci_dashboard", "startup_diagnostics", "diagnostics", "input_history", "weather", "deep_research", "code_review", "memory_inbox", "priority_focus", "schedule_review", "no_such_type"])
  assert(html.includes(`id="icon-${widgets.cardIcon(type)}"`), `the ${type} card's icon is missing`);
assert(log.element.querySelector(".widget-header .card-icon") && !log.element.querySelector(".widget-title .icon"), "the icon is beside the title, not in it");

// ---- Tools: a short list, two items for the curious, and typed commands for the rest
same(TOOLS.filter(tool => !tool.main && tool.group !== "Advanced").length, 11, "More tools has 11 items");
same(TOOLS.filter(tool => tool.group === "Advanced").map(tool => tool.id), ["stats_open", "route_audit_open"], "App numbers and the Command log are under Advanced");
same(findTools("command log").map(tool => tool.id), ["route_audit_open"], "search still finds them");
const router = new AATARouter(() => ({ tasks:[], recentMessages:[], widgetContext:{ widgets:[] } }));
for (const [typed, kind] of [["/graphs", "template_graphs_open"], ["past inputs", "input_history_open"], ["memory inbox", "memory_inbox"], ["what matters right now", "priority_focus"], ["start a 25 minute focus block", "focus_start"], ["lock in", "lockin_plan"], ["/checkin", "checkin_open"], ["collapse widgets", "widgets_minimize"], ["restore widgets", "widgets_restore"], ["close all widgets", "widgets_clear"]]) {
  assert(!TOOLS.some(tool => tool.id === kind), `${kind} is not in the list any more`);
  assert(router.route(typed).action?.kind === kind, `typing "${typed}" must still work, got ${router.route(typed).action?.kind}`);
}
const toolsBody = new Node(); toolsBody.isConnected = true;
const toolsScreen = new ScreenManager(app).tools;
toolsScreen.body = toolsBody; toolsScreen.render();
const fold = toolsBody.querySelector("[data-advanced]");
assert(fold && !("open" in fold.attrs) && fold.querySelector('[data-tool="stats_open"]'), "Advanced starts closed");

// ---- Notices: one at a time, and the important ones are not lost
const box = new Node(), notes = Object.assign(Object.create(AATAApp.prototype), { el:{ toastContainer:box } }), shown = () => box.children.map(item => item.kids[0]);
notes.toast("one"); notes.toast("two");
same(shown(), ["two"], "a new plain notice takes the place of the last one");
let undone = 0;
notes.toastUndo("Deleted essay", () => { undone += 1; }); notes.toast("Web is off.");
same(shown(), ["Deleted essay"], "a plain notice waits for one with Undo");
notes.toast("Could not save.", "error");
same(shown(), ["Could not save."], "an error shows at once");
notes.showNotice(notes.waitingNotices.shift());
await box.querySelector("button").fire("click"); await later(1);
assert(undone === 1 && shown().length === 1, "Undo still works after it had to wait");
clearTimeout(notes.noticeTimer);
assert(/<header class="aata-topbar">[\s\S]*id="toast-container"[\s\S]*<\/header>/.test(html), "notices sit in the top bar, not over the chat");

// ---- Memory: Enter saves, Shift+Enter makes a new line
const memory = new ScreenManager(app).memory;
const body = new Node(), form = new Node("form"), area = new Node("textarea"); let sent = 0, stopped = 0;
form.className = "mem-form"; form.requestSubmit = () => { sent += 1; }; form.append(area); body.append(form);
memory.render = () => {}; memory.check = async () => {};
memory.mount(body, new Node()); clearInterval(memory.watch);
const press = more => body.fire("keydown", { key:"Enter", target:area, preventDefault() { stopped += 1; }, ...more });
await press({ shiftKey:true }); await press({ isComposing:true }); await press({ keyCode:229 }); await press({ key:"a" });
assert(!sent && !stopped, "Shift+Enter, other keys and a language keyboard are left alone");
await press({});
assert(sent === 1 && stopped === 1, "Enter saves the memory");
memory.saving = true; await press({}); assert(sent === 1, "a second Enter while it is saving does not save twice");

// ---- The system check speaks plainly
const check = Object.assign(newApp(), { getFrontendServerStatus:() => ({ status:"file" }), getStorageStatus:() => ({ status:"ready" }), getRuntimeIntegrityStatus:() => ({ widgets:"ready", sci:"ready", issues:[] }), applyAgentStatus() {}, updateProblemButton() {} });
const real = [AATA_AI.getHealth, AATA_AI.getAgentStatus];
const broken = { storage:{ status:"blocked" }, data_integrity:{ status:"degraded", issues:[{ file:"AATA_State.json", code:"invalid_json" }] }, ollama:{ status:"online" } };
for (const [health, status] of [
  [async () => broken, async () => { throw new Error("no answer"); }], [async () => { throw new Error("stopped"); }, null],
  [async () => ({ ...broken, ollama:{ status:"offline" } }), async () => ({ agents:{} })], [async () => broken, async () => ({ agents:{ sage:{ status:"missing", model:"small", install_command:"ollama pull small" }, vera:{ status:"ready" } } })]
]) {
  AATA_AI.getHealth = health; AATA_AI.getAgentStatus = status;
  await check.runStartupDiagnostics();
  const text = card(check, "startup_diagnostics").element.querySelector(".widget-content").textContent;
  assert(!/python|uvicorn|cd AATA|https?:|invalid_json|run this command/i.test(text), `the system check must not show developer commands: ${text}`);
}
const lastCheck = card(check, "startup_diagnostics").element;
assert(/ollama pull small/.test(lastCheck.querySelector("details .terminal-row")?.textContent || ""), "a missing model still has its exact command, folded away");
[AATA_AI.getHealth, AATA_AI.getAgentStatus] = real;

// ---- The first look
const page = new Node(); page.innerHTML = html.match(/<button id="agents-button"[\s\S]*?<\/button>/)[0];
assert(page.querySelector(".agent-label").textContent === "AI: Auto", "the button at the top says it is the AI");
const ai = page.querySelector("button");
Object.assign(Object.create(AATAApp.prototype), { el:{ agentsButton:ai } }).renderAIControl();
assert(ai.querySelector(".agent-label").textContent === "AI: Auto", "also after the AI was checked");
const source = readFileSync(new URL("../App/AATA_App.js", import.meta.url), "utf8");
const loaded = async data => { const fresh = Object.assign(newApp(), { storage:{ loadMemory:async () => ({ nodes:[] }), load:async (kind, fallback) => data[kind] || fallback }, memory:{ data:{ nodes:[] }, setData() {} }, calendar:{ data:{ events:[] }, setData() {} }, sci:{ state:{}, hydrateDurable() {} }, focus:{ syncMode() {} } }); await fresh.loadAllData(); return fresh.settings.introDone; };
assert(await loaded({}) === false, "someone new gets the line that says what AATA, SAGE and VERA are");
assert(await loaded({ tasks:{ tasks:[{ id:"t", title:"Essay", status:"active" }] } }) === true, "someone who already uses AATA does not");
assert(await loaded({ settings:{ introDone:true } }) === true, "and once a message was sent it stays away");
assert(/introDone === false[^\n]*introDone = true/.test(source), "the first message turns it off");

// ---- Small text can be read easily, not just barely
const colour = name => css.match(new RegExp(`--${name}: (#[0-9a-f]{6})`))[1];
const light = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(part => part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4).reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0);
const contrast = (a, b) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high + 0.05) / (low + 0.05); };
for (const back of ["bg", "surface"]) assert(contrast(colour("text-3"), colour(back)) >= 6.5, `secondary text is too dim on ${back}: ${contrast(colour("text-3"), colour(back))}`);
assert(contrast(colour("text-4"), colour("surface-3")) >= 4.5, "the dimmest text passes on the lightest card too");
assert(/\.composer-meta \{[^}]*--fs-small/.test(css) && /\.widget-content small \{[^}]*--fs-small/.test(css), "the file line and card notes are not the smallest size");

// ---- The last chat is kept in this browser: words only, small, and never trusted
const LAST = "AATA_LastChat_v1", session = new Map();
globalThis.sessionStorage = { getItem:key => session.get(key) ?? null, setItem(key, value) { if (full) throw new Error("full"); session.set(key, String(value)); }, removeItem:key => session.delete(key) };
const { loadChat, storeChat, forgetChat } = core;
const chatOf = (log, more = {}) => ({ id:"c1", turn:4, log, history:[], route:null, ...more });
const said = (role, text, look) => ({ role, text, ts:1, ...(look ? { look } : {}) });
const linesOf = app => app.el.chatMessages.children.map(node => node.textContent);
const fresh = (more = {}) => { const made = newApp(more); made.el.chatMessages.scrollTop = 0; made.busy = false; return made; };
store.delete(LAST);
app = fresh({ conversationId:"c1", interactionSequence:3 });
AATA_AI.history = [{ role:"user", content:"why is the sky blue", ts:1 }, { role:"assistant", content:"Air scatters blue light.", ts:2 }];
app.renderMessage("user", "why is the sky blue");
app.renderMessage("assistant", "Air scatters **blue** light. <img src=x onerror=alert(1)>", "peer_review", null, { label:"VERA", model:"big" });
app.el.chatMessages.scrollTop = 120; app.keepChat(true);
let kept = loadChat(true);
same([kept.log.length, kept.history.length, kept.id, kept.turn, kept.top, kept.waiting], [2, 2, "c1", 3, 120, false], "a reload finds the messages, what the AI knew, and the place");
AATA_AI.history = [];
app = fresh(); app.restoreChat(kept);
same(AATA_AI.history.map(item => item.content), ["why is the sky blue", "Air scatters blue light."], "the AI can use the earlier messages again");
assert(app.el.chatMessages.querySelectorAll("img").length === 0 && linesOf(app)[1].includes("<img src=x"), "a kept message is shown as text, never as page code");
assert(app.el.chatMessages.scrollTop === 120 && app.conversationId === "c1", "the chat is back where it was");
for (const nasty of ["<script>x</script>", "<b onclick=x>hi</b>", "\"><img src=x onerror=y>", "[a](javascript:alert(1))", "```\n<svg onload=x>\n```", "| <i>a</i> | b |\n|---|---|\n| <img src=x> | c |"]) {
  app = fresh();
  store.set(LAST, JSON.stringify({ version:1, log:[said("user", nasty), said("assistant", nasty, { agent:nasty, who:nasty, from:nasty, title:nasty }), said("assistant", nasty, { agent:"SAGE", who:nasty, from:nasty, second:true }), said("system", nasty)] }));
  app.restoreChat(loadChat());
  same(app.el.chatMessages.querySelectorAll("script,img,svg,b,i").filter(node => node.textContent !== "second look at SAGE's answer").map(node => node.tag), [], `nothing in a kept message becomes page code: ${nasty}`);
}
// Old questions, confirm cards and buttons do not come back, and nothing is "thinking".
for (const [log, more, end] of [
  [[said("user", "delete my tasks"), said("system", "AATA asked you to confirm.")], {}, "That question is closed now. Nothing was changed."],
  [[said("user", "what is a cell wall?")], { waiting:true }, "AATA was stopped before it answered this. Send it again if you still need it."],
  [[said("user", "how long is left on my timer"), said("system", "AATA said: No timer is running. Start one?")], {}, "That question is closed now. Nothing was changed."],
  [[said("user", "whats the wether in chicago")], {}, "AATA showed a card here."],
  [[said("user", "start a timer")], {}, "AATA showed a card here."],
  [[said("user", "quiz me"), said("assistant", "Writing questions from notes.txt.", { title:"Quiz", writing:true })], {}, "The quiz questions were not finished when AATA closed. Ask for the quiz again."]
]) {
  app = fresh(); app.restoreChat((storeChat(chatOf(log, more)), loadChat()));
  assert(linesOf(app).at(-1).endsWith(end), `an old question or half answer says what became of it: ${linesOf(app).at(-1)}`);
  assert(!app.el.chatMessages.querySelector("button") && !app.widgets.widgets.size && !app.busy && !app.pendingRoute, "no old button, card or waiting answer comes back");
  assert(!linesOf(app).some(text => /Writing questions|thinking/i.test(text)), "nothing says it is still being written");
}
// Damaged, blocked and full storage never stop the page.
for (const bad of ["", "{", "null", "7", "\"x\"", "[]", "{}", '{"version":2,"log":[]}', '{"version":1}', '{"version":1,"log":{}}', '{"version":1,"log":[null,3,{"role":"admin","text":"x"},{"role":"user","text":{}}]}']) {
  store.set(LAST, bad); same(loadChat(), null, `damaged data counts as no chat: ${bad}`);
}
store.set(LAST, JSON.stringify({ version:1, log:[null, said("user", "hello"), { role:"assistant", text:4 }], history:"x", route:[], turn:"many", top:"low", id:9 }));
kept = loadChat(); same([kept.log.length, kept.history, kept.turn, kept.top], [1, [], 0, 0], "the good part of damaged data is still used");
const [okLocal, okSession] = [globalThis.localStorage, globalThis.sessionStorage];
for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(globalThis, name, { configurable:true, get() { throw new Error("blocked"); } });
same([loadChat(), loadChat(true)], [null, null], "blocked storage counts as no chat"); storeChat(chatOf([said("user", "x")])); forgetChat();
same(new core.AATAStorage().getLocal("tasks", { tasks:[] }), { tasks:[] }, "blocked storage does not stop the start");
for (const [name, value] of [["localStorage", okLocal], ["sessionStorage", okSession]]) Object.defineProperty(globalThis, name, { configurable:true, writable:true, value });
full = true; assert(storeChat(chatOf([said("user", "x")])) === false, "a full browser says so instead of failing"); full = false;
storeChat(chatOf(Array.from({ length:90 }, (_, index) => said("user", `${index} ${"w".repeat(9000)}`))));
assert(store.get(LAST).length < 230000 && loadChat().cut && loadChat().log.at(-1).text.startsWith("89 "), "the size is limited and the newest messages stay");
app = fresh(); app.restoreChat(loadChat()); assert(linesOf(app)[0] === "Older messages of this chat were not kept.", "a shortened chat says so");
storeChat(chatOf([said("user", "z".repeat(90000))])); assert(loadChat().log[0].text.length < 21000 && /too long to keep/.test(loadChat().log[0].text), "one huge message is shortened");
// Two tabs, and Clear chat.
storeChat(chatOf([said("user", "tab one")])); session.set("mine", session.get(LAST));
storeChat(chatOf([said("user", "tab two")], { id:"c2" })); session.set(LAST, session.get("mine"));
assert(loadChat(true).log[0].text === "tab one" && loadChat().log[0].text === "tab two", "each tab reloads its own chat; a new tab goes on with the newest");
forgetChat(); assert(!loadChat(true) && !store.has(LAST), "one Clear chat removes the kept chat, also when another tab wrote it");
assert(/last chat is kept in this browser until you press Clear chat/.test(readFileSync(new URL("../App/AATA.html", import.meta.url), "utf8")), "the settings menu says that the last chat is kept");
// Lines that point to a card or an undo from before the reload lose that part.
app = fresh(); app.restoreChat({ log:[said("assistant", 'Timer stopped. Say "undo" to go on with it.', { title:"Timer" }), said("assistant", "Opened notes.txt. Ask about it here, or use the buttons on its card.", { title:"File" }), said("user", 'Say "undo" to go on with it.')], history:[], route:null });
assert(linesOf(app)[0].endsWith("Timer stopped.") && linesOf(app)[1].endsWith("Opened notes.txt. Ask about it here.") && linesOf(app)[2].includes("undo"), JSON.stringify(linesOf(app)));
app = fresh(); app.continueChat(); same(app.notices.at(-1).text, "That chat was cleared.", "Continue last chat after another tab cleared it says so");

// ---- Both mode says what happened, not that the answer is right
app = fresh(); app.renderMessage("assistant", "Yes.", "peer_review", null, { label:"VERA" });
assert(/second look at SAGE's answer/.test(linesOf(app)[0]) && !/can (?:still )?be wrong/.test(linesOf(app)[0]), "the line by the box already says it");

// ---- "AI can be wrong" is said once by the message box, and more clearly only where a mistake costs more
{
  const html = readFileSync(new URL("../App/AATA.html", import.meta.url), "utf8"), form = html.slice(html.indexOf('<form id="command-input-form"'), html.indexOf("</form>"));
  assert(html.split("AI can be wrong. Check facts that matter.").length === 2 && form.includes('class="ai-note">AI can be wrong. Check facts that matter.</span>'), "one line, by the message box");
  assert(!/aria-live|role="status"|aria-hidden="true"><span id="ai-note"/.test(form), "a screen reader can read it, and is not told again with every message");
  app = fresh(); app.renderMessage("assistant", "Chlorophyll absorbs red light.", "sage_only", { originalInput:"explain it", fileUse:{ text:"Chlorophyll absorbs red light.", label:"notes.txt" } }, { label:"SAGE" });
  assert(linesOf(app)[0].endsWith("The AI wrote this from notes.txt. Check it against the file."), linesOf(app)[0]);
  const cut = fresh(); cut.renderMessage("assistant", "The PDF does not mention it.", "vera_only", { originalInput:"what is the secret plant", fileUse:{ text:"Rivers move sand.", label:"book.pdf", notRead:"AATA read the first 80 of 120 pages." } }, { label:"VERA" });
  assert(linesOf(cut)[0].endsWith("AATA read the first 80 of 120 pages. The rest may say more.") && !/The AI wrote/.test(linesOf(cut)[0]), linesOf(cut)[0]);
  const back = fresh(); back.restoreChat({ log:app.chatLog, history:[], route:null }); assert(linesOf(back)[0] === linesOf(app)[0], "the label is there after a reload");
  AATA_AI.history = []; AATA_AI.pushHistory("assistant", { response:"It is red.\n\nFrom Wikipedia (CC BY-SA 4.0): [1] [Mars](https://x.y). The AI wrote this from the article, so open it to check." });
  AATA_AI.pushHistory("assistant", { response:"A page.\n\nThe AI wrote this from the page you linked. Open the page to check it." });
  assert(!/The AI wrote/.test(JSON.stringify(AATA_AI.history)) && /It is red/.test(AATA_AI.history[0].content) && /A page/.test(AATA_AI.history[1].content), "the AI is not given the label to copy"); AATA_AI.history = [];
  const research = WidgetManager.prototype.renderDeepResearch.call({}, { content:{ query:"Mars", synthesis:"It is red. [S1]", sources:[{ sourceId:"S1", title:"Mars <b>", url:"https://en.wikipedia.org/wiki/Mars" }], status:"1 Wikipedia article." } });
  assert(/The AI wrote this from these articles\. Open them to check it\. 1 Wikipedia article\./.test(research) && /data-copy-text="[^"]*Written by AI from:\n\[S1\] Mars &lt;b&gt; https:/.test(research), `research says who wrote it, also when copied: ${research}`);
}

// ---- A question card that goes away leaves its words, so no message stands without a reply
{
  const card = (kind, before, after, words = "AATA asked: No timer is running. Start one?") => {
    const left = [], node = name => name && { classList:{ contains:item => item === name } };
    WidgetManager.prototype.leaveWords.call({ app:{ messageNode:(role, text) => `${role}: ${text}` } }, { inline:kind !== "side", words, element:{ previousElementSibling:node(before), nextElementSibling:node(after), before:item => left.push(item) } }, kind === "closed");
    return left;
  };
  same(card("inline", "user", "user"), ["system: AATA asked: No timer is running. Start one?"], "the student typed something else");
  same(card("closed", "user", ""), ["system: AATA asked: No timer is running. Start one?"], "the student closed the card");
  same(card("closed", "user", "", ""), ["system: AATA showed a card here."], "a card without a question of its own");
  same([card("inline", "user", ""), card("inline", "user", "assistant"), card("inline", "assistant", "user"), card("side", "user", "user")], [[], [], [], []], "nothing is added when there is or will be an answer");
}
app = fresh(); app.renderMessage("assistant", "Yes.", "sage_only", null, { label:"SAGE" }); assert(!/second look/.test(linesOf(app)[0]), "one AI alone gets no such label");
for (const file of ["../App/AATA_App.js", "../App/AATA_Widgets.js", "../App/AATA_Screens.js", "../App/AATA.html", "../../README.md", "../Setup/HELP.md"]) {
  const text = readFileSync(new URL(file, import.meta.url), "utf8"), promise = /checked SAGE's answer|VERA (?:then )?checks|checks (?:SAGE|what SAGE)|double[- ]checks?\b|VERA (?:verifies|confirms|proves)/i.exec(text);
  assert(!promise, `${file} must not promise that an answer was checked: ${promise?.[0]}`);
}

// ---- A finished quiz has a result
const marks = (...list) => list.map((status, index) => ({ id:String(index), question:`Q${index}?`, answer:"a", status }));
for (const [list, text, missed] of [
  [["correct", "correct", "correct", "correct", "weak"], "4 of 5 right", 1], [["correct", "partial", "weak"], "1 of 3 right, 1 partly right", 2],
  [["correct"], "1 of 1 right", 0], [["partial", "partial"], "0 of 2 right, 2 partly right", 2], [["weak"], "0 of 1 right", 1]
]) { const result = widgets.quizResult(marks(...list)); same([result.text, result.missed], [text, missed], "the quiz result is honest"); }
const quizPage = questions => WidgetManager.prototype.renderFileQuiz.call({}, { content:{ fileName:"a.txt", questions } });
assert(/4 of 5 right/.test(quizPage(marks("correct", "correct", "correct", "correct", "weak"))) && /Try the missed 1 again|Try the missed one again/.test(quizPage(marks("correct", "correct", "correct", "correct", "weak"))), "the card shows the result and a way to retry");
assert(!/data-quiz-retry/.test(quizPage(marks("correct", "correct"))), "nothing to retry when all are right");
assert(!/quiz-result/.test(quizPage(marks("correct", "unanswered"))), "no result before the end");
{
  const q = (type, markedBy, status = "correct") => ({ id:`${type}${markedBy}${status}`, question:"Q?", answer:"a", type, markedBy, status }), ai = q("short_answer", "ai"), sure = q("short_answer", "code"), blank = q("blank", "");
  same([[ai, ai], [ai, sure, blank], [sure, sure], [blank, q("blank", "ai")], [blank, blank]].map(widgets.quizCaution), [
    "The AI wrote the questions and marked the answers. Check against your notes.", "The AI wrote some of the questions and marked 1 of the 3 answers. Check against your notes.",
    "The AI wrote the questions. Check against your notes.", "The AI marked 1 of the 2 answers. Check against your notes.", ""], "the result says what the AI did, and only that");
  assert(quizPage([ai, sure]).split("The AI marked this.").length === 2 && !/The AI/.test(quizPage([blank, blank])), "no such line on what fixed code marked");
  const open = quizPage([ai, q("short_answer", "", "unanswered")]);
  assert(/The AI marked this\. Check it against your notes\./.test(open) && /The AI wrote these questions from a\.txt\.</.test(open), open);
  same(widgets.validateWidgetContent("file_quiz", { fileId:"f", fileName:"a", questions:[ai] }).content.questions[0].markedBy, "ai", "who marked it is kept over a reload");
}
app = newApp(); app.widgets.create({ type:"file_quiz", title:"Quiz", content:{ fileId:"f", fileName:"a.txt", questions:marks("correct", "weak", "partial") } });
await app.widgets.retryMissed(card(app, "file_quiz").id);
same(card(app, "file_quiz").data.content.questions.map(item => item.status), ["correct", "unanswered", "unanswered"], "only the missed ones open again");
const secondTry = card(app, "file_quiz").data.content.questions; for (const item of secondTry) item.status = "correct";
assert(/counts the ones you tried again/.test(quizPage(secondTry)), "a result after a second try says so");

// By keyboard, the next stop after a checked answer is Next, or the retry button at the end.
for (const [list, wanted] of [[["unanswered", "unanswered"], '[data-quiz-step="1"]'], [["unanswered"], "[data-quiz-retry]"]]) {
  app = newApp(); app.gradeQuizAnswer = async () => ({ ok:true, verdict:"weak" }); app.recordQuizScore = async () => {};
  app.widgets.create({ type:"file_quiz", title:"Quiz", content:{ fileId:"f", fileName:"a.txt", questions:marks(...list) } });
  const quiz = card(app, "file_quiz"), box = quiz.element.querySelector('[data-quiz-answer="0"]'); box.value = "no idea"; document.activeElement = box;
  const draw = app.widgets.refresh.bind(app.widgets); app.widgets.refresh = (...args) => { draw(...args); document.activeElement = document.body; };
  await app.widgets.verifyQuizAnswer(quiz.id, "0");
  assert(document.activeElement === quiz.element.querySelector(wanted), `the cursor goes on at ${wanted}`);
}
document.activeElement = null;

// ---- Two tabs: a tab takes over what the other one saved before it saves its own list
{
  const reply = data => ({ ok:true, status:200, json:async () => structuredClone(data) }), okFetch = globalThis.fetch;
  const saved = { "/tasks":{ version:2, tasks:[{ id:"a", title:"Alpha", status:"active" }] }, "/calendar":{ version:3, events:[{ id:"e", title:"Dentist", date:"2030-01-02", time:"", status:"active", type:"event" }], recurrenceRules:[] } };
  let down = false, during = null;
  globalThis.fetch = async url => { if (down) throw new Error("off"); during?.(); return reply(saved[new URL(url).pathname]); };
  const tab = fresh({ calendar:new core.AATACalendar({ events:[] }), storage:new core.AATAStorage("http://backend.test") }); let drawn = 0;
  tab.tasks = { version:2, tasks:[] }; tab.planChanged = () => { drawn += 1; }; tab.calendar.data.view = "month";
  await tab.checkPlan();
  same([tab.tasks.tasks.map(item => item.title), tab.calendar.data.events.map(item => item.title), tab.calendar.data.view, drawn], [["Alpha"], ["Dentist"], "month", 1], "both lists are taken over, the view stays");
  await tab.checkPlan(); same(drawn, 1, "nothing new, nothing drawn again");
  down = true; await tab.checkPlan(); same(tab.tasks.tasks.length, 1, "with AATA off the list stays"); down = false;
  // This tab saves while it reads: what it read is old and is not used.
  tab.tasks = { version:2, tasks:[{ id:"b", title:"Beta", status:"active" }] };
  during = () => { during = null; tab.storage.planSaves += 1; saved["/tasks"] = structuredClone(tab.tasks); };
  await tab.checkPlan(); await later(5); same(tab.tasks.tasks.map(item => item.title), ["Beta"], "an old answer never replaces a newer list");
  // Something that could not be saved yet is not thrown away.
  tab.storage.markPendingWrite("tasks", tab.tasks); saved["/tasks"].tasks = []; await tab.checkPlan(); same(tab.tasks.tasks.length, 1, "an unsaved change stays");
  tab.storage.clearPendingWrite("tasks"); globalThis.fetch = okFetch;
  assert(core.isPlanKey("AATA_PlanSaved_v1") && !core.isPlanKey(LAST), "only a saved plan calls for a new look");
}

// ---- The thing to do now is the headline
for (const [topic, file, words] of [["Light", "photosynthesis-notes.txt", "Review: Light, from your photosynthesis quiz"], ["Osmosis", "bio.pdf", "Review: Osmosis, from your bio quiz"]]) same(appModule.reviewWords({ topic, fileName:file }), words, "a review topic says what it is");
const nextFor = state => { const made = fresh(state); made.renderSCINextAction("what should i do next"); const box = card(made, "study_route").element; return { head:box.querySelector(".card-title")?.textContent, all:box.textContent, chat:linesOf(made).at(-1) || "" }; };
const essay = { id:"t1", title:"Bio essay", status:"active", dueDate:"2030-01-02" };
let next = nextFor({ tasks:{ tasks:[essay] } });
assert(next.head.startsWith("Bio essay") && next.chat.includes("Bio essay") && !/Now/.test(next.all), `one thing to do now, and it is the headline: ${JSON.stringify(next)}`);

const weak = { topic:"Light", fileName:"photosynthesis-notes.txt", status:"weak", nextReviewAt:1 };
next = nextFor({ sci:{ state:{ activeFiles:[], weakTopics:[weak] }, snapshot:() => ({ weakTopic:weak }), decide:() => ({}) } });
assert(next.head === "Review: Light, from your photosynthesis quiz" && /review Light, from your photosynthesis quiz/.test(next.chat), `a review that is due says what it is: ${JSON.stringify(next)}`);

// ---- A question that is answered by typing puts the cursor in the message box
app = fresh(); app.el.chatInput = new Node("textarea"); document.activeElement = null;
app.renderClarification({ question:"Which two things? Type them below.", original:"compare", options:[] });
assert(document.activeElement === app.el.chatInput, "\"type below\" puts the cursor in the message box");

// ---- Change on "Add these 2?" opens fields, and nothing is saved before Add
const twoPlans = { kind:"plans_add", parts:["math <b>test</b> on jan 2 2030 at 9am", "lab report by jan 7 2030"] };
app = fresh({ settings:{}, calendar:new core.AATACalendar({ events:[] }) });
const planCard = app.widgets.create({ type:"sci_confirmation", title:"Add these 2?", content:{ question:"Add these 2?", original:"two things", route:{ action:twoPlans } } });
app.modifySCIAction(planCard.id);
const fields = planCard.element, at = (index, name) => fields.querySelector(`[data-plan-item="${index}"]`).querySelector(`[name="${name}"]`);
same([fields.querySelectorAll("[data-plan-item]").length, fields.querySelectorAll("b").length, at(0, "date").attrs.value, at(0, "time").attrs.value, at(1, "date").attrs.value], [2, 0, "2030-01-02", "09:00", "2030-01-07"], "every item has its fields filled in, and a name is only text");
for (const [index, name, value] of [[0, "title", "Math <b>test</b>"], [0, "date", "2030-01-02"], [0, "time", "09:00"], [1, "title", "Lab report"], [1, "date", "2030-01-07"], [1, "time", ""]]) at(index, name).value = value;
for (const [name, value, words] of [["title", "  ", "Give it a name."], ["date", "", "Pick a day for Math <b>test</b>."]]) {
  const was = at(0, name).value; at(0, name).value = value;
  assert(app.widgets.readPlanForm(planCard.id) === null && fields.querySelector("[data-plan-problem]").textContent === words, `a missing ${name} is asked for: ${fields.querySelector("[data-plan-problem]").textContent}`);
  at(0, name).value = was;
}
at(0, "title").value = "Algebra at 5"; at(1, "time").value = "15:30";
const changed = app.widgets.readPlanForm(planCard.id);
same(changed, [{ event:true, title:"Algebra at 5", date:"2030-01-02", time:"09:00" }, { event:false, title:"Lab report", date:"2030-01-07", time:"15:30" }], "what is typed in the fields is what gets added");
same(app.tasks.tasks.length + app.calendar.data.events.length, 0, "nothing is saved while the fields are open");
{
  const line = fresh(), task = { id:"t9", title:"Lab", status:"active", dueDate:"2030-01-07", estimatedMinutes:20 }; line.tasks.tasks.push(task);
  const words = () => line.widgets.renderTaskAdded({ content:{ task, takes:"20 minutes" } });
  assert(/takes 20 minutes/.test(words()), "the added line says the length"); task.estimatedMinutes = 90; assert(/takes 1 hour 30 minutes/.test(words()), "and follows the task when the length changes");
}
{
  const timed = fresh({ settings:{}, calendar:new core.AATACalendar({ events:[] }) });
  const asked = timed.widgets.create({ type:"sci_confirmation", title:"Add this?", content:{ question:"Add this?", original:"x", route:{ action:{ kind:"plans_add", parts:["lab report by jan 7 2030, takes 1 hour and 15 min"] } } } });
  timed.modifySCIAction(asked.id);
  const box = asked.element.querySelector("[data-plan-item]"), name = box.querySelector("[name=title]"), day = box.querySelector("[name=date]");
  assert(name.attrs.value === "Lab report" && box.textContent.includes("Takes 1 hour 15 minutes"), `the fields show the clean name, and the length beside it: ${box.textContent}`);
  name.value = "Lab report 2"; day.value = "2030-01-08"; box.querySelector("[name=time]").value = "";
  same(timed.widgets.readPlanForm(asked.id), [{ event:false, title:"Lab report 2", date:"2030-01-08", time:"", minutes:75 }], "a changed name keeps the length");
}
same(app.readPlans({ ...twoPlans, items:changed }).map(item => [item.title, item.date, item.time]), changed.map(item => [item.title, item.date, item.time]), "a changed name is not read as a sentence again: \"at 5\" stays in the name");

for (const [parts, titles] of [
  [["essay due friday", "quiz on tuesday"], 2], [["read chapter 4 by monday", "bring gym shoes"], 2], [["dentist tomorrow at 3pm"], 1], [["call grandma", "math hw due wednesday", "band concert on may 3 2030 at 7pm"], 3], [["1984 essay by march 3 2030"], 1]
]) {
  app = fresh({ calendar:new core.AATACalendar({ events:[] }) });
  const asked = app.widgets.create({ type:"sci_confirmation", title:"Add these?", content:{ question:"Add these?", original:parts.join(" and "), route:{ action:{ kind:"plans_add", parts } } } });
  app.modifySCIAction(asked.id);
  assert(asked.element.querySelectorAll("[data-plan-item]").length === titles && asked.element.querySelectorAll("[type=submit]").length === 1, `each thing gets fields: ${parts}`);
  app.keepSCIAction(asked.id);
  assert(!asked.element.querySelector("[data-plan-item]") && asked.element.querySelector("[data-sci-confirm=accept]") && !app.tasks.tasks.length, `Cancel goes back to the question and saves nothing: ${parts}`);
}

// ---- A timer paused in the seconds before it starts is a paused timer, on the card and in the answer
app = newApp({ report(_name, text) { this.said = text; }, renderClarification() {} }); app.widgets.create({ ...timer, content:{ ...timer.content, running:false, prep_remaining:3 } });
let going = app.widgets.timers.get(card(app, "timer").id); going.status = "preparing"; going.prepRemaining = 2;
app.sayTimers(); assert(/starts in 2 seconds/.test(app.said), app.said);
app.widgets.controlTimers("pause"); app.sayTimers();
assert(/paused, with 5 minutes left/.test(app.said) && going.prepRemaining === 0 && /Paused/.test(card(app, "timer").element.textContent) && !/Starts in|Start now/.test(card(app, "timer").element.textContent), `${app.said} ${card(app, "timer").element.textContent}`);
app.widgets.controlTimers("resume"); assert(going.status === "running" && !/Starts in|Start now|Paused/.test(card(app, "timer").element.textContent), card(app, "timer").element.textContent);
stopTimers(app);

// ---- A collapsed timer and a finished quiz come back the way they were left
{
  const kept = [], first = newApp({ persistTimerState(item) { kept.push(structuredClone(item)); } }); first.widgets.create(timer);
  first.widgets.toggleMinimize(card(first, "timer").id); assert(kept.at(-1).minimized === true, "collapsed is saved with the timer");
  const next = newApp({ sessions:{ focusSessions:[], timers:[kept.at(-1)] } }); next.restoreDurableTimers();
  assert(card(next, "timer").data.minimized && card(next, "timer").element.classList.contains("minimized"), "a collapsed timer stays collapsed");
  stopTimers(first); stopTimers(next);
  const resume = { fileId:"f", mode:"quiz", completedAt:"2030-01-01T10:00:00Z", questions:marks("correct", "weak").map(item => ({ ...item, citation:"Section 1" })) }, page = more => newApp({ getActiveFile:() => ({ fileId:"f", fileName:"a.txt", canTeach:true, concepts:[] }), sci:{ state:{ activeFiles:[], weakTopics:[], resumeState:{ ...resume, ...more } }, snapshot:() => ({}), decide:() => ({}) } });
  const back = page(); assert(await back.restoreStudyResume(true) && /1 of 2 right/.test(card(back, "file_quiz").element.textContent) && card(back, "file_quiz").element.querySelector("[data-quiz-retry]"), "after a reload the score and the retry button are there");
  assert(!(await page().restoreStudyResume(false)) && !(await page({ closed:true }).restoreStudyResume(true)), "a new visit, or a quiz that was closed, stays without it");
}

// ---- Closing a timer that is going says so, with Undo
app = newApp({ toastUndo(text, undo) { this.notices.push({ text, undo }); } }); app.widgets.create(timer);
app.widgets.stopTimers([card(app, "timer").id]);
assert(!card(app, "timer") && app.notices.at(-1).text === "Timer stopped.", `a stopped timer says so: ${app.notices.at(-1)?.text}`);
same(await app.notices.at(-1).undo(), "The timer goes on.", "Undo says what it did"); assert(card(app, "timer") && app.widgets.timers.size === 1, "Undo brings the timer back");
stopTimers(app); app.widgets.create({ ...timer, content:{ ...timer.content, running:false, status:"paused" } });
if (app.widgets.timerGoing(card(app, "timer").id)) { app.widgets.stopTimers([card(app, "timer").id]); same(await app.notices.at(-1).undo(), "Brought back, still paused.", "a paused timer is not called running"); }
stopTimers(app);
const shell = readFileSync(new URL("../App/AATA_Screens.js", import.meta.url), "utf8"), styles = readFileSync(new URL("../App/AATA.css", import.meta.url), "utf8");
assert(/data-screen-timer/.test(shell), "every full screen has a place for a running timer");

// ---- A card's menu keeps every item in its place, and turns off a size that changes nothing
app = newApp(); app.widgets.create(timer); const menuCard = card(app, "timer"), menuNames = () => menuCard.element.querySelectorAll(".card-menu button").map(node => node.dataset.action);
const everyItem = menuNames(); let heights = { compact:300, standard:300, expanded:560 };
Object.defineProperty(menuCard.element, "offsetHeight", { configurable:true, get() { return heights[["compact", "standard", "expanded"].find(size => this.classList.contains(`size-${size}`))]; } });
same([app.widgets.nextSize(menuCard.id, -1), app.widgets.nextSize(menuCard.id, 1)], ["", "expanded"], "a size that looks the same is skipped");
heights = { compact:300, standard:310, expanded:315 }; same([app.widgets.nextSize(menuCard.id, -1), app.widgets.nextSize(menuCard.id, 1)], ["", ""], "a few pixels are not a new size");
heights = { compact:200, standard:400, expanded:600 }; same([app.widgets.nextSize(menuCard.id, -1), app.widgets.nextSize(menuCard.id, 1)], ["compact", "expanded"], "real sizes are offered");
assert(menuCard.element.classList.contains("size-standard"), "measuring leaves the card as it was");
app.widgets.markMenu(menuCard.id); same(menuNames(), everyItem, "the items never move");
assert(!/size-(?:compact|expanded) \[data-action="(?:smaller|bigger)"\]/.test(styles) && !/data-side="(?:left|right)"\] \[data-action="move-/.test(styles), "no item disappears from the menu and shifts the others");

// ---- On a phone an answer gets the room, and folded cards keep the time that is left
globalThis.window.matchMedia = query => ({ matches:/999px|639px/.test(query) });
document.activeElement = null; app.widgets.foldPanel(false);
app.renderMessage("assistant", "An answer.", "sage_only", null, { label:"SAGE" });
assert(document.body.classList.contains("cards-folded") && app.el.widgetTabs.querySelector("[data-tab-time]")?.textContent, "the cards fold to their names, with the time");
app.widgets.foldPanel(false); await menuCard.element.fire("click", { target:menuCard.element.querySelector('.card-menu [data-action="minimize"]') });
assert(document.body.classList.contains("cards-folded") && !menuCard.data.minimized, "Collapse on a small screen gives the chat its room");
app.widgets.foldPanel(false); globalThis.window.matchMedia = () => ({ matches:false });
app.renderMessage("assistant", "An answer.", "sage_only", null, { label:"SAGE" }); assert(!document.body.classList.contains("cards-folded"), "nothing folds on a wide screen");
stopTimers(app);

console.log("AATA calm screens tests passed.");
process.exit(0);
