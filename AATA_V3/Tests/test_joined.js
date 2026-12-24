// Places where two parts of AATA meet: typed tool names, a busy AI and open questions, closed cards and
// undo, a quiz that is still being written. Each part has its own tests; these are for what lies between.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { core, widgets } from "./module_specifiers.js";
import { AATAApp, explainError } from "../App/AATA_App.js";
import { TOOLS } from "../App/AATA_Screens.js";
const { AATA_AI, AATARouter } = core;
const { WidgetManager } = widgets;
globalThis.document ||= { querySelectorAll:() => [], getElementById:() => null, body:{ classList:{ add() {}, remove() {}, toggle() {} } } };

const router = new AATARouter(() => ({ tasks:[{ id:"t", title:"Bio essay", status:"active" }], events:[] }));
const kind = text => { const route = router.route(text); return route.action?.kind || route.agentMode; };

// ---- Every name a student can read on the Tools screen or on a card opens that thing when it is typed
for (const [text, wanted] of Object.entries({
  "check in":"checkin_open", "charts":"template_graphs_open", "open charts":"template_graphs_open", "top priority":"priority_focus", "study sprint plan":"lockin_plan",
  "focus session with tasks":"focus_start", "memories to approve":"memory_inbox", "study overview":"sci_dashboard", "app numbers":"stats_open", "command log":"route_audit_open",
  "formula":"formula_open", "open the formula":"formula_open", "close all cards":"widgets_clear", "collapse all cards":"widgets_minimize", "reopen all cards":"widgets_restore",
  "compare two things":"comparison_open", "check a claim":"claim_verify_open", "save chat as a file":"export", "save this chat":"export", "timer":"clarification", "set a timer":"clarification", "focus timer":"clarification", "globe":"globe_open", "my tasks":"tasks_open",
  "system check":"diagnostics_open", "past inputs":"input_history_open"
})) assert.equal(kind(text), wanted, text);
for (const tool of TOOLS.filter(item => item.group === "Advanced")) assert.equal(kind(tool.name.toLowerCase()), tool.id, `${tool.name} is folded away, so its name must work`);
for (const text of ["what is the formula for density", "explain bar charts", "check in on how mitosis works", "why do flash cards work"]) assert.match(kind(text), /_only$/, `${text} is a question`);

assert.equal(new AATARouter(() => ({ tasks:[], events:[], activeTimers:1 })).route("focus timer").action.kind, "widget_focus_type", "a running timer comes forward");
for (const option of [...router.route("timer").action.options, ...router.route("focus timer").action.options]) assert.match(kind(option.prompt), /^(?:timer|pomodoro)_start$/, option.prompt);

// ---- A plan for the day is a plan, not a task, however it is asked
for (const text of ["plan my day", "plan my day pls", "i have to plan my day", "i gotta plan my day tomorrow", "schedule my day tomorrow"]) assert.equal(kind(text), "strict_day_plan", text);
assert.equal(kind("remind me to plan my day tomorrow"), "task_add", "a reminder about planning is still a reminder");

// ---- A fraction or a date is not a focus timer
for (const text of ["what is 1/2 of 10", "simplify 12/8", "what is 25/5", "what happened on 9/11"]) assert.notEqual(kind(text), "pomodoro_start", text);
for (const text of ["25/5", "start 50/10 for 3 rounds", "start pomodoro 50/10 for 3 rounds"]) assert.equal(kind(text), "pomodoro_start", text);

// A list after "homework:" is work to write down; sums after it are not.
assert.deepEqual([router.route("homework: math worksheet, read ch 4, essay").action?.kind, router.route("hw tonight: spanish vocab, lab report").action?.when], ["tasks_add", "tonight"]);
assert.equal(router.route("homework: lab report due friday, essay due monday").action.kind, "tasks_add", "a list with days is added as a list, without \"homework:\" in the first name");
for (const text of ["homework: solve 2x+3=7, then find y", "homework: explain osmosis, help me understand it"]) assert.match(kind(text) || "", /_only$/, text);

// Something to do with a day and no school word is offered as a task, and "dont forget" at the end changes nothing
for (const text of ["read hamlet by jan 10", "read hamlet by jan 10 dont forget", "print the permission slip by friday, don't forget!"]) assert.equal(kind(text), "plans_add", text);
assert.equal(router.route("read hamlet by jan 10 dont forget").action.parts[0], "read hamlet by jan 10");
assert.equal(kind("essay due friday dont forget"), "task_add");
for (const text of ["read a poem by robert frost", "i read hamlet by myself on friday", "watch out for the bus by 5"]) assert.notEqual(kind(text), "plans_add", text);

// A command asked nicely is still a command. The AI cannot add anything, so it must not get these.
for (const [text, wanted] of Object.entries({ "can u remind me to study bio tonight":"task_add", "can u add math hw due tmrw?":"task_add", "can you add chem test friday?":"calendar_add", "can you mark bio essay as done?":"task_done", "can you move the bio essay to friday":"calendar_move", "could you put my essay on the calendar for monday":"calendar_add" })) assert.equal(kind(text), wanted, text);
assert.equal(router.route("put my essay on the calendar for monday").action.text, "my essay monday");
for (const text of ["can you add 2 and 3", "can you add more detail to my essay", "can you mark my essay", "can you put this in simpler words", "can you cancel the x in 2x/x", "could you push back on my argument"]) assert.match(kind(text) || "", /_only$/, text);

// A few words with a day and a time are an event to offer. Talk about the day is not.
for (const text of ["dentist today at 4pm", "party saturday at 7", "band concert dec 30 7pm", "haircut friday 5pm", "dinner with grandma tomorrow at 6"]) assert.equal(kind(text), "calendar_add", text);
for (const text of ["my flight was yesterday at 5pm", "i am tired today at 5pm", "good movies tomorrow", "big news today at 5pm", "why is lunch today at 11am"]) assert.notEqual(kind(text), "calendar_add", text);

// "yes" with nothing open is answered in a sentence. The other question has a Cancel of its own already.
assert(router.route("yes").action.plain && !router.route("yes").action.options.length, "a stray yes must not offer to save the last answer");
assert(!router.route("make it harder").action.options.some(option => option.label === "Cancel"), "only one Cancel button");

// The system check has no Python commands any more, so an error card should not show one either.
assert.equal(explainError("MODEL_REQUEST_FAILED", "Backend is not reachable.").command, "");

// ---- The rest needs an app: real methods, with the page replaced
function newApp() {
  const app = Object.create(AATAApp.prototype), cards = new Map();
  Object.assign(app, {
    said:[], toasts:[], sent:[], shown:[], interactionSequence:5, undoList:[], tasks:{ tasks:[] }, calendar:{ data:{ events:[], recurrenceRules:[] } },
    sci:{ state:{ activeFiles:[], weakTopics:[], resumeState:null } }, standby:{ active:false, exit() {} }, screens:{ current:"" }, el:{ chatMessages:{ lastElementChild:null, childElementCount:3 }, chatInput:{ value:"", focus() {} } },
    toast(text, _type, undo) { this.toasts.push({ text, undo }); }, renderActionOutput(_source, _label, text) { this.said.push(text); }, renderMessage(_role, text) { this.shown.push(text); },
    async saveStudyState() {}, recordContextEvent() {}, updateWidgetCounts() {}, async sendMessage(options) { this.sent.push(options || this.el.chatInput.value); }
  });
  app.widgets = Object.assign(Object.create(WidgetManager.prototype), {
    app, widgets:cards, timers:new Map(), lifecycleEvidence:[], refresh() {}, persistPinned() {}, bringForward() {}, toggleMinimize() {},
    create(data) { const id = data.updateKey || data.id || data.type; cards.set(id, { id, type:data.type, data:{ ...data }, element:{} }); return cards.get(id); },
    close(id) { return cards.delete(id); }
  });
  return app;
}
const settle = () => new Promise(done => setTimeout(done, 5));

// A button on an open question, pressed while the AI is still writing: the question stays and the student is told why.
let app = newApp(), hints = 0;
app.busy = true; app.sayStillBusy = () => { hints += 1; };
app.widgets.create({ type:"clarification", content:{ question:"Which day?", options:[{ label:"Friday", prompt:"friday" }] } });
app.pendingClarification = { question:"Which day?" };
await app.widgets.clarificationAction("clarification", 0);
assert(app.widgets.widgets.has("clarification") && app.pendingClarification && hints === 1, "the question must not close and lose the answer");

// "Try again" on an older problem asks the question again at the end. A "yes" typed after it must not answer a card
// from before that question.
app = newApp();
Object.assign(app, { pendingRoute:null, conversationId:"c", chatLog:[], issueCapabilityGrant:async () => null, processResult() {}, setBusy() {}, updateStatusBar() {} });
app.widgets.create({ type:"error", content:{ route:{ originalInput:"what is a cell", input:"what is a cell", agentMode:"sage_only" } } });
AATA_AI.sendMessage = async () => ({ response:"ok" });
await app.retryFromError("error");
assert(app.shown.length === 1 && app.interactionSequence === 6, `asking again is a new turn: ${app.interactionSequence}`);

// Typed "close all cards" says what happened, and "undo" brings them back.
app = newApp();
app.widgets.create({ type:"graph_widget", title:"Graph", content:{ expressions:[] } });
app.widgets.create({ type:"timer", title:"Timer", content:{} }); app.widgets.timers.set("timer", { status:"running" });
await app.executeLocalSwitch({ kind:"widgets_clear", target:"all" }, "close all cards");
assert.deepEqual([...app.widgets.widgets.keys()], ["timer"], "a running timer stays open");
assert.match(app.said.join(), /1 card closed\. Running timers and pinned cards stay open\./);
await app.undoLast();
assert(app.widgets.widgets.has("graph_widget") && /Taken back: Closing 1 card/.test(app.said.at(-1)), `undo brings the card back: ${app.said}`);

// An open day plan follows the calendar, so it cannot show a time that is taken.
app = newApp();
const RealDate = Date; // ten in the morning, whenever the test runs
globalThis.Date = class extends RealDate { constructor(...args) { if (args.length) super(...args); else super(2026, 9, 14, 10, 0); } };
Object.assign(app, { getRankedTasks:() => [], renderActiveContextStrip() {}, standby:{ render() {} }, screens:{ refresh() {} } });
document.querySelectorAll = () => [];
app.renderStrictDayPlan();
app.calendar.data.events.push({ id:"d", title:"Dentist", date:"2026-10-14", time:"16:00", status:"active" });
app.planChanged();
globalThis.Date = RealDate;
assert.match(JSON.stringify(app.widgets.findMatches("strict_plan")[0].data.content), /Dentist/, "the new event is on the plan");

// A quiz card closed while its questions are written, then brought back after they came in.
app = newApp();
const file = { fileId:"f1", fileName:"cells.txt", canTeach:true, chunks:[{ text:"Cells are small." }], concepts:[], text:"Cells are small and every living thing is made of cells." };
app.sci.state.activeFiles = [file]; app.getActiveFile = () => file;
let done; AATA_AI.writeStudyQuestions = () => new Promise(finish => { done = finish; });
await app.renderFileDiagnosticQuiz("hard", "f1");
const quiz = () => [...app.widgets.widgets.values()].find(card => card.type === "file_quiz");
assert(!quiz().data.content.actions.some(action => /video/i.test(`${action.label} ${action.prompt}`)), "AATA cannot look up videos, so no button may offer one");
assert(quiz().data.content.writing && quiz().data.title === "Quiz: cells", "the card waits, and its title says which file it is about");
const { undo } = app.widgets.closeLoose();
done({ ok:true, questions:Array.from({ length:5 }, (_, n) => ({ id:`q${n}`, type:"short_answer", question:`Question ${n}?`, answer:"cells", source:"Cells are small." })) });
await settle();
assert(!quiz() && file.quizSets?.all.questions.length >= 5, "the questions are kept with the file");
undo(); await settle();
assert(!quiz().data.content.writing && quiz().data.content.questions.length >= 5, "the card must not wait forever for questions that already came");

// The same, after "New questions": the new ones come back, not the old quiz that was still open.
await app.renderFileDiagnosticQuiz("hard", "f1", null, { fresh:true });
assert(quiz().data.content.writing, "new questions are being written");
const closed = app.widgets.closeLoose();
done({ ok:true, questions:Array.from({ length:5 }, (_, n) => ({ id:`n${n}`, type:"short_answer", question:`New question ${n}?`, answer:"cells", source:"Cells are small." })) });
await settle(); closed.undo(); await settle();
assert.match(quiz().data.content.questions[0].question, /^New question/);

// A review of one topic folds away the quiz it came from, which shows the right answers.
let folded = []; app.widgets.toggleMinimize = id => folded.push(id);
app.openQuizCard(file, { mode:"review", scopeLabel:"Cells", questions:quiz().data.content.questions });
assert.deepEqual(folded, [quiz().id], "only the older quiz folds, not the one being opened");

// A long answer opens at its question, a short one at the end of the chat.
const scrolled = height => {
  let top = 0;
  const page = Object.create(AATAApp.prototype), end = 2000 + height - 600, place = y => ({ offsetHeight:50, classList:{ contains:name => name === "user" }, getBoundingClientRect:() => ({ top:50 + y - top }) });
  page.el = { chatMessages:{ clientHeight:600, scrollHeight:2000 + height, getBoundingClientRect:() => ({ top:50 }), get scrollTop() { return top; }, set scrollTop(value) { top = Math.min(value, end); } } };
  page.scrollToAnswer({ ...place(2000), previousElementSibling:place(1950) });
  return top;
};
assert.equal(scrolled(1500), 1938, "the question sits just under the top");
assert.equal(scrolled(100), 1500, "a short answer shows at the end");

// On a phone: words in a table stay whole (it scrolls sideways), and "Web: next message" leaves room for Send.
const css = readFileSync(new URL("../App/AATA.css", import.meta.url), "utf8");
assert.match(css, /\.reading-panel table \{[^}]*overflow-wrap: break-word/);
assert.match(css, /@media\(max-width:360px\) \{ \.web-toggle\.active/);

// The AI is told nothing false about saved formulas, which are no longer kept on the card.
app = newApp();
app.widgets.create({ type:"formula_scratchpad", title:"Formula", content:{ latex:"x^2" } });
assert(!JSON.stringify(app.widgets.getContextSnapshot()).includes("savedVersions"), "a made-up count of saved formulas");
console.log("Typed tool names, a busy AI, closed cards and waiting quizzes work together.");
