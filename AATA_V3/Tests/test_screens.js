// Home's plan, the calendar's days, the Memory page's Markdown, the Tools list, weather units,
// the AI control's words and quiz grades.
import { readFileSync } from "node:fs";
import { core, widgets } from "./module_specifiers.js";
import { AATAApp, comingWords, resolveClarificationFollowUp, splitTaskList, aiReadiness } from "../App/AATA_App.js";
import { ScreenManager, homePlan, dayItems, renderMarkdown, TOOLS, findTools } from "../App/AATA_Screens.js";
const { AATA_AI, AATAStorage, AATACalendar, AATARouter, dateKey, parseDateTimeFromText, personalFact } = core;
const { mergeQuizGrades, scoreQuizAnswer, weatherIn, WidgetManager } = widgets;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const same = (left, right, message) => assert(JSON.stringify(left) === JSON.stringify(right), `${message}: ${JSON.stringify(left)}`);

// ---- What is on a day
const today = "2026-10-14";
const tasks = [
  { id:"late", title:"Old lab", status:"active", dueDate:"2026-10-10" },
  { id:"today", title:"Essay", status:"active", dueDate:today },
  { id:"undated", title:"Read", status:"active" },
  { id:"done", title:"Quiz notes", status:"completed", dueDate:today },
  { id:"gone", title:"Deleted", status:"deleted", dueDate:today },
  { id:"far", title:"Project", status:"active", dueDate:"2026-10-30" }
];
const calendar = { events:[
  { id:"e1", title:"Essay", status:"active", date:today, taskId:"today", type:"deadline" },
  { id:"e2", title:"Dentist", status:"active", date:today, time:"16:00", type:"event" },
  { id:"e3", title:"Cancelled", status:"cancelled", date:today, type:"event" },
  { id:"e4", title:"Math test", status:"active", date:"2026-10-16", time:"10:00", type:"test" }
] };
const day = dayItems(calendar, tasks, today, today);
same(day.map(item => item.id), ["today", "done", "e2"], "a day has its tasks and events in order, a dated task once, nothing deleted");
assert(day.every(item => item.canTick === (item.kind === "task")), "tasks can be ticked and an appointment cannot");
const plan = homePlan(calendar, tasks, today, tasks);
same(plan.rows.map(item => item.id), ["late", "today", "e2", "undated"], "Home shows late work first, then today, then work without a date");
assert(plan.rows[0].late && !plan.rows[1].late && plan.more === 2, "Home says what is late and how many more there are");
same(homePlan({ events:[calendar.events[3]] }, [], "2026-10-01").next, { title:"Math test", date:"2026-10-16", time:"10:00" }, "an empty day names the next event");
same(homePlan({ events:[] }, [], today), { rows:[], more:0, next:null }, "nothing planned stays nothing");

// ---- Markdown: safe first, then pretty
const nasty = renderMarkdown('# <script>alert(1)</script>\n- <img src=x onerror=alert(1)>\n- [x](javascript:alert(1))\n- [y](https://a.test/"onmouseover="z)\n\n`<b>`\n\n```\n</code><script>\n```\n\n| <i>a</i> | b |\n|---|---|\n| <u>1</u> | 2 |');
assert(!/<(?:script|img|b|i|u)[\s>]/i.test(nasty) && !/href="javascript/i.test(nasty) && !/"onmouseover=/.test(nasty), `nothing in the file may become a tag: ${nasty}`);
for (const [text, wanted] of [
  ["## School", "<h3>School</h3>"], ["a **b** c", "<strong>b</strong>"], ["*one* and _two_", "<em>one</em> and <em>two</em>"], ["2 * 3 * 4", "2 * 3 * 4"],
  ["snake_case_name", "snake_case_name"], ["- a\n- b", "<ul><li>a</li><li>b</li></ul>"], ["1. a\n2. b", "<ol><li>a</li><li>b</li></ol>"], ["- a\n  - b", "<li>a"],
  ["[site](https://a.test/x)", 'href="https://a.test/x" target="_blank" rel="noopener noreferrer"'], ["- [x] packed", 'aria-label="Done"'], ["one\r\ntwo", "one<br>two"],
  ["> said", "<blockquote><p>said</p></blockquote>"], ["`**x**`", "<code>**x**</code>"], ["\\*not\\*", "&#42;not&#42;"], ["\u6f22\u5b57 caf\u00e9", "\u6f22\u5b57 caf\u00e9"], ["<!-- hidden -->\nshown", "<p>shown</p>"]
]) assert(renderMarkdown(text).includes(wanted), `${JSON.stringify(text)} should give ${wanted}, got ${renderMarkdown(text)}`);
const started = Date.now();
renderMarkdown("- a line with *some* **words** and `code`\n".repeat(20000));
renderMarkdown("*".repeat(20000)); renderMarkdown("`".repeat(20000)); renderMarkdown("[".repeat(20000)); renderMarkdown("> ".repeat(300)); renderMarkdown("- a\n\n".repeat(5000));
assert(Date.now() - started < 8000, `a very long file must not freeze the page (${Date.now() - started} ms)`);

// ---- Tools: every tool once. Ten rarely used ones are typed instead; test_calm_screens.js checks those.
assert(TOOLS.filter(tool => tool.main).length === 6, "the Tools screen starts with six tools");
assert(new Set(TOOLS.map(tool => tool.id)).size === TOOLS.length, "each tool is listed once");
for (const id of ["file_upload", "upload-quiz", "pomodoro", "timer", "graph_open", "formula", "globe_open", "strict_day_plan", "sci_dashboard", "tasks_open", "sci_next_action", "comparison_open", "claim_verify_open", "research", "export", "clear-chat", "diagnostics_open", "stats_open", "route_audit_open"])
  assert(TOOLS.some(tool => tool.id === id), `${id} must still be reachable from Tools`);
same(findTools("latex").map(tool => tool.id), ["formula"], "search finds a tool by a word a student would use");
assert(findTools("zzz").length === 0 && findTools("").length === TOOLS.length, "search can find nothing, and no search shows all");

// ---- The page has what the app looks for, and nothing of the old screens
const html = readFileSync(new URL("../App/AATA.html", import.meta.url), "utf8"), app = readFileSync(new URL("../App/AATA_App.js", import.meta.url), "utf8"), css = readFileSync(new URL("../App/AATA.css", import.meta.url), "utf8");
for (const id of JSON.parse(app.match(/const ids = (\[[^\]]+\])/)[1])) assert(html.includes(`id="${id}"`), `the page is missing #${id}`);
for (const name of [...(html + app + readFileSync(new URL("../App/AATA_Screens.js", import.meta.url), "utf8")).matchAll(/#icon-([a-z-]+)"/g)].map(match => match[1])) assert(html.includes(`id="icon-${name}"`), `the page is missing the ${name} icon`);
assert(!/id="(?:tasks-btn|notes-btn|memory-overlay|tools-menu)"/.test(html) && !/explain photosynthesis/i.test(html + app), "the old buttons and examples are gone");
assert(css.includes("--bg: #181410") && css.includes("--gold: #c7b88a") && css.includes("--surface: #27202b") && html.includes('name="theme-color" content="#181410"'), "the chosen colours are in place");
assert(/@media\(max-width:999px\)[\s\S]*?\.command-input-form::before \{ width: 100%; \}/.test(css), "on a phone the glow must not make the page wider than the screen");
for (const old of ["#0e100f", "#0b0d0c", "#151815", "#d5b95f", "#c9a84c", "#0c0f0d", "#343d35", "213,185,95"]) assert(!(css + app + html).includes(old), `the old colour ${old} is still used`);

// ---- Buttons: gold means one thing in a card, red means it deletes, and Send is gold only with something to send
const buttonsOf = (type, content, title = "") => {
  const { content:clean, errors } = widgets.validateWidgetContent(type, content, { title });
  assert(!errors.length, `the ${type} example is not valid: ${errors}`);
  const manager = new WidgetManager({ tasks:{ tasks:[] }, settings:{}, getRankedTasks:() => [] });
  return [...manager.renderBody({ id:"w1", type, title, content:clean }, type).matchAll(/<button\b[^>]*>/g)].map(match => match[0]);
};
const gold = list => list.filter(button => /class="[^"]*\bprimary\b/.test(button));
const actions = [{ label:"One", prompt:"1" }, { label:"Two", prompt:"2" }, { label:"Three", prompt:"3" }];
const samples = {
  timer:{ duration_seconds:300 }, focus:{ work_minutes:25, goal:"Essay" }, pomodoro:{ work_minutes:25 }, graph_widget:{ expressions:["x^2"] }, formula_scratchpad:{ latex:"x", history:["x"] }, location_globe:{},
  clarification:{ question:"Which?", options:actions }, web_required:{ query:"x" }, weather_location_required:{ query:"x" }, weather_provider_missing:{ query:"x", location:"y" },
  permission_gate:{ actionLabel:"Look up", capability:"web", actions:[{ label:"Once", value:"allow_once" }, { label:"Always", value:"allow_always" }, { label:"No", value:"block" }] },
  error_card:{ code:"X", message:"No", actions:["retry", "retry_vera", "upload_different", "work_offline"] }, check_in:{ prompt:"How?", options:actions }, memory_candidate:{ candidate:{ id:"m", summary:"x" } },
  memory_inbox:{ candidates:[{ id:"a", title:"A" }, { id:"b", title:"B" }] }, priority_focus:{ title:"x", actions }, comparison_matrix:{ columns:["a"], rows:[{ label:"r", a:"1" }], actions }, claim_verifier:{ claim:"x", actions },
  file_workspace:{ fileId:"f", fileName:"a.pdf", canTeach:true, generatedTasks:[{ id:"g", title:"x" }] }, file_quiz:{ fileId:"f", questions:[{ id:"1", question:"?", answer:"!" }, { id:"2", question:"?", answer:"!" }], actions },
  schedule_review:{ fileName:"s.png", events:[{ id:"1", title:"Art", days:["MO"] }, { id:"2", title:"Bio", days:["TU"] }] }, code_review:{ files:[{ name:"a.js", content:"1" }] }, startup_diagnostics:{ issues:[{ title:"x", body:"y", commands:["z"] }] }
};
for (const [type, content] of Object.entries(samples)) {
  const list = buttonsOf(type, content);
  assert(list.length && gold(list).length <= (type === "file_quiz" ? content.questions.length : 1), `the ${type} card has ${gold(list).length} main buttons`);
}
const spec = widgets.renderWidgetSpec({ components:[{ kind:"actions", buttons:[{ label:"A", style:"primary" }, { label:"B", style:"primary" }, { label:"C", style:'x" onclick="y' }] }] });
assert(spec.match(/\bprimary\b/g).length === 1 && !spec.includes("onclick"), "a card from a description also gets one main button");
for (const kind of ["task_delete", "tasks_clear_all", "tasks_clear_completed", "memory_delete", "calendar_cancel", "clear_all"]) {
  const list = buttonsOf("sci_confirmation", { route:{ action:{ kind } }, original:"x", question:"Sure?" });
  assert(!gold(list).length && /\bdanger\b[^>]*data-sci-confirm="accept"/.test(list[0]), `saying yes to ${kind} must look like deleting`);
}
assert(gold(buttonsOf("sci_confirmation", { route:{ action:{ kind:"calendar_add" } }, original:"x", question:"Add?" })).length === 1, "saying yes to adding is the main button");
const send = { on:false, disabled:"", classList:{ toggle(name, on) { if (name === "ready") send.on = on; } }, setAttribute(name, value) { if (name === "aria-disabled") send.disabled = value; } };
const box = { value:"", style:{}, scrollHeight:20 }, typing = Object.assign(Object.create(AATAApp.prototype), { el:{ chatInput:box, sendButton:send } });
for (const [text, ready] of [["", false], ["  \n", false], ["hi", true], ["", false]]) {
  box.value = text; typing.resizeInput();
  assert(send.on === ready && send.disabled === String(!ready), `Send for ${JSON.stringify(text)} should ${ready ? "" : "not "}be ready`);
}

// ---- Weather units
const card = { current:{ temperature:"68\u00b0F", feelsLike:"--", wind:"10 mph", description:"Clear", humidity:"40%" }, forecast:[{ date:"2026-10-14", low:"32\u00b0F", high:"50\u00b0F", precipitation:"10%" }] };
const metric = weatherIn(card, "celsius");
assert(metric.current.temperature === "20\u00b0C" && metric.current.wind === "16 km/h" && metric.current.feelsLike === "--" && metric.current.humidity === "40%" && metric.forecast[0].low === "0\u00b0C" && metric.forecast[0].date === "2026-10-14", `an open card follows the switch to Celsius: ${JSON.stringify(metric)}`);
same(weatherIn(card), card, "Fahrenheit is the default and changes nothing");
assert(weatherIn(metric, "fahrenheit").current.temperature === "68\u00b0F", "and back again");

// ---- Tasks said in one breath
same(splitTaskList("math homework, read chapter 5 and email the coach"), ["math homework", "read chapter 5", "email the coach"], "a list becomes separate tasks");
same(splitTaskList("essay on cells and genes"), ["essay on cells and genes"], "'and' inside one task does not split it");
same(splitTaskList("do the essay and email the coach"), ["do the essay", "email the coach"], "two jobs are two tasks");
same(splitTaskList("math homework and bio lab"), ["math homework", "bio lab"], "two pieces of work are two tasks");
same(splitTaskList("essay due October 20, 2026"), ["essay due October 20, 2026"], "the comma in a date does not split");
same(splitTaskList("1. one\n- two\n\n* three"), ["one", "two", "three"], "a pasted list works");

// ---- The AI control says only what is true
same(aiReadiness("automatic", "ready", "ready"), { state:"ready", words:"Ready" }, "both ready");
same(aiReadiness("automatic", "ready", "missing"), { state:"part", words:"SAGE only" }, "one of two");
same(aiReadiness("vera_only", "ready", "missing"), { state:"off", words:"Not installed" }, "the chosen AI is what counts");
same(aiReadiness("automatic"), { state:"checking", words:"Checking" }, "not known yet is not ready");
same(aiReadiness("sage_only", "offline", "ready"), { state:"off", words:"Off" }, "off");

// ---- What AATA may offer to remember. It is only ever an offer.
for (const text of ["My chemistry teacher is Ms. Rivera", "I'm in 11th grade", "I learn best with examples"]) assert(personalFact(text), `"${text}" is worth offering`);
for (const text of ["My essay is due tomorrow", "What is my locker?", "I am tired", "explain osmosis", "I'm just looking"]) assert(!personalFact(text), `"${text}" is not a lasting fact`);

// ---- Quiz grades: the AI's reading decides
const expected = "Plants turn light energy into chemical energy stored in glucose";
const reworded = scoreQuizAnswer("They use sunshine to build sugar they can burn later", expected, "", { question:"What does photosynthesis do?", keyPoints:[] });
assert(mergeQuizGrades(reworded, { ok:true, score:0.9 }).score >= 0.8, "a right answer in other words must score high");
const parrot = scoreQuizAnswer("Plants turn chemical energy stored in glucose into light energy", expected, "", { question:"What does photosynthesis do?", keyPoints:[] });
assert(parrot.score > 0.6 && mergeQuizGrades(parrot, { ok:true, score:0.1 }).score < 0.25, "a wrong answer that repeats the right words must stay low");
for (const semantic of [0, 0.2, 0.44, 0.45, 0.6, 0.71, 0.72, 0.9, 1]) for (const local of [0, 0.5, 1]) {
  const score = mergeQuizGrades({ score:local }, { ok:true, score:semantic }).score, level = value => value >= 0.72 ? 2 : value >= 0.45 ? 1 : 0;
  assert(level(score) === level(semantic) && Math.abs(score - semantic) <= 0.05001, `matching words must not change the result (${semantic}, ${local} gave ${score})`);
}
assert(mergeQuizGrades({ score:0.5 }, null).score === 0.5 && mergeQuizGrades({ score:0.5 }, { ok:false }).gradingMode === "deterministic", "without the AI's grade the word match is the fallback");
const recorded = [];
const question = { id:"q1", question:"What does photosynthesis do?", answer:expected };
const quiz = new WidgetManager({ toast(){}, gradeQuizAnswer:async () => ({ ok:false, message:"VERA is off." }), recordQuizScore:async (...args) => recorded.push(args) });
quiz.refresh = quiz.persistPinned = () => {};
await quiz.checkQuizAnswer("w", { element:{ querySelectorAll:() => [] } }, { questions:[question] }, question, "They use sunshine to build sugar");
assert(question.checkProblem === "VERA is off." && question.roughCheck && question.score === undefined && !recorded.length, "a rough word check is shown as rough and is not counted");

// ---- Memory when AATA is off
globalThis.localStorage = { store:new Map(), getItem(key){ return this.store.get(key) ?? null; }, setItem(key, value){ this.store.set(key, String(value)); }, removeItem(key){ this.store.delete(key); } };
const realFetch = globalThis.fetch, realAuth = AATA_AI.fetchWithBackendAuth;
const storage = new AATAStorage("http://backend.test");
globalThis.fetch = async () => ({ ok:true, status:200, json:async () => ({ version:3, text:"# Memory", revision:"r1", nodes:[{ id:"m1", title:"A" }] }) });
assert((await storage.loadMemory()).revision === "r1", "memory comes from the file");
globalThis.fetch = AATA_AI.fetchWithBackendAuth = async () => { throw new Error("down"); };
const cached = await storage.loadMemory();
assert(cached.offline && cached.nodes[0].id === "m1", "with AATA off the last copy is shown and marked");
assert((await storage.postMemory("change", { action:"add", text:"x" })).status === "failed", "nothing is said to be saved when it was not");
globalThis.fetch = realFetch; AATA_AI.fetchWithBackendAuth = realAuth; delete globalThis.localStorage;

// ---- Changing the plan by chat: the task list, the calendar and undo always agree
{
  const said = [], asked = [];
  const app = Object.assign(Object.create(AATAApp.prototype), {
    tasks:{ tasks:[] }, calendar:new AATACalendar({ events:[], recurrenceRules:[] }), memory:{ data:{ nodes:[] } }, screens:{ current:"" }, lastInput:"",
    saveTasks:async () => {}, saveCalendar:async () => {}, planChanged() {}, recordContextEvent() {}, pushChatLog() {}, toastUndo() {}, widgets:{ create() {} },
    report:(_label, text) => said.push(text), renderClarification:question => asked.push(question), renderActionOutput:(_a, _b, text) => said.push(text), fetchSchoolPlan:async () => ({ ok:false, notSetUp:true })
  });
  const inDays = count => { const date = new Date(); date.setHours(12); date.setDate(date.getDate() + count); return dateKey(date); };
  const task = title => app.tasks.tasks.find(item => item.title === title), eventOf = item => app.calendar.data.events.find(event => event.taskId === item.id);
  await app.addTask("bio lab report due tomorrow");
  const lab = () => task("Bio lab report");
  assert(lab()?.dueDate === inDays(1) && eventOf(lab()).date === inDays(1), "a dated task is on the calendar");
  await app.moveCalendarItem("bio lab report", "2 days later");
  assert(lab().dueDate === inDays(3) && eventOf(lab()).date === inDays(3), "moving a dated task moves the task and its calendar entry");
  same(dayItems(app.calendar.data, app.tasks.tasks, inDays(3), inDays(0)).map(item => item.id), [lab().id], "the new day shows it once");
  same(dayItems(app.calendar.data, app.tasks.tasks, inDays(1), inDays(0)), [], "the old day no longer shows it");
  await app.undoLast();
  assert(lab().dueDate === inDays(1) && eventOf(lab()).date === inDays(1), "undo puts both back");

  await app.addTask("alpha");
  await app.deleteTask("alpha");
  const undoDelete = app.undoList.at(-1).run;
  await app.addTask("beta written after");
  await app.addCalendarEvent("dentist tomorrow 3pm");
  await app.renameTask("bio lab report", "Bio report");
  await undoDelete();
  assert(task("Alpha").status === "active" && task("Beta written after") && task("Bio report") && app.calendar.data.events.some(event => event.title === "Dentist"), "undoing a delete keeps everything done since");
  await app.undoLast(); assert(task("Bio lab report"), "undo again takes back the change before");
  await app.undoLast(); assert(!app.calendar.data.events.some(event => event.title === "Dentist"), "and the one before that");

  await app.addRecurringRoutine("robotics every monday at 3:30pm");
  app.calendar.cleanup(new Date());
  await app.undoLast();
  assert(!app.calendar.data.recurrenceRules.length && !app.calendar.data.events.some(event => /robotics/i.test(event.title)), "a repeating event is taken back with all its days");

  app.lastInput = "finish history essay, chem worksheet, and read chapter 4";
  await app.completeTask("history essay, chem worksheet, and read chapter 4");
  assert(asked.at(-1).question === "Add these 3 tasks? History essay, Chem worksheet, Read chapter 4" && /^add tasks: history essay; chem worksheet; read chapter 4$/.test(asked.at(-1).options[0].prompt), "unknown work is offered as new tasks");
  await app.addTask("read chapter 4");
  assert(await app.renameTask("chapter 9", "read chapter 5") === null && task("Read chapter 4"), "chapter 9 is not chapter 4");
  assert((await app.completeTask("the read chapter 4"))?.status === "completed", "'the' does not hide a task");
  await app.clearAllTasks();
  assert(app.tasks.tasks.every(item => item.status === "deleted"), "every task can be removed at once");
  await app.undoLast();
  assert(task("Read chapter 4").status === "completed" && task("Alpha").status === "active", "and brought back as they were");

  app.tasks = { tasks:[] }; app.calendar = new AATACalendar({ events:[], recurrenceRules:[] });
  await app.addCalendarEvent(`math test ${inDays(2).slice(5).replace("-", "/")} at 10am`); await app.addTask("essay due tomorrow"); await app.addCalendarEvent("dentist today at 4pm");
  await app.renderAgenda("this week");
  const order = ["Dentist", "Essay", "Math test"].map(name => said.at(-1).indexOf(name));
  assert(order.every(place => place > 0) && order.join() === [...order].sort((a, b) => a - b).join(), `the week is in date order: ${said.at(-1)}`);

  // A question AATA asked does not swallow the next command.
  const router = new AATARouter(() => ({ tasks:[{ id:"t", title:"Bio lab", status:"active" }], recentMessages:[] }));
  const open = { original:"bio", expiresAt:Date.now() + 1000 }, isCommand = text => /^(?:tasks?_|undo_)/.test(router.preview(text)?.action?.kind || "");
  assert(resolveClarificationFollowUp(open, "rename bio lab to Bio Lab Report", Date.now(), isCommand).replaced, "a new command replaces the open question");
  assert(resolveClarificationFollowUp(open, "the lab one", Date.now(), isCommand).consumed, "an answer is still an answer");
}

// ---- Times and titles
for (const [text, time, minutes] of [["lunch with Sam 1pm-2pm", "13:00", 60], ["lunch with Sam 1-2:30pm", "13:00", 90], ["lunch with Sam from 11 to 1pm", "11:00", 120], ["lunch with Sam 10am \u2013 12pm", "10:00", 120], ["lunch with Sam at 1pm", "13:00", null]]) {
  const read = parseDateTimeFromText(text);
  assert(read.time === time && read.durationMinutes === minutes, `${text}: ${read.time}, ${read.durationMinutes}`);
  assert(new AATACalendar({}).parseEventText(text).title === "Lunch with Sam", `the title of "${text}" is only the name: ${new AATACalendar({}).parseEventText(text).title}`);
}
assert(parseDateTimeFromText("read pages 10-12").time === null, "pages are not a time");
assert(new AATACalendar({}).parseEventText("physics worksheet due tomorrow to my tasks").title === "Physics worksheet", "'to my tasks' is not part of the name");
same([{ date:"" }, { date:today, kind:"task" }, { date:"2026-10-15" }, { date:"2026-10-16", time:"10:00" }].map(item => comingWords(item, today)).map(text => text.replace(/\s?10:00\s?AM/i, "")), ["No date", "Today", "Tomorrow", "Fri,"], "Home says when work is not for today");

assert(typeof ScreenManager === "function" && AATACalendar !== null, "the screens load");
console.log("AATA screen tests passed.");
