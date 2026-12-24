// The last round of fixes after two people went through the whole app: an open file is really used, notes
// stay as they were written, and small things on cards say and do what they should.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { core, widgets } from "./module_specifiers.js";
import { AATAApp, buildBlankQuestions, buildDayPlan, buildFileTeachContent, buildGroundedFileAnswer, joinWrappedLines, pagesNotRead, passagesFor, readFileForWorkspace, reviewQuestions, scopeFileForStudy, usesPassage } from "../App/AATA_App.js";
const { AATA_AI, AATARouter } = core;
const { WidgetManager, cardTitle, graphLabelFits } = widgets;
globalThis.document ||= { querySelectorAll:() => [], getElementById:() => null, body:{ classList:{ add() {}, remove() {}, toggle() {} } } };

const workspace = (name, text, pages = []) => {
  const app = Object.assign(Object.create(AATAApp.prototype), { sci:{ state:{ weakTopics:[] } } });
  return app.buildFileWorkspace({ name, size:text.length, lastModified:1 }, text, { pages, status:"ready", method:"test" });
};
const PAGES = [
  "Unit 7 Reading Packet Page 1 of 3\nThe Great Depression\nThe stock market crashed on October 29, 1929, a day known as Black Tuesday. Many\ninvestors had bought stocks on margin, which means they borrowed most of the\nmoney. Between 1929 and 1933, about 9,000 banks failed.",
  "Unit 7 Reading Packet Page 2 of 3\nThe Dust Bowl\nA long drought and poor farming turned the soil of the Great Plains into dust. About\n2.5 million people left the Plains, and many of them moved to California to look for\nwork on farms.",
  "Unit 7 Reading Packet Page 3 of 3\nThe New Deal\nHistorians group its goals into three words: relief, recovery, and reform. The\nTennessee Valley Authority built dams that made cheap electricity for the region.\nSocial Security began in 1935."
].map((text, index) => ({ pageNumber:index + 1, text }));
const pdf = workspace("depression.pdf", PAGES.map(page => page.text).join("\n"), PAGES);

// ---- A question about something in the open file gets those pages
const about = question => passagesFor(pdf, question);
assert.match(about("how many people left the plains and where did they go").text, /2\.5 million people/);
assert.equal(about("how many people left the plains and where did they go").label, "depression.pdf, page 2");
assert.match(about("what does the packet say about the TVA").text, /Tennessee Valley Authority/, "TVA is found by its full name");
assert.match(about("what is this pdf about").text, /Black Tuesday[\s\S]*Dust|Black Tuesday[\s\S]*Great Plains/, "a question about the whole file gets all of it");
for (const question of ["what is photosynthesis", "write me a poem about rain", "solve 2x + 3 = 7", "how do i make friends"]) assert.equal(about(question), null, `${question} is not about this file`);
assert(usesPassage("About 2.5 million people moved, many to California.", about("how many people left the plains").text, "how many people left the plains"));
assert(!usesPassage("I am not sure.", about("how many people left the plains").text, "how many people left the plains"), "an answer that used nothing from the file does not name it");

function newApp() {
  const app = Object.create(AATAApp.prototype), cards = new Map();
  Object.assign(app, { cards, said:[], toasts:[], interactionSequence:3, webMode:false, settings:{}, agentStatusCache:{ agents:{} }, tasks:{ tasks:[] },
    sci:{ state:{ activeFiles:[pdf], weakTopics:[] }, snapshot:() => ({ other:1 }) }, standby:{ active:false }, el:{ chatMessages:{ childElementCount:1, lastElementChild:null }, chatInput:{ value:"" } }, resizeInput() {},
    toast(text) { this.toasts.push(text); }, report(_title, text) { this.said.push(text); }, async saveStudyState() {}, recordContextEvent() {}, updateWidgetCounts() {}, updateWebButton() {}, setBusy() {}, updateStatusBar() {} });
  app.widgets = { widgets:cards, forward:[], create(data) { const card = { id:`c${cards.size}`, type:data.type, data }; cards.set(card.id, card); return card; }, bringForward(id) { this.forward.push(id); } };
  return app;
}
let app = newApp(), route = { routeMetadata:{ contextFlags:{ includeActiveFile:false } } };
app.useOpenFile(route, "how many people left the plains and where did they go");
assert.match(route.sciContext.activeFile.textPreview, /2\.5 million/);
assert(route.contextFlags.includeActiveFile && route.routeMetadata.contextFlags.includeActiveFile, "the backend is told to read the file");
app.interactionSequence += 1;
app.useOpenFile(route = {}, "explain it simpler");
assert.match(route.sciContext.activeFile.textPreview, /2\.5 million/, "a follow-up keeps the pages the answer came from");
app.interactionSequence += 5;
app.useOpenFile(route = {}, "what is photosynthesis");
assert(!route.contextFlags.includeActiveFile && !route.sciContext, "another question leaves the file out");
app.useOpenFile(route = {}, "how many people left the plains", "web_search");
assert(!route.fileUse, "a lookup does not use the file");

// After Clear chat the file is put aside, and the line under the box says the same.
const strip = { innerHTML:"" };
Object.assign(app.el, { activeContextStrip:strip });
app.getRankedTasks = () => [];
app.renderActiveContextStrip();
assert.match(strip.innerHTML, /depression\.pdf/);
app.fileAside = pdf.fileId;
app.renderActiveContextStrip();
assert.equal(strip.innerHTML, "", "a file that is not used is not named");
app.useOpenFile(route = {}, "how many people left the plains");
assert(!route.fileUse);

// ---- How the answer should look is a job for the AI, and "simpler" after an answer means that answer
const fileState = { tasks:[], recentMessages:[], activeFile:{ fileId:pdf.fileId, fileName:pdf.fileName, canTeach:true }, activeFiles:[pdf], sciContext:{ activeFile:{ fileId:pdf.fileId, fileName:pdf.fileName, canTeach:true } } };
const routed = (text, more = {}) => new AATARouter(() => ({ ...fileState, ...more })).route(text);
for (const text of ["summarize this pdf in 3 bullets", "summarize the file in simple words", "explain this file in simple words"]) assert(!routed(text).handledLocally, `${text} goes to the AI`);
assert(routed("summarize this pdf").handledLocally, "a plain summary still comes from the file at once");
assert(!routed("explain it simpler", { lastRouteContext:{ routeTarget:"SAGE_RESPONSE", sequence:1 } }).handledLocally);
for (const text of ["make me a study guide for the american revolution", "make a study guide on photosynthesis"]) assert.match(routed(text, { activeFile:null, activeFiles:[], sciContext:{} }).agentMode || "", /_only$/, `${text}: the AI writes it`);
assert.equal(routed("find me a study guide for the american revolution").action.kind, "web_required");

// With Web turned on a topic is looked up, and small talk is not.
const web = text => new AATARouter(() => ({ webMode:true, tasks:[], recentMessages:[] })).route(text).toolMode || "none";
for (const text of ["hoover dam history", "hedy lamarr", "the dust bowl", "who was hedy lamarr"]) assert.equal(web(text), "web_search", text);
for (const text of ["thanks", "write a poem", "2x+3=7", "my essay", "help me", "good morning"]) assert.equal(web(text), "none", text);

// ---- Notes stay the way they were written
const NOTES = "AP Psych - Unit 2 memory\nEncoding: getting information into the brain so it can be stored\nRetrieval = getting it back out when you need it later\nChunking - grouping items so they are easier to remember\nShort term memory: holds about 7 items for around 20 seconds\nSpacing effect: studying spread out over days beats cramming\nHermann Ebbinghaus - made the forgetting curve in 1885\nElizabeth Loftus showed that eyewitness memory can be changed.\nWe forget most quickly right after learning, then it levels off.\nProactive interference: old info blocks new info from being learned.";
const notes = workspace("psych.txt", NOTES);
assert(notes.pages.length === 0 && notes.textPreview.split("\n").length === NOTES.split("\n").length, "a text file keeps every line");
const blanks = buildBlankQuestions(notes, 20);
assert(blanks.length >= 4);
for (const item of blanks) assert(NOTES.split("\n").some(line => line.includes(item.source)), `one line, one question: ${item.source}`);
assert(!blanks.some(item => /AP Psych/.test(item.source) || /^(?:Unit|Chapter|Page)$/i.test(item.answer)), "the title is not a question");
assert(!blanks.some(item => item.topic === "Short"), "a topic is never one ordinary word");
const lines = joinWrappedLines("Memory has three parts that work together in the brain and\nEncoding: getting information into the brain so it can be used. It\nhappens all day long, even when you do not notice it at all.\nRetrieval = getting it back out. People do this many times a day.").split("\n");
assert(lines.some(line => line.startsWith("Encoding:")) && lines.some(line => line.startsWith("Retrieval =")), "a fact in a PDF keeps its own line too");

// ---- Key ideas are the headings of the pages, not a page header or half a sentence
const ideas = pdf.concepts.map(item => item.term);
for (const idea of ["The Great Depression", "The Dust Bowl", "The New Deal"]) assert(ideas.includes(idea), `${idea} is a key idea: ${ideas}`);
assert(!ideas.some(idea => /Historians|Reading Packet/.test(idea)) && !/Page \d of|Reading Packet/.test(pdf.summary), "no page header and no half sentence");
const tabs = buildFileTeachContent(pdf).sections.map(item => item.title);
assert.deepEqual(tabs, ["Summary", "Key ideas", "Test yourself", "Study steps"]);

// "Explain it" asks the AI for the explanation when it is there, and never repeats the summary for it.
app = newApp();
app.agentStatusCache = { agents:{ sage:{ status:"ready" } } };
let asked = "";
app.sendMessage = async function () { asked = this.el.chatInput.value; this.el.chatInput.value = ""; };
app.el.chatInput.value = "half a thought";
await app.renderFileTeach();
await new Promise(done => setTimeout(done, 5));
assert.equal(asked, "explain this file in simple words");
assert(app.el.chatInput.value === "half a thought" && !app.said[0].includes("Black Tuesday"), "typed words are kept");
asked = ""; app.agentStatusCache = { agents:{ sage:{ status:"offline" } } };
await app.renderFileTeach();
await new Promise(done => setTimeout(done, 5));
assert(!asked && app.said[1].includes("Black Tuesday"), "without the AI the summary is shown");

// ---- A review never asks the same thing twice
const blank = { type:"blank", topic:"Short term memory", question:"Fill in the blank: Short term memory: holds about _____ items for around 20 seconds", answer:"7" };
const same = { ...blank, question:"Fill in the blank: Short term memory: holds about 7 items for around _____ seconds", answer:"20" };
const review = reviewQuestions({ ...notes, quizSets:{ a:{ questions:[blank] }, b:{ questions:[same] } } }, ["Short term memory", "Spacing effect"], [{ fileId:notes.fileId, topic:"Spacing effect", question:blank.question, expectedAnswer:"7" }]);
const whole = review.map(item => item.question.replace("_____", item.answer));
assert(whole.length && new Set(whole).size === whole.length, `no question twice: ${whole.join(" | ")}`);

// ---- A plan made late at night is for tomorrow, on the card too
const late = buildDayPlan({ tasks:[{ title:"Essay", status:"active", dueDate:"2026-12-24" }], calendar:{}, now:new Date(2026, 11, 23, 21, 50) });
assert(!/due tomorrow/i.test(JSON.stringify(late)) && /due that day/i.test(JSON.stringify(late)), JSON.stringify(late));
assert.match(cardTitle("strict_plan", { title:late.title || "Plan for tomorrow", content:late }), /tomorrow/i);

// ---- "Graph" again keeps the equations that are there
app = newApp();
app.openGraphWidget("x^2");
app.openGraphWidget("");
assert(app.cards.size === 1 && app.widgets.forward.length === 1, "the open graph only comes forward");
app.openGraphWidget("2x+1");
assert.equal(app.cards.size, 2, "a new equation is still sent to it");
assert(!graphLabelFits(3, 400, 12) && !graphLabelFits(398, 400, 12) && graphLabelFits(50, 400, 12), "a number is not drawn over the edge");

// ---- Web stays on when nothing was looked up, and an answer clears "The AI is off"
app = newApp();
let checks = 0;
app.refreshAgentStatus = async () => { checks += 1; };
app.renderAIControl = () => {};
app.agentStatusCache = { agents:{ sage:{ status:"offline" }, vera:{ status:"offline" } } };
app.aiAnswered();
app.agentStatusCache = { agents:{ sage:{ status:"ready" }, vera:{ status:"ready" } } };
app.aiAnswered();
assert.equal(checks, 1, "the status is checked again only when it was wrong");

// ---- "Quiz me on X" with another file open asks first
app = newApp();
const questions = [];
app.renderClarification = card => { questions.push(card); };
assert(app.askQuizTopic({ text:"can you quiz me on world war 2" }) && /depression\.pdf/.test(questions[0].question) && questions[0].options.length >= 1, "the open file is not about that");
assert(app.askQuizTopic({ text:"quiz me on the french revolution", scope:{ topic:"the french revolution" } }) && !questions[1].options[0].action.scope, "a topic that is not in the file asks too");
assert(!app.askQuizTopic({ text:"quiz me on the dust bowl", scope:{ topic:"the dust bowl" } }) && !app.askQuizTopic({ text:"quiz me on the dust bowl" }) && !app.askQuizTopic({ text:"quiz me" }), "the open file is about that");

// ---- Enter checks a quiz answer; Shift+Enter is a new line
const handlers = {}, checked = [];
const card = { addEventListener:(name, run) => { handlers[name] = run; }, querySelector:() => null, dataset:{} };
const manager = Object.assign(Object.create(WidgetManager.prototype), { app:{}, widgets:new Map(), verifyQuizAnswer(id, question) { checked.push([id, question]); } });
manager.attach(card, "q");
if (handlers.keydown) {
  const press = more => handlers.keydown({ key:"Enter", preventDefault() {}, target:{ tagName:"TEXTAREA", dataset:{ quizAnswer:"one" }, matches:query => query === "[data-quiz-answer]", closest:() => null }, ...more });
  press({ shiftKey:true }); assert.equal(checked.length, 0);
  press({}); assert.deepEqual(checked, [["q", "one"]]);
} else assert.fail("the card's keys were not found");
assert.match(readFileSync(new URL("../App/AATA.css", import.meta.url), "utf8"), /icon-flame"\]\) \{ fill: currentColor/, "the flame is filled, not a hairline");
console.log("Fixes after the review work.");

// ---- A long PDF says which pages were left out: on its card, in the chat and to the AI
{
  const things = ["leaves", "roots", "stems", "seeds", "flowers", "fruit", "bark"], places = ["forests", "deserts", "gardens", "lakes", "mountains", "fields", "swamps", "cities", "islands", "valleys", "farms"];
  const page = number => ({ pageNumber:number, text:`Here we learn how ${things[number % 7]} help plants store light energy as sugar when they grow in ${places[number % 11]}. This is one more example about ${things[number % 7]} and ${places[number % 11]}.` });
  const long = Array.from({ length:80 }, (_, index) => page(index + 1)), text = long.map(item => item.text).join("\n");
  const make = (source, name = "book.pdf") => Object.assign(Object.create(AATAApp.prototype), { sci:{ state:{ weakTopics:[] } } }).buildFileWorkspace({ name, size:9, lastModified:2 }, source.text ?? text, { status:"ready", method:"test", ...source });
  const book = make({ pages:long, pageCount:120 });
  assert.equal(book.notRead, "AATA read the first 80 of 120 pages.");
  assert.equal(book.extractionWarning, "AATA read the first 80 of 120 pages. Split the file to use the rest.");
  assert.match(Object.create(WidgetManager.prototype).renderFileWorkspace({ content:book }), /AATA read the first 80 of 120 pages\. Split the file to use the rest\./);
  assert.equal(make({ pages:long, pageCount:80 }).extractionWarning, "", "a file that was read to its end gets no such line");
  assert.equal(make({ pages:[...long.slice(0, 5), { pageNumber:6, text:"" }], pageCount:6 }).notRead, "", "an empty last page is not a page left out");
  assert.equal(make({ pages:[], partial:true }).notRead, "AATA read only the first part of this file.");
  assert.equal(pagesNotRead({ pageCount:80, pages:long }, long.slice(0, 62)), "AATA read the first 62 of 80 pages.", "very full pages can fill the room earlier");
  assert.match(buildGroundedFileAnswer(book, "zebra migration").response, /could not find that in book\.pdf\. AATA read the first 80 of 120 pages\./);
  assert.match(scopeFileForStudy(book, { pageStart:100, pageEnd:100 }).extractionWarning, /AATA read the first 80 of 120 pages\./);
  const bookApp = newApp(), bookRoute = { routeMetadata:{ contextFlags:{ includeActiveFile:false } } };
  bookApp.sci.state.activeFiles = [book];
  bookApp.useOpenFile(bookRoute, "what does the book.pdf file say about plants");
  assert.equal(bookRoute.sciContext.activeFile.notRead, book.notRead, "the AI knows it did not get every page");

  const readerBefore = globalThis.FileReader, authBefore = AATA_AI.fetchWithBackendAuth;
  globalThis.FileReader = class { readAsArrayBuffer(file) { this.result = file.bytes; queueMicrotask(() => this.onload()); } };
  const open = (name, bytes) => readFileForWorkspace({ name, size:bytes.length, bytes:new Uint8Array(bytes).buffer });
  try {
    AATA_AI.fetchWithBackendAuth = async () => ({ ok:true, json:async () => ({ text:"", status:"encrypted", confidence:"none", warning:"This PDF is locked with a password." }) });
    const locked = await open("locked.pdf", Buffer.from("%PDF-1.4 nothing readable"));
    assert.equal(locked.status, "encrypted");
    assert.match(locked.warning, /locked with a password/, "the reason is said");
    const words = "Voltaire\u2019s ideas spread in caf\u00e9s, and by 1799 \u2013 ten years later \u2013 the revolution was over.";
    const old = Buffer.from([...words].map(letter => ({ "\u2019":0x92, "\u2013":0x96 }[letter] ?? letter.charCodeAt(0))));
    assert.equal((await open("old.txt", old)).text, words, "text from an old Windows program keeps its quotes and accents");
    assert.equal((await open("new.txt", Buffer.from(`\ufeff${words}`))).text, words);
    assert.equal((await open("wide.txt", Buffer.from(`\ufeff${words}`, "utf16le"))).text, words);
  } finally { globalThis.FileReader = readerBefore; AATA_AI.fetchWithBackendAuth = authBefore; }
}
