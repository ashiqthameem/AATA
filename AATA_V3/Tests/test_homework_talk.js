// Homework said the way students say it: messy spelling, "it", two things at once, yes and no.
// Runs whole messages through the app with the page and the AI replaced by small stand-ins.
import assert from "node:assert/strict";
import { core, widgets } from "./module_specifiers.js";
import { ScreenManager } from "../App/AATA_Screens.js";
import { MESSY, QUESTIONS, COMMANDS } from "./homework_sentences.js";

// A fixed day, so "Friday" always means the same date. Wednesday, October 14 2026, 10 in the morning.
const RealDate = Date;
let clock = new RealDate(2026, 9, 14, 10, 0);
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(clock.getTime()); }
  static now() { return clock.getTime(); }
};
globalThis.document = { querySelectorAll:() => [], body:{ classList:{ remove() {}, add() {}, toggle() {} } } };

const { AATA_AI, AATARouter, AATACalendar, AATAMemoryGraph, parseDateTimeFromText, plainWords, dayChoices, dateKey } = core;
const { WidgetManager } = widgets;
const { takeLength, splitFacts } = core;
const { AATAApp, buildDayPlan, splitTaskList, resolveClarificationFollowUp } = await import("../App/AATA_App.js");
AATAApp.prototype.init = () => {};
AATA_AI.sendMessage = async () => ({ response:"(AI)" });

function newApp() {
  const app = new AATAApp(), log = [];
  const cards = new Map();
  let count = 0;
  app.el = { chatInput:{ value:"", focus() {} }, chatMessages:{ childElementCount:0, innerHTML:"" }, toastContainer:{ children:[] } };
  app.widgets = Object.assign(Object.create(WidgetManager.prototype), {
    app, widgets:cards, timers:new Map(), getContextSnapshot:() => null, updateWidgetCounts() {},
    create(data) { const card = { id:`card${++count}`, type:data.type, data }; cards.set(card.id, card); log.push({ card }); app.el.chatMessages.childElementCount += 1; return card; },
    close(id) { cards.delete(id); }, findMatches:type => [...cards.values()].filter(card => card.type === type),
    refresh() {}, closeInline() { cards.clear(); }, clear() { cards.clear(); }, foldPanel() {}
  });
  Object.assign(app, {
    calendar:new AATACalendar({ events:[], recurrenceRules:[] }), tasks:{ tasks:[] },
    standby:{ active:false, exit() {}, enter() {}, render() {} }, screens:{ current:"", refresh() {}, open(name) { log.push({ screen:name }); }, title:() => "" },
    sci:{ decide:() => null, snapshot:() => null, recordFeedback() {} }, toast() {},
    resizeInput() {}, updateRoutePreview() {}, updateWidgetCounts() {}, recordRouteAudit:() => null, shadowRoute() {}, updateRouteContext() {}, updateSCISuggestion() {},
    recordActionEvidence() {}, recordContextEvent() {}, pushChatLog() {}, renderActiveContextStrip() {}, saveTasks:async () => {}, saveCalendar:async () => {}, setBusy() {}, updateStatusBar() {}, updateWebButton() {},
    issueCapabilityGrant:async () => null, refreshAgentStatus:async () => {}, offerToRemember() {}, processResult() { log.push({ ai:true }); }, renderErrorCard(code, message) { log.push({ error:`${code} ${message}` }); },
    renderMessage(role, text) { log.push({ [role]:text }); app.el.chatMessages.childElementCount += 1; }, renderActionOutput(_a, _b, text) { log.push({ said:text }); app.el.chatMessages.childElementCount += 1; }
  });
  app.log = log;
  app.say = async text => { log.length = 0; app.el.chatInput.value = text; await app.sendMessage(); return app; };
  // Presses a button on the newest card, by its words.
  app.press = async words => {
    const card = [...cards.values()].at(-1);
    log.length = 0;
    if (card.type === "clarification") { const at = card.data.content.options.findIndex(option => option.label === words); assert(at >= 0 || words === "Cancel", `no button "${words}": ${card.data.content.options.map(option => option.label)}`); await app.widgets.clarificationAction(card.id, at); }
    else await (words === "Yes" ? app.confirmSCIAction(card.id) : app.dismissSCIAction(card.id));
    return app;
  };
  app.open = () => [...cards.values()].filter(card => ["clarification", "sci_confirmation"].includes(card.type)).at(-1)?.data.content || null;
  app.words = () => { const card = app.open(); return card ? [card.question, card.detail, ...(card.lines || [])].filter(Boolean).join(" | ") : ""; };
  app.buttons = () => (app.open()?.options || []).map(option => option.label);
  app.list = () => app.tasks.tasks.filter(task => task.status === "active").map(task => `${task.title}${task.dueDate ? ` ${task.dueDate.slice(5)}` : ""}${task.dueTime ? ` ${task.dueTime}` : ""}`);
  app.events = () => app.calendar.data.events.filter(event => event.status === "active" && !event.taskId).map(event => `${event.title} ${event.date.slice(5)}${event.time ? ` ${event.time}` : ""}`);
  app.task = title => app.tasks.tasks.find(task => task.title === title);
  app.heard = () => log.map(item => item.said).filter(Boolean).join(" / ");
  app.ai = () => log.some(item => item.ai);
  return app;
}
// What one message in a new chat does, as one line.
async function outcome(text, before = []) {
  const app = newApp();
  for (const item of before) await app.say(item);
  const had = new Set([...app.list(), ...app.events()]);
  await app.say(text);
  const added = [...app.list().map(item => `task ${item}`), ...app.events().map(item => `event ${item}`)].filter(item => !had.has(item.replace(/^\w+ /, "")));
  return [...added, app.words() && `ask: ${app.words()}`, app.ai() && "AI"].filter(Boolean).join(" + ") || app.heard() || "nothing";
}

// ---- Messy sentences, and questions that must stay questions
for (const [text, wanted] of Object.entries(MESSY)) assert.equal(await outcome(text), wanted, text);
for (const text of QUESTIONS) assert.equal(await outcome(text), "AI", text);
console.log(`${Object.keys(MESSY).length} messy sentences and ${QUESTIONS.length} questions read right.`);

// ---- Days
const day = (text, opts) => parseDateTimeFromText(text, opts).date;
for (const [text, wanted] of Object.entries({
  "quiz":null, "read pages 10-12":null, "i may go":null, "1/2 of the book":null, "SAT prep":null, "open 24/7":null, "next week":null, "this weekend":null, "in march":null, "at 5pm":null,
  "today":"2026-10-14", "tonight":"2026-10-14", "tomorrow":"2026-10-15", "wednesday":"2026-10-14", "friday":"2026-10-16", "next friday":"2026-10-23", "monday next week":"2026-10-19", "next week thursday":"2026-10-22", "sunday next week":"2026-10-25",
  "in 2 weeks":"2026-10-28", "3 days from now":"2026-10-17", "a week from friday":"2026-10-23", "the 3rd":"2026-11-03", "the 31st":"2026-10-31", "dec 28":"2026-12-28", "28 december":"2026-12-28", "28th of december":"2026-12-28",
  "december 28, 2027":"2027-12-28", "2026-11-02":"2026-11-02", "jan 8":"2027-01-08", "friday jan 8":"2027-01-08", "monday jan 8":null, "2/31":null, "last friday":"2026-10-09", "yesterday's reading due friday":"2026-10-16"
})) assert.equal(day(text), wanted, `the day in "${text}"`);
assert.equal(day("wednesday", { defaultToNext:true }), "2026-10-21", "moving something to Wednesday on a Wednesday means next week");
clock = new RealDate(2026, 1, 1, 10, 0);
assert.equal(day("the 30th"), "2026-03-30", "February has no 30th");
clock = new RealDate(2026, 9, 14, 10, 0);
const router = new AATARouter(() => ({ tasks:[] }));
for (const text of [...Object.keys(MESSY), ...QUESTIONS, ...COMMANDS]) {
  const read = parseDateTimeFromText(text), named = router.looksTemporal(text.toLowerCase());
  if (read.explicitDate) assert(named, `the router sees the day in "${text}"`);
  if (named) assert(read.explicitDate || read.vague || read.clock, `the date reader understands the time in "${text}"`);
}
for (const text of ["the SAT is hard", "I like the sun", "wed the two ideas", "finish line", "What is the DU?"]) assert.equal(plainWords(text), text, `"${text}" stays as it is`);
for (const text of Object.keys(MESSY)) assert.equal(plainWords(plainWords(text)), plainWords(text), "reading twice changes nothing");
assert.deepEqual([dayChoices("next week").length, dayChoices("this weekend"), dayChoices("in march")], [5, ["2026-10-17", "2026-10-18"], []]);

// ---- "It" is the item of the message before
{
  const app = newApp();
  await app.say("literature essay due friday"); await app.say("math worksheet due monday"); await app.say("i finished it");
  assert.deepEqual([app.task("Math worksheet").status, app.task("Literature essay").status], ["completed", "active"], "'it' is the last item, not letters inside another name");
  await app.say("undo");
  assert.match(app.heard(), /Taken back: Finishing Math worksheet/); assert.equal(app.task("Math worksheet").status, "active");
  await app.say("make it high priority"); assert.equal(app.task("Math worksheet").priority, "high");
  await app.say("actually move it to tuesday");
  assert.equal(app.words(), "Move Math worksheet from Mon, Oct 19 to Tue, Oct 20?");
  await app.say("yes"); assert.equal(app.task("Math worksheet").dueDate, "2026-10-20");
  await app.say("it's due friday"); await app.say("no, thursday");
  assert.equal(app.task("Math worksheet").dueDate, "2026-10-15", "'no, Thursday' changes only the day");
  await app.say("what is photosynthesis"); assert(app.ai());
  await app.say("i finished it");
  assert.equal(app.words(), "Which one should AATA mark done?", "after another subject, AATA asks which one");
  assert.deepEqual(app.buttons(), ["Math worksheet, Thu, Oct 15", "Literature essay, Fri, Oct 16"]);
  assert.equal(app.list().length, 2, "nothing is finished by guessing");
  await app.say("the essay"); assert.equal(app.task("Literature essay").status, "completed", "the answer can be typed");
}
{
  const app = newApp();
  await app.say("delete it"); assert.match(app.heard(), /nothing like that/);
  await app.say("math test friday"); await app.say("yes"); assert.deepEqual(app.events(), ["Math test 10-16"]);
  await app.say("delete it"); assert.equal(app.words(), "Delete Math test on Fri, Oct 16?");
  await app.say("no"); assert.match(app.heard(), /nothing was changed/); assert.equal(app.events().length, 1);
  await app.say("i finished it"); assert.equal(app.events().length, 0, "a test can be finished too");
}

{
  // A card in the chat must not turn "delete it" into a question for the AI, which cannot delete anything.
  const open = new AATARouter(() => ({ tasks:[{ id:"t1", title:"Essay", status:"active" }], widgetContext:{ activeWidget:{ id:"w1", type:"clock" } } }));
  assert.equal(open.route("delete it").action?.kind, "task_delete"); assert.equal(open.route("remove it").type, "widget.close.active");
}

// ---- One card, one or two things, and undo takes both back
{
  const app = newApp();
  await app.say("i have a history essay due friday and a math worksheet due monday");
  assert.deepEqual(app.list(), [], "nothing is saved before yes");
  await app.press("Yes"); assert.deepEqual(app.list(), ["History essay 10-16", "Math worksheet 10-19"]);
  await app.say("mark them done"); assert.deepEqual(app.list(), []);
  await app.say("undo"); assert.equal(app.list().length, 2);
  await app.say("math homework tomorrow"); await app.press("No"); assert.equal(app.list().length, 2);
  await app.say("math quiz next week and lab report due friday"); await app.say("yes");
  assert.deepEqual(app.list(), ["History essay 10-16", "Math worksheet 10-19", "Math quiz", "Lab report 10-16"]);
  assert.equal(app.words(), "Which day is Math quiz?", "a part without a day is kept, and AATA asks for its day");
  await app.say("tuesday"); assert.equal(app.task("Math quiz").dueDate, "2026-10-20");
}

// ---- News about work that is on the list changes that item, after a card, and never adds a second one
{
  const app = newApp();
  await app.say("essay due friday"); await app.say("history essay due monday"); await app.say("bio lab due tuesday"); await app.say("chem test friday"); await app.say("yes");
  await app.say("the bio lab got pushed to wednesday"); assert.equal(app.words(), "Move Bio lab from Tue, Oct 20 to Wed, Oct 21?"); await app.say("yes");
  await app.say("my teacher changed the bio lab to thursday"); await app.say("yes"); assert.equal(app.task("Bio lab").dueDate, "2026-10-15");
  await app.say("the bio lab is no longer due thursday"); assert.equal(app.words(), "Which day should Bio lab move to?"); await app.say("monday");
  assert.equal(app.task("Bio lab").dueDate, "2026-10-19");
  await app.say("the chem test got cancelled"); assert.equal(app.words(), "Cancel Chem test on Fri, Oct 16?"); await app.say("yep"); assert.deepEqual(app.events(), []);
  await app.say("remove the bio lab from monday"); assert.match(app.words(), /^Delete Bio lab/); await app.say("no");
  assert.equal(app.list().length, 3);
  // Two essays: the day in the sentence says which one.
  app.task("Essay").title = "English essay";
  await app.say("i already turned in the essay due friday"); assert.equal(app.heard(), "Done: English essay");
  assert.equal(app.list().length, 2, "nothing was added");
  await app.say("i finished the poster due friday"); assert.match(app.words(), /could not find a task like that/); assert.equal(app.list().length, 2);
  await app.say("can you add the history essay to my list?"); assert.match(app.heard(), /History essay is already on your list/); assert.equal(app.list().length, 2);
}
{
  const app = newApp();
  await app.say("chem test friday at 9am"); await app.say("yes"); await app.say("essay due monday"); await app.say("add reading to my list");
  await app.say("when is my chem test?"); assert.equal(app.heard(), "Chem test: Fri, Oct 16 at 9:00 AM.");
  await app.say("whens my essay due"); assert.equal(app.heard(), "Essay: Mon, Oct 19."); await app.say("move it to tuesday"); assert.match(app.words(), /^Move Essay/, "it is the item AATA just named"); await app.say("no");
  await app.say("what time is my essay due"); assert.equal(app.heard(), "Essay: Mon, Oct 19. No time is saved.");
  await app.say("when is my reading due"); assert.equal(app.heard(), "Reading has no date yet.");
  await app.say("when's the spanish quiz"); assert.match(app.heard(), /Nothing called "spanish quiz" is on your list/); assert(!app.ai());
  await app.say("i finished the essay"); await app.say("when is my essay due"); assert.equal(app.heard(), "Essay is done. It was Mon, Oct 19.");
}

// ---- "Both" is two things, also when they came in two messages
{
  const app = newApp();
  await app.say("essay due friday"); await app.say("lab due monday"); await app.say("i finished both");
  assert.equal(app.words(), "Mark Essay and Lab done?"); assert.equal(app.list().length, 2, "nothing yet");
  await app.say("yes"); assert.deepEqual(app.list(), []);
  await app.say("undo"); assert.equal(app.list().length, 2);
}
{
  const app = newApp();
  await app.say("essay due friday"); await app.say("lab due monday"); await app.say("delete both");
  assert.equal(app.words(), "Delete Essay and Lab?"); assert.deepEqual(app.buttons(), ["Yes, both", "Only Essay", "Only Lab"]);
  await app.press("Only Essay"); assert.deepEqual(app.list(), ["Lab 10-19"]);
}

// ---- A card that only tells something is not a question, so the next message stands alone
{
  const app = newApp(); let sent = "";
  const real = AATA_AI.sendMessage; AATA_AI.sendMessage = async text => { sent = text; return { response:"(AI)" }; };
  for (const [first, next] of [["i finished the reading", "my mom is sick"], ["cancel my dentist appointment", "mark twain facts"], ["remind me tomorrow", "my mom is sick"], ["essay due 2/30", "what is osmosis"], ["move the poster to friday", "what is osmosis"], ["finish essay", "my mom is sick"]]) {
    await app.say(first); await app.say(next); assert.equal(sent, next, `"${next}" after "${first}"`);
  }
  AATA_AI.sendMessage = real;
  await app.say("essay due 2/30"); await app.say("3/1"); assert.deepEqual(app.list(), ["Essay 03-01"], "a right date replaces the wrong one");
  await app.say("math test 2/30"); await app.say("3/2"); assert.deepEqual(app.events(), ["Math test 03-02"]);
}

// ---- Yes and no, the way people say them
{
  for (const text of ["yes please add it", "sure thanks", "yes add it to my calendar", "add it please", "yes thanks", "yess", "sounds good", "perfect", "ok thank you", "yes, please!", "yeah sure", "YES"]) {
    const app = newApp(); await app.say("math test friday"); await app.say(text); assert.deepEqual(app.events(), ["Math test 10-16"], `"${text}" is yes`);
  }
  for (const text of ["nvm", "do not add it", "nooo", "dont add it", "no thanks", "delete it", "nah don't", "cancel it"]) {
    const app = newApp(); await app.say("math test friday"); await app.say(text); assert.deepEqual([app.events(), app.words(), app.ai()], [[], "", false], `"${text}" is no`);
  }
  for (const [text, wanted] of Object.entries({ "yes at 9am":"Math test 10-16 09:00", "yes, but make it monday":"Math test 10-19", "yes but monday":"Math test 10-19", "no, tuesday at 10am":"Math test 10-20 10:00", "at 9am":"Math test 10-16 09:00" })) {
    const app = newApp(); await app.say("math test friday"); await app.say(text); assert.deepEqual(app.events(), [wanted], text);
  }
  const app = newApp();
  await app.say("math test friday at 2pm"); await app.say("yes at 9am"); assert.deepEqual(app.events(), ["Math test 10-16 09:00"], "the new time replaces the old one");
  await app.say("yes"); assert(!app.ai() && app.events().length === 1);
  const late = newApp();
  await late.say("math test friday"); await late.say("what is a cell"); await late.say("yes"); assert.match(late.heard(), /Do you mean this one\? Add this event\? Math test, Fri, Oct 16/); assert.deepEqual(late.events(), []);
  await late.say("yes"); assert.deepEqual(late.events(), ["Math test 10-16"]);
}

// ---- Undo typed again is the yes to AATA's own question about undoing
{
  const app = newApp();
  await app.say("essay due friday"); await app.say("what is a cell"); await app.say("undo"); assert.equal(app.list().length, 1);
  await app.say("undo"); assert.equal(app.list().length, 0);
}

// ---- Which day? A button, a typed day, no date, or a new message
{
  const app = newApp();
  await app.say("essay due next week");
  assert.deepEqual(app.buttons(), ["Mon, Oct 19", "Tue, Oct 20", "Wed, Oct 21", "Thu, Oct 22", "Fri, Oct 23", "No date"]);
  await app.press("Tue, Oct 20"); assert.deepEqual(app.list(), ["Essay 10-20"]);
  await app.say("lab due next week"); await app.say("friday the 23rd"); assert.deepEqual(app.list(), ["Essay 10-20", "Lab 10-23"]);
  await app.say("poster due next week"); await app.press("No date"); assert.equal(app.task("Poster").dueDate, null);
  await app.say("reading due next week"); await app.say("math hw due fri"); assert(app.task("Math hw") && !app.task("Reading") && !app.words(), "a new command is not taken as the day");
  await app.say("reading due next week"); await app.say("no"); assert(!app.task("Reading") && !app.words()); assert.match(app.heard(), /nothing was changed/, "no gets an answer");
  await app.say("reading due next week"); await app.press("Cancel"); assert(!app.task("Reading")); assert.match(app.heard(), /nothing was changed/);
  await app.say("move essay to next week"); assert.equal(app.words(), "Which day should Essay move to?");
  await app.say("wed"); assert.equal(app.task("Essay").dueDate, "2026-10-21");
}

{ // After "next week", a weekday is the one in next week, however it is said.
  for (const [text, wanted] of Object.entries({ "friday at 5":"Lab 10-23 17:00", "friday please":"Lab 10-23", "its due friday":"Lab 10-23", "due friday":"Lab 10-23", "on friday":"Lab 10-23", "i think friday":"Lab 10-23", "friday i think":"Lab 10-23", "fri":"Lab 10-23", "the 28th":"Lab 10-28", "this friday":"Lab 10-16", "next friday":"Lab 10-23", "oct 30":"Lab 10-30" })) {
    const app = newApp(); await app.say("lab due next week"); await app.say(text); assert.deepEqual(app.list(), [wanted], text);
  }
  const app = newApp();
  await app.say("lab due next week");
  for (const text of ["yes", "not sure", "idk"]) { await app.say(text); assert.equal(app.words(), "Which day is Lab due?", `"${text}" keeps the question`); assert.match(app.heard(), /"No date" keeps it/); }
  await app.say("friday"); assert.deepEqual(app.list(), ["Lab 10-23"]);
  const two = newApp();
  await two.say("essay due friday or monday"); assert.deepEqual(two.buttons(), ["Fri, Oct 16", "Mon, Oct 19", "No date"]); await two.say("monday"); assert.deepEqual(two.list(), ["Essay 10-19"]);
}

// ---- A misspelled command works only on something real, and asks first
{ // Today is Wednesday. "Wednesday" as the new day for something is the next one, on the card's correction too.
  const app = newApp();
  await app.say("essay due monday"); await app.say("move it to tuesday"); await app.say("actually wednesday");
  assert.equal(app.task("Essay").dueDate, "2026-10-21");
}
{
  const app = newApp();
  await app.say("essay due monday"); await app.say("bio lab due tuesday");
  await app.say("chagne essay to friday"); assert.equal(app.words(), "Move Essay from Mon, Oct 19 to Fri, Oct 16?");
  await app.say("yes"); assert.equal(app.task("Essay").dueDate, "2026-10-16");
  await app.say("delte bio lab"); assert.equal(app.words(), "Delete Bio lab, due Tue, Oct 20?"); await app.say("yep"); assert.equal(app.task("Bio lab").status, "deleted");
  await app.say("finsh essay"); assert.equal(app.words(), "Mark Essay done?"); assert.equal(app.task("Essay").status, "active");
  await app.say("delte my poster"); assert(app.ai() || app.words(), "nothing of that name is touched"); assert.equal(app.list().length, 1);
  await app.say("love my essay"); assert(app.ai());
}

// ---- Undo names the change, and asks when the last message changed nothing
{
  const app = newApp();
  await app.say("essay due friday"); await app.say("what is a cell"); await app.say("undo");
  assert.equal(app.words(), "Take back this earlier change? | Adding Essay. Your last message did not change anything."); assert.equal(app.list().length, 1);
  await app.say("no"); assert.equal(app.list().length, 1);
  await app.say("undo"); await app.say("yes"); assert.equal(app.list().length, 0); assert.match(app.heard(), /Taken back: Adding Essay/);
  await app.say("lab due friday"); await app.say("essay due monday"); await app.say("undo"); await app.say("undo");
  assert.equal(app.list().length, 0, "undo twice in a row takes back two changes");
}
{
  const app = newApp();
  app.memory = Object.assign(new AATAMemoryGraph({ nodes:[{ id:"node_1", title:"Likes tea", summary:"Likes tea", status:"active" }], edges:[], text:"old" }));
  app.memory.data.nodes ||= []; app.memory.data.text = "old"; app.memory.setData = () => { app.memory.data.text = "new"; }; app.updateProblemButton = () => {};
  app.storage = { postMemory:async () => ({ status:"saved", data:{ text:"new", revision:"r" } }) };
  await app.changeMemory({ action:"add", text:"My cat is called Pip" }); assert.equal(app.undoList.at(-1).label, 'Remembering "My cat is called Pip"');
}

// ---- Yes and no belong to the card just shown, and an old question does not swallow a new message
{
  const app = newApp();
  await app.say("math test friday"); await app.say("what is a cell"); await app.say("yes");
  assert.deepEqual(app.events(), [], "yes after another message does not press an old card");
  const old = { original:"verify claim", resumePrefix:"verify claim", expiresAt:Date.now() + 1000 };
  for (const text of ["@both why is the sky blue", "/help", "why is the sky blue?"]) assert(resolveClarificationFollowUp(old, text, Date.now()).replaced, `"${text}" is a new message`);
  assert.equal(resolveClarificationFollowUp(old, "the moon is made of rock", Date.now()).input, "verify claim the moon is made of rock");
}

// ---- The Calendar's own box: "next week" is not the day that happens to be selected
{
  const app = newApp(), screen = new ScreenManager(app).calendar;
  Object.assign(screen, { body:{ querySelector:() => null }, render() {}, kind:"task" });
  screen.draft = "essay due next week"; await screen.add();
  assert.match(screen.problem, /Which day next week\?/); assert.deepEqual(app.list(), []); assert.equal(screen.draft, "essay due next week", "the words stay in the box");
  screen.draft = "essay"; await screen.add(); assert.deepEqual(app.list(), ["Essay 10-14"], "with no day said, the selected day is used");
}

// ---- "I turned in the essay due Friday", when the only essay is due on another day: ask, never tick off the wrong one
{
  const app = newApp();
  await app.say("geography essay due monday");
  await app.say("i already turned in the essay due tuesday");
  assert(/^Do you mean Geography essay, due /.test(app.words()) && app.task("Geography essay").status === "active", app.words());
  await app.say("no"); assert(app.heard() === "Okay, nothing was changed." && !app.open() && app.task("Geography essay").status === "active");
  await app.say("i already turned in the essay due tuesday"); await app.say("yes"); assert.equal(app.task("Geography essay").status, "completed");
}

// ---- The "Added task" line follows the task
{
  const task = { id:"t1", title:"<Essay>", status:"active", dueDate:"2026-10-16" }, app = { tasks:{ tasks:[{ ...task }] }, toast(text) { app.told = text; }, focus:{ start(title) { app.started = title; } } };
  const draw = () => WidgetManager.prototype.renderTaskAdded.call({ app }, { content:{ task } });
  assert(/Added task: <b>&lt;Essay&gt;<\/b>, due Fri, Oct 16/.test(draw()) && /Start focus/.test(draw()));
  app.tasks.tasks[0].dueDate = "2026-10-19"; assert.match(draw(), /due Mon, Oct 19/);
  app.tasks.tasks[0].status = "completed"; assert(/Done: /.test(draw()) && !/Start focus/.test(draw()));
  WidgetManager.prototype.startTaskFocus.call({ app }, "t1"); assert(!app.started && /already done/.test(app.told));
  app.tasks.tasks[0].status = "deleted"; assert(/Removed: /.test(draw()) && !/Start focus/.test(draw()));
  app.tasks.tasks = []; assert.match(draw(), /Removed: /);
}
// ---- "Yes" to a question with several buttons keeps it open; "no" closes it
{
  const app = newApp();
  await app.say("timer"); await app.say("yes");
  assert(app.words().startsWith("How long?") && /Pick one/.test(app.heard()) && !app.ai(), app.heard());
  await app.say("no"); assert(!app.open() && app.heard() === "Okay, nothing was changed.", app.heard());
}

// ---- With a file open, the question, the pages and what the backend is told all agree
{
  const app = newApp(), real = AATA_AI.sendMessage, sent = [];
  AATA_AI.sendMessage = async (text, options) => { sent.push(options); return { response:"(AI)" }; };
  const text = "About 2.5 million people left the Great Plains during the Dust Bowl.";
  app.sci.state = { activeFiles:[{ fileId:"f", fileName:"notes.txt", canTeach:true, chunks:[{ label:"Part 1", text }] }] };
  await app.say("how many people left the great plains");
  await app.say("what is a noun");
  AATA_AI.sendMessage = real;
  assert.deepEqual(sent.map(item => item.contextFlags.includeActiveFile), [true, false]);
  for (const item of sent) assert.deepEqual(item.routeMetadata.contextFlags, item.contextFlags, "the backend refuses a message when these two differ");
  assert.equal(sent[0].sciContext.activeFile.textPreview, text);
}

// ---- How long work takes leaves the name and is kept as the task's minutes
for (const [said, minutes] of Object.entries({
  "takes 40 min":40, "takes about an hour":60, "should take 30 mins":30, "45 min long":45, "~20 min":20, "1.5 hours":90, "takes an hour and a half":90, "takes 1 and a half hours":90, "takes half an hour":30, "takes 1h30m":90,
  "takes 2h":120, "takes 90m":90, "30-40 min":40, "it'll take me like 2 hrs":120, "it takes twenty five minutes":25, "takes 1 hour and 15 min":75, "(20 min)":20, "(takes about 2 hours)":120, "estimated 40 min":40, "i think it takes an hour":60,
  "and it will probably take 45 minutes":45, "which should take two hours":120, "takes a couple of hours":120, "it's about 25 min":25, "takes 40 min to do":40, "takes a few hours":null, "takes forever":null
})) for (const text of [`Chem worksheet due Friday, ${said}`, `Chem worksheet due Friday ${/^\d/.test(said) ? `- ${said}` : said}`, `Chem worksheet, ${said}, due Friday`]) {
  const got = takeLength(text);
  assert.equal(got.minutes, minutes, text); assert.match(got.text, /^Chem worksheet,? due Friday$/, text);
  const app = newApp(); await app.addTask(text);
  assert.deepEqual(app.list(), ["Chem worksheet 10-16"], text); if (minutes) assert.equal(app.tasks.tasks[0].estimatedMinutes, minutes, text);
}
for (const text of ["run a 5 minute mile test", "20 minute presentation due friday", "20-minute presentation due friday", "make a 5 minute long video due friday", "write a 2 hour speech, due monday", "leave in 20 minutes", "essay about the 24 hour war", "essay takes place in 1800s", "video needs 5 minutes of footage", "minutes of the meeting due friday", "swim 100 m due friday", "takes 40 min"]) assert.deepEqual(takeLength(text), { text, minutes:null, each:false }, text);
assert.deepEqual(["math 20 min", "read ch 4 20 min", "essay 1 hour"].map(text => takeLength(text).text), ["math", "read ch 4", "essay"]);
assert.deepEqual(splitTaskList("finish the lab report, takes 2 hours, and email my coach"), ["finish the lab report, takes 2 hours", "email my coach"]);
assert.deepEqual(splitTaskList("read ch 4, do the essay takes an hour and a half"), ["read ch 4", "do the essay takes 1.5 hours"]);
{
  const app = newApp(), minutes = title => app.task(title)?.estimatedMinutes;
  await app.say("math worksheet due today, takes 1.5 hours");
  assert.equal(minutes("Math worksheet"), 90);
  const plan = buildDayPlan({ tasks:app.tasks.tasks, calendar:app.calendar.data, now:new Date() });
  assert(JSON.stringify(plan).includes("Math worksheet") && !JSON.stringify(plan).includes("takes"), "the day plan shows the clean name");
  await app.editPlanItem("task", app.task("Math worksheet").id, { title:"Math worksheet 2", date:"2026-10-16" }); assert.equal(minutes("Math worksheet 2"), 90, "an edit keeps the length");
  await app.say("rename math worksheet 2 to math packet, takes 20 min"); assert.equal(minutes("Math packet"), 20);
  await app.say("undo"); assert.equal(minutes("Math worksheet 2"), 90, "undo brings the old length back");
  await app.say("math hw and history essay due friday, 40 min each"); await app.say("yes");
  assert.deepEqual([minutes("Math hw"), minutes("History essay")], [40, 40]);
  await app.say("undo"); assert.deepEqual(app.list(), ["Math worksheet 2 10-16"]);
  await app.say("art essay due friday or monday, takes 2 hours"); await app.say("friday");
  assert.equal(minutes("Art essay"), 120, "the length is kept while AATA asks for the day");
  await app.say("gym essay due friday, takes 2 hours, high priority"); assert.equal(minutes("Gym essay, high priority"), 120, "no stray space or comma is left");
  await app.say("20 minute presentation due friday"); assert.equal(minutes("20 minute presentation"), 25, "the length of a talk is not the length of the work");
  await app.say("bio quiz thursday, 45 min long"); await app.say("yes");
  assert.equal(app.calendar.data.events.find(event => event.title === "Bio quiz").durationMinutes, 45);
}

// "Due soon" with a length still asks for the day, and the answer keeps the length.
for (const [text, title, minutes] of [
  ["history essay due soon, takes 40 min", "History essay", 40], ["i have a history essay due soon, it should take 40 min", "History essay", 40], ["my lab report is due soon (2 hours)", "Lab report", 120], ["essay due soon, takes forever", "Essay", 25],
  ["add a math worksheet due, takes about an hour", "Math worksheet", 60], ["i've got a bio lab due soon and it takes 45 min", "Bio lab", 45], ["history essay, takes 40 min, due soon", "History essay", 40], ["math packet due soon ~20 min", "Math packet", 20],
  ["essay due soon but it takes 2 hours", "Essay", 120], ["spanish worksheet due soon - 25 min", "Spanish worksheet", 25], ["history essay due soon", "History essay", 25]
]) {
  const app = newApp(); await app.say(text); assert.equal(app.words(), `Which day is ${title} due?`, text);
  await app.say("friday"); assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [[`${title} 10-16`], minutes], text);
}
for (const text of ["why is my essay due soon, takes 40 min", "is the essay due soon, 40 min?"]) assert.equal(await outcome(text), "AI", text);
// A new day with a length changes both, and one undo brings both back.
for (const text of ["it's due monday, takes 30 min", "move math worksheet to monday, takes 30 min", "it's due monday, should take half an hour"]) {
  const app = newApp(); await app.say("math worksheet due friday"); await app.say(text);
  assert.equal(app.words(), "Move Math worksheet from Fri, Oct 16 to Mon, Oct 19? | It takes 30 minutes.", text);
  assert.equal(app.tasks.tasks[0].estimatedMinutes, 25, "nothing changes before yes");
  await app.say("yes"); assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [["Math worksheet 10-19"], 30], text);
  await app.say("undo"); assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [["Math worksheet 10-16"], 25], text);
}
{
  const app = newApp(); await app.say("math worksheet due friday"); await app.say("it's due monday"); assert.equal(app.words(), "Move Math worksheet from Fri, Oct 16 to Mon, Oct 19?");
  await app.say("movie night friday at 7, 2 hours"); assert.equal(app.words(), "Add this event? | Movie night, Fri, Oct 16 at 7:00 PM, 2 hours");
  await app.say("dentist friday at 3"); assert.equal(app.words(), "Add this event? | Dentist, Fri, Oct 16 at 3:00 PM");
}
// Changed in the card's fields: the new name, the new day and the length that was said are all kept.
{
  const app = newApp(), said = "math worksheet and history essay due friday, 40 min each"; await app.say(said);
  const { action } = [...app.widgets.widgets.values()].at(-1).data.content.route, plans = app.readPlans(action);
  assert.deepEqual(plans.map(plan => [plan.title, plan.minutes]), [["Math worksheet", 40], ["History essay", 40]]);
  const items = plans.map(({ event, title, date, minutes }) => ({ event, title, date, time:"", minutes }));
  Object.assign(items[0], { title:"Algebra at 5", date:"2026-10-19" }); items[1].title = "History paper, takes 2 hours";
  await app.addPlans({ ...action, items });
  assert.deepEqual([app.list(), app.tasks.tasks.map(task => task.estimatedMinutes)], [["Algebra at 5 10-19", "History paper 10-16"], [40, 120]]);
  await app.say("undo"); assert.deepEqual(app.list(), []);
  await app.addPlans({ kind:"plans_add", items:[{ event:true, title:"20 minute presentation quiz", date:"2026-10-19", time:"09:00", minutes:45 }], rest:"move the thing" });
  assert.deepEqual([app.events(), app.calendar.data.events.at(-1).durationMinutes], [["20 minute presentation quiz 10-19 09:00"], 45]);
  assert.match(app.words(), /^You also said "move the thing"/, "the unclear part is still asked about after a change in the fields");
}
// The calendar's own fields read a length like "rename" does.
{
  const app = newApp(); await app.say("math worksheet due friday");
  await app.editPlanItem("task", app.tasks.tasks[0].id, { title:"Math packet, takes 50 min", date:"2026-10-16" });
  assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [["Math packet 10-16"], 50]);
}

// ---- "I need 2 hours" in many wordings: the name is clean, and the minutes are kept
for (const lead of ["i need", "itll take", "it'll take", "i think i need", "i'll need", "ill need", "i'm gonna need like", "we need", "we'll probably need", "that'll take", "it's supposed to take", "normally takes", "still need", "they take", "it usually takes me", "honestly it might take", "it could take up to", "it might take", "probably takes", "will need at least", "it'd take", "i need about", "i'll spend"]) {
  for (const [text, name] of [[`essay due friday, ${lead} 2 hours`, "Essay"], [`bio lab due friday and ${lead} 2 hours`, "Bio lab"], [`math worksheet due friday. ${lead} 2 hours`, "Math worksheet"], [`essay on hamlet due friday (${lead} 2 hours)`, "Essay on hamlet"], [`essay due friday ${lead} 2 hours for it`, "Essay"]]) {
    const app = newApp(); await app.say(text);
    assert.deepEqual([app.list(), app.tasks.tasks[0]?.estimatedMinutes], [[`${name} 10-16`], 120], text);
  }
}
for (const [said, minutes] of [["takes 2 hours and 30", 150], ["takes 1 hour 15", 75], ["i need 3 hours or so", 180], ["i need an hour and a half for it", 90]]) assert.deepEqual(takeLength(`essay due friday, ${said}`), { text:"essay due friday", minutes, each:false }, said);
// Words that are not understood stay whole. Half of them would read worse.
for (const said of ["my teacher said it takes 2 hours", "i want to spend 2 hours on it", "i can do it in 2 hours", "it won't take 2 hours", "i need 2 hours for the intro", "takes 2 hours but its hard"]) assert.equal(takeLength(`essay due friday, ${said}`).text, `essay due friday, ${said}`, said);
// A length inside the topic is part of the name, when it is added, renamed or edited.
for (const name of ["Essay on why sleep needs 8 hours", "Report on the flight that took 40 minutes", "Poster on how cookies take 12 minutes", "Chem lab where the reaction takes 20 minutes", "Physics problem: train takes 2 hours", "Report on a movie 3 hours long", "Essay on teens who need 9 hours", "Essay about a train which takes 2 hours", "Essay on the 2 hour flight"]) {
  const app = newApp(); await app.say(`${name} due friday`);
  assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [[`${name} 10-16`], 25], name);
  await app.editPlanItem("task", app.tasks.tasks[0].id, { title:name, date:"2026-10-19" });
  assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [[`${name} 10-19`], 25], `a new day changes only the day: ${name}`);
  const other = newApp(); await other.say("essay due friday"); await other.say(`rename essay to ${name}`);
  assert.deepEqual([other.list(), other.tasks.tasks[0].estimatedMinutes], [[`${name} 10-16`], 25], `rename keeps the name whole: ${name}`);
}
// A length in front of the work is used. The length of a talk or a film is not.
for (const [name, minutes] of [["2 hour lab", 120], ["2-hour lab", 120], ["45 minute math worksheet", 45], ["30 minute worksheet", 30], ["2 hour essay", 120], ["45 min essay", 45], ["90 minute reading", 90], ["1.5 hour project", 90], ["1 hour lab", 60], ["20 minute presentation", 25], ["10 minute speech", 25], ["5 minute video", 25], ["15 minute history talk", 25]]) {
  const app = newApp(); await app.say(`add task ${name} due friday`); assert.equal(app.tasks.tasks[0]?.estimatedMinutes, minutes, name);
}
// A move keeps the length that was said with it, also when AATA first asks for the day.
for (const said of ["takes 2 hours", "i need 2 hours", "it might take 2 hours"]) {
  const app = newApp(); await app.say("essay due friday, takes 40 min"); await app.say(`move it to next week, ${said}`); await app.say("tuesday");
  assert.deepEqual([app.list(), app.tasks.tasks[0].estimatedMinutes], [["Essay 10-20"], 120], said);
}
{
  const app = newApp(), length = () => app.calendar.data.events[0].durationMinutes;
  await app.say("movie night friday at 7, 2 hours"); await app.say("yes"); await app.say("move movie night to saturday"); await app.say("yes"); assert.equal(length(), 120, "no new length, no change");
  await app.say("move movie night to sunday for 3 hours"); await app.say("yes"); assert.deepEqual([app.events(), length()], [["Movie night 10-18 19:00"], 180]);
  await app.say("undo"); assert.deepEqual([app.events(), length()], [["Movie night 10-17 19:00"], 120]);
  const same = newApp(); await same.say("essay due friday"); await same.say("move it to friday, takes 2 hours"); assert.equal(same.words(), "Change how long Essay takes? | It takes 2 hours.");
  await same.say("yes"); assert.equal(same.heard(), "Essay is still on Fri, Oct 16. It takes 2 hours now."); assert.equal(same.tasks.tasks[0].estimatedMinutes, 120);
}

// ---- A name that starts like a command is a plan when it has school work and its own day
for (const [first, second] of [["lab due friday", "mark twain essay due monday"], ["bio lab due friday", "mark antony speech due monday"], ["math worksheet due friday", "drop tower lab due monday"], ["essay due friday", "push pull factors worksheet due monday"], ["lab due friday", "change over time essay due monday"], ["mark twain essay due friday", "lab due monday"]]) for (const join of [" and ", ", "]) {
  const app = newApp(); await app.say(first + join + second); assert.match(app.words(), /^Add these 2\?/, first + join + second);
  await app.say("yes"); assert.equal(app.list().length, 2, first + join + second); assert(!app.open(), "nothing is left to ask about");
}
for (const name of ["Push and pull factors worksheet", "Change and continuity essay", "Mark twain essay"]) { const app = newApp(); await app.say(`${name} due friday`); if (app.open()) await app.say("yes"); assert.deepEqual([app.list(), app.open()], [[`${name} 10-16`], null], name); }
for (const rest of ["drop the lab due monday", "drop lab due monday", "move math test to friday", "mark lab report done", "delete my lab due friday", "push the lab due monday back to tuesday"]) { const app = newApp(); await app.say(`history test next tuesday and ${rest}`); assert.match(app.words(), /^Add this\? \| History test, Tue, Oct 20 \| AATA will ask about/, rest); }

// ---- "No timer is running. Start one?" takes an answer
{
  const app = newApp(), ask = async answer => { await app.say("how long is left on my timer"); assert.equal(app.words(), "No timer is running. Start one?"); await app.say(answer); };
  await ask("no"); assert(!app.open() && !app.ai(), "no closes it");
  await ask("yes"); assert.equal(app.heard(), "Pick one of these, or say no."); assert(app.open() && !app.ai(), "yes asks how long");
  await app.say("10 minutes"); assert.match(app.heard(), /10 minute timer/);
  await ask("what is mitosis"); assert(app.ai(), "another question goes on to the AI");
}

// ---- Only the fixed list of slips is corrected
for (const text of ["Ned to bring snacks", "HAV vaccine essay", "repot the plants", "Have you met Hav", "maths hw", "Essey paper", "physical therapy", "the wether ate"]) assert.equal(plainWords(text), text, `"${text}" stays as it is`);
for (const [typed, right] of Object.entries({ "scince":"science", "hisotry":"history", "homewrok":"homework", "lab repot":"lab report", "book reprot":"book report", "qiuz":"quiz", "spansh":"spanish", "chemisty":"chemistry", "worsheet":"worksheet", "essya":"essay", "i ned to read":"i need to read", "we hav a lab":"we have a lab", "hve a lab":"have a lab" })) assert.equal(plainWords(typed), right);

// ---- The unclear half of a message is asked about, after yes and after no
{
  const app = newApp();
  await app.say("history test next tuesday and move the thing"); await app.say("yes");
  assert.deepEqual(app.events(), ["History test 10-20"]); assert.match(app.words(), /^You also said "move the thing"\. What do you mean\?/);
  await app.say("move history test to friday"); assert.match(app.words(), /^Move History test from Tue, Oct 20 to Fri, Oct 16\?/);
  await app.say("no");
  await app.say("math hw due friday and delete the history test"); await app.say("no");
  assert.deepEqual(app.list(), []); assert.equal(app.words(), `You also said "delete the history test". Do that now?`);
  await app.say("yes"); assert.match(app.words(), /^Delete History test|^Cancel History test/); assert.equal(app.events().length, 1, "it still asks before deleting");
}

// ---- The timer is read from the app
{
  const app = newApp(), set = (id, timer) => app.widgets.timers.set(id, { rounds:1, currentRound:1, phase:"work", prepRemaining:0, ...timer });
  await app.say("how long is left on my timer");
  assert.equal(app.words(), "No timer is running. Start one?"); assert.deepEqual(app.buttons(), ["5 minutes", "10 minutes", "25 minutes"]);
  set("a", { type:"timer", title:"5 minute timer", status:"running", remaining:250 });
  await app.say("how much time do i have left"); assert.equal(app.heard(), "5 minute timer: running, with 4 minutes 10 seconds left. It ends at 10:04 AM.");
  app.widgets.timers.get("a").status = "paused"; await app.say("is my timer still running"); assert.equal(app.heard(), "5 minute timer: paused, with 4 minutes 10 seconds left.");
  set("b", { type:"pomodoro", title:"Focus timer", status:"running", remaining:3900, rounds:4, currentRound:2 });
  await app.say("how long is left on my timers");
  assert.equal(app.heard(), "2 timers:\n5 minute timer: paused, with 4 minutes 10 seconds left.\nFocus timer: running, with 1 hour 5 minutes of work left. This part ends at 11:05 AM. Round 2 of 4.");
  app.widgets.timers.delete("b"); Object.assign(app.widgets.timers.get("a"), { status:"completed", remaining:0 });
  await app.say("is my timer done"); assert.equal(app.heard(), "5 minute timer: done."); assert(!app.ai());
  app.widgets.timers.clear(); set("c", { type:"focus", goal:"Essay", status:"preparing", prepRemaining:3, remaining:1500 });
  await app.say("when does my focus end"); assert.equal(app.heard(), "Focus session (Essay): starts in 3 seconds, then runs for 25 minutes.");
}

// "My timer" is a command in the same words as "the timer".
{
  const router = new AATARouter(() => ({ activeTimers:1, tasks:[], recentMessages:[] })), said = text => { const { action } = router.route(text); return action?.kind === "timer_control" ? action.command : ""; };
  for (const [command, words] of Object.entries({ resume:["resume my timer", "continue my timer", "unpause my timer", "unpause the timer", "resume the timer", "resume timer"], reset:["reset my timer", "restart my timer", "restart the timer", "reset the timer"], pause:["pause my timer"], cancel:["cancel my timer"] })) for (const text of words) assert.equal(said(text), command, text);
  for (const text of ["resume my essay", "continue my story", "restart my computer", "how do i restart my timer app", "continue my focus on biology"]) assert.equal(said(text), "", text);
}

// ---- Facts that stand on their own are separate memories
for (const [text, count] of Object.entries({
  "I am allergic to peanuts and my biology teacher is Ms Rivera":2, "my teacher is Ms. Rivera and my locker is 214":2, "my birthday is June 5, my locker is 214 and I hate math":3, "I play soccer and I have practice every monday":2, "my class starts at 8:30 and my locker is 214":2,
  "my sister and my brother are twins":1, "I like math and science":1, "I am allergic to peanuts and tree nuts":1, "my favorite foods are pizza and tacos":1, "I study best when my room is quiet and my phone is off":1, "my teacher is Ms Rivera and she is strict":1,
  "my locker is 214 and the combo is 12-4-30":1, "my mom said my grade is fine and my test is hard":1, "salt and pepper":1, "my essay is about Romeo and Juliet":1, "\"I am tired and I am sad\" is my line in the play":1
})) { const facts = splitFacts(text); assert.equal(facts.length, count, text); if (count === 1) assert.deepEqual(facts, [text]); }
{
  const app = newApp(); let file = "", revision = 0;
  const data = () => ({ text:file, revision:`r${revision}`, nodes:file.split("\n").filter(Boolean).map((line, at) => ({ id:`m${at}`, title:line, summary:line, status:"active" })) });
  app.memory = new AATAMemoryGraph(data()); app.updateProblemButton = () => {};
  app.storage = { postMemory:async (kind, change) => { revision += 1; file = kind === "file" ? change.text : `${file}${change.text}\n`; return { status:"saved", result:"added", data:data() }; } };
  await app.say("remember that I am allergic to peanuts and my biology teacher is Ms Rivera");
  assert.deepEqual(file.trim().split("\n"), ["I am allergic to peanuts", "My biology teacher is Ms Rivera"]);
  await app.say("undo"); assert.equal(file, "", "one undo takes back both"); assert.match(app.heard(), /Taken back: Remembering "I am allergic to peanuts" and "My biology teacher is Ms Rivera"/);
  await app.say("remember that my favorite foods are pizza and tacos"); assert.equal(file, "My favorite foods are pizza and tacos\n");
}
console.log("Homework talk tests passed.");
