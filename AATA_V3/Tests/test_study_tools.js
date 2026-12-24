// Quizzes from the student's own notes, the review button, Plan my day, Formula and Graph.
import { core, widgets } from "./module_specifiers.js";
import * as App from "../App/AATA_App.js";
const { AATAApp, buildAdaptiveFileQuestions, buildDayPlan, buildFileChunks, chooseQuizParts, extractFileConcepts, fitsBlank, hasMeaningfulFileText, joinWrappedLines, makeFileQuestions, restartQuestions, reviewQuestions } = App;
const { AATA_AI, AATARouter } = core;
const { WidgetManager, latexToGraphExpression, mergeQuizGrades, plainToLatex, safeGraphEval, scoreQuizAnswer, validateWidgetContent } = widgets;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const same = (left, right, message) => assert(JSON.stringify(left) === JSON.stringify(right), `${message}: ${JSON.stringify(left)}`);

const SCIENCE = `Photosynthesis notes
Photosynthesis turns light energy into chemical energy stored in glucose.
It happens in the chloroplast. The light reactions take place in the thylakoid membranes and make ATP and NADPH, splitting water and releasing oxygen.
The Calvin cycle takes place in the stroma and uses ATP, NADPH and carbon dioxide to build sugar.
Chlorophyll absorbs mostly red and blue light and reflects green.`;
const HISTORY = `Causes
In June 1914 Archduke Franz Ferdinand of Austria-Hungary was shot in Sarajevo by Gavrilo Princip.
Austria-Hungary blamed Serbia and declared war on 28 July 1914.
Fighting
Most of the Western Front was trench warfare, so neither side moved very far for years.
The end
The Treaty of Versailles was signed in 1919. It made Germany accept blame, pay reparations and cut its army.`;
const MATHS = `Quadratics
Standard form is y = ax^2 + bx + c. The graph is a parabola.
If a is positive the parabola opens up, and if a is negative it opens down.
Vertex form is y = a(x - h)^2 + k, and the vertex is (h, k).
The axis of symmetry is x = -b / (2a).
The quadratic formula is x = (-b +- sqrt(b^2 - 4ac)) / (2a).
The discriminant is b^2 - 4ac. If it is positive there are two real solutions.
If it is zero there is one real solution.
If it is negative there are no real solutions.
To complete the square, add (b/2)^2 to both sides.`;
const fileFrom = (text, name = "notes.txt", extra = {}) => ({ fileId:"f1", fileName:name, canTeach:true, chunks:buildFileChunks(text), concepts:extractFileConcepts(text, text.split("\n")), textPreview:text, summary:text.slice(0, 200), textWordCount:text.split(/\s+/).length, ...extra });

// ---- Questions without the AI come from the notes, never from a list that fits any file
for (const [name, text] of [["science", SCIENCE], ["history", HISTORY], ["maths", MATHS]]) {
  const questions = buildAdaptiveFileQuestions(fileFrom(text), "hard");
  assert(questions.length >= 4, `${name} notes give questions: ${questions.length}`);
  for (const item of questions) {
    assert(item.type === "blank" && /_____/.test(item.question), `${name}: a missing word, not "${item.question}"`);
    assert(text.includes(item.source) && item.source.includes(item.answer), `${name}: the answer "${item.answer}" is in a sentence of the notes`);
    assert(!item.question.replace("_____", "").toLowerCase().split(/[^a-z0-9-]+/).includes(item.answer.toLowerCase()), `${name}: the question must not give the answer away: ${item.question}`);
    assert(item.citation && item.topic, `${name}: the place and the topic are named`);
  }
  assert(new Set(questions.map(item => item.source)).size === questions.length, `${name}: one question for each sentence`);
}
same(buildAdaptiveFileQuestions({ fileName:"list.txt", canTeach:true, chunks:buildFileChunks("milk eggs bread rice"), concepts:[] }), [], "notes without sentences give no questions instead of made-up ones");
assert(buildAdaptiveFileQuestions({ fileName:"Main.java", canTeach:true, chunks:[], concepts:[{ term:"Loop", sourceSnippet:"for (int i = 0; i < 3; i++) { }" }], textPreview:"for (int i = 0; i < 3; i++) {\n  total += i;\n}" })[0].type === "code_trace", "code files still get tracing questions");

assert(fitsBlank("chloroplast", "the Chloroplasts") && fitsBlank("Versailles", "versailes") && fitsBlank("100,000", "100000") && fitsBlank("chloroplast", "it happens in the chloroplast"), "small slips and whole sentences count");
for (const [answer, typed] of [["chloroplast", "stroma"], ["1919", "1918"], ["1919", "1918 or 1919"], ["Serbia", "not Serbia"], ["ATP", "ADP"], ["chloroplast", ""]]) assert(!fitsBlank(answer, typed), `"${typed}" is not "${answer}"`);

// ---- PDFs: lines that the page broke, and long files
const wrapped = "OSMOSIS\nOsmosis is the diffusion of water through a membrane that lets\nonly some things pass. It needs no energy from the cell and it goes\non until both sides are even.\n- first point\n- second point\nActive transport moves particles from a low concentration to a high\nconcentration. The cell must spend ATP to do this work every time.";
const joined = joinWrappedLines(wrapped).split("\n");
assert(joined.includes("Osmosis is the diffusion of water through a membrane that lets only some things pass. It needs no energy from the cell and it goes on until both sides are even."), `broken lines are put back together: ${joined[1]}`);
assert(joined.includes("OSMOSIS") && joined.includes("- first point") && joined.includes("- second point") && joined.length === 5, "headings and lists stay on their own lines");
const quick = "photosynthesis = light to sugar\nmitochondria = energy\nribosome = protein";
assert(joinWrappedLines(quick) === quick, "short notes without sentences are left alone");

const pages = Array.from({ length:40 }, (_, index) => ({ pageNumber:index + 1, text:`Topic ${index + 1} is about organ number ${index + 1}. ${"It has several parts that work together in the body. ".repeat(12)}` }));
const long = { fileId:"book", fileName:"book.pdf", canTeach:true, pages, chunks:buildFileChunks("", 145, pages), concepts:[] };
for (const part of long.chunks) assert(part.wordCount <= 145 && /^[A-Z]/.test(part.text) && /[.!?]$/.test(part.text), `a part starts and ends with a whole sentence: ${part.text.slice(-40)}`);
const chosen = chooseQuizParts(long), pagesOf = parts => parts.map(part => Number(part.label.match(/\d+/)[0]));
assert(chosen.reduce((sum, part) => sum + part.text.length, 0) <= 6000 && pagesOf(chosen).at(-1) > 28 && pagesOf(chosen)[0] < 10, `a long file is asked about from start to end: ${pagesOf(chosen)}`);
assert(pagesOf(chooseQuizParts(long, 1)).some(page => !pagesOf(chosen).includes(page)), "New questions looks at other pages");
same(chooseQuizParts(fileFrom(SCIENCE)).length, 1, "a short file goes whole");
assert(!JSON.stringify(chooseQuizParts(fileFrom("A result about cells and how they divide in the body over time.\n\nAATA could not read the page itself, so this only has the search result."))).includes("AATA could not"), "AATA's own remarks are not asked about");

const book = [{ pageNumber:1, text:`Contents\nThe Nucleus ${".".repeat(40)} 2\nEnzymes ${".".repeat(40)} 3\nMitosis ${".".repeat(40)} 4` }, { pageNumber:2, text:"The Nucleus\nThe nucleus stores the DNA of the cell and controls which proteins are made. The nucleolus inside the nucleus builds the parts of ribosomes." }];
assert(hasMeaningfulFileText(`Standard form is y = ax^2 + bx + c. The graph is a parabola.
If a is positive the parabola opens up, and if a is negative it opens down.
Vertex form is y = a(x - h)^2 + k, and the vertex is (h, k).
The axis of symmetry is x = -b / (2a).
The discriminant is b^2 - 4ac. If it is positive there are two real solutions.
Example: x^2 + 5x + 6 = 0 factors to (x + 2)(x + 3) = 0, so x = -2 or x = -3.`), "maths notes are readable text");
assert(!hasMeaningfulFileText("T h e c e l l m e m b r a n e i s t h i n a n d f l e x i b l e s o t h i n g s p a s s t h r o u g h i t."), "letters that fell apart are not");
assert(!hasMeaningfulFileText("Th e c ell m embr ane i s th in an d fl exib le s o th ings p ass thr ough i t wh en th e c ell n eeds th em."), "half broken words are not");

const footer = "Ask your teacher about the syllabus before the examination week starts.";
const footed = ["The heart pumps blood around the body.", "The lungs move oxygen into the blood.", "The kidneys filter waste out of the blood."].map((text, index) => ({ pageNumber:index + 1, text:`${text}\n${footer}` }));
assert(!buildAdaptiveFileQuestions({ fileName:"b.pdf", canTeach:true, pages:footed, chunks:buildFileChunks("", 145, footed), concepts:[] }, "hard").some(item => /syllabus|teacher/.test(item.question + item.answer)), "a line printed on every page is not asked about");
const unit = { fileId:"u", fileName:"unit.pdf", canTeach:true, pages:book, chunks:buildFileChunks("", 145, book), concepts:[{ term:"The Inner Membrane" }] };
same(chooseQuizParts(unit).map(part => part.label), ["Page 2"], "a contents page is not asked about");
for (const item of buildAdaptiveFileQuestions(unit, "hard")) assert(item.citation === "Page 2" && !["the", "nucleus"].includes(item.answer.toLowerCase()), `not a small word, and not a word from the heading above it: ${item.answer}`);

// ---- Questions the AI wrote, with the rest filled in
const write = AATA_AI.writeStudyQuestions;
let sent = null;
const good = Array.from({ length:5 }, (_, index) => ({ question:`Real question ${index + 1}?`, answer:`Answer ${index + 1}.`, topic:"Calvin cycle", citation:"Section 1", source:`Source ${index + 1}.` }));
AATA_AI.writeStudyQuestions = async request => { sent = request; return { ok:true, questions:good }; };
let made = await makeFileQuestions(fileFrom(SCIENCE));
assert(made.questions.length === 5 && made.written === 5 && !made.note && made.questions.every(item => item.type === "short_answer" && item.source), "written questions are used as they are");
assert(sent.parts[0].text.includes("Calvin cycle") && sent.count >= 5 && sent.count <= 8, "the notes themselves are sent");
AATA_AI.writeStudyQuestions = async () => ({ ok:true, questions:good.slice(0, 2) });
made = await makeFileQuestions(fileFrom(SCIENCE));
assert(made.questions.length >= 5 && made.written === 2 && made.questions[4].type === "blank", "too few written questions are filled up from the notes");
AATA_AI.writeStudyQuestions = async () => ({ ok:false, code:"OLLAMA_OFFLINE", message:"Ollama is not running. Start it with: ollama serve" });
made = await makeFileQuestions(fileFrom(HISTORY));
assert(made.written === 0 && made.questions.length >= 4 && made.questions.every(item => item.type === "blank") && /ollama serve/.test(made.note) && /fill-in-the-blank/.test(made.note), `with the AI off the card says so: ${made.note}`);
AATA_AI.writeStudyQuestions = async () => { throw new Error("down"); };
assert((await makeFileQuestions(fileFrom(HISTORY))).questions.length >= 4, "a stopped backend still leaves a quiz");
AATA_AI.writeStudyQuestions = async () => ({ ok:true, questions:good });
assert(!(await makeFileQuestions(fileFrom(SCIENCE), { round:1, before:[good[0]] })).questions.some(item => item.question === good[0].question), "New questions does not repeat an old one");

// ---- The quiz card: waiting, closing, coming back
let answer, asked = 0;
const cardFor = (type, content) => ({ id:`${type}-1`, type, data:{ type, content, updateKey:"" } });
function app(file, state = {}) {
  const made = Object.create(AATAApp.prototype), open = new Map();
  Object.assign(made, { toasts:[], chat:[], folded:[], sci:{ state:{ activeFiles:[file], weakTopics:[], learningAttempts:[], resumeState:null, ...state } }, standby:{ active:false, exit(){} },
    toast(text){ this.toasts.push(text); }, renderActionOutput(_source, _label, text){ this.chat.push(text); }, renderClarification(content){ this.clarified = content; }, saveStudyState:async () => {}, recordContextEvent(){}, updateWidgetCounts(){},
    widgets:{ widgets:open, refresh(){}, persistPinned(){}, bringForward(){}, toggleMinimize:(id, hide) => { if (hide) made.folded.push(id); },
      create(data){
        const checked = validateWidgetContent(data.type, data.content);
        assert(checked.valid, `the card must be allowed: ${checked.errors}`);
        const id = data.updateKey || data.type;
        open.set(id, { id, type:data.type, data:{ ...data, content:checked.content } });
        return open.get(id);
      } } });
  return made;
}
AATA_AI.writeStudyQuestions = () => { asked += 1; return new Promise(done => { answer = done; }); };
const settle = async () => { for (let turn = 0; turn < 12; turn += 1) await Promise.resolve(); };
const file = fileFrom(SCIENCE), first = app(file);
first.widgets.widgets.set("summary", { ...cardFor("file_workspace", { fileId:"f1" }), id:"summary" });
first.widgets.widgets.set("other", { ...cardFor("file_workspace", { fileId:"other" }), id:"other" });
await first.renderFileDiagnosticQuiz("hard", "f1");
await first.renderFileDiagnosticQuiz("diagnostic", "f1");
const quizCard = () => [...first.widgets.widgets.values()].find(item => item.type === "file_quiz");
assert(quizCard().data.content.writing && !quizCard().data.content.questions.length && asked === 1, `the card opens at once and pressing twice asks once: ${asked}`);
assert(first.folded.includes("summary") && !first.folded.includes("other"), "the summary of this file folds away, since it has the answers");
assert(/when they are ready/.test(first.chat[0]), "the chat says it is being written");
const holder = { app:{}, widgets:first.widgets.widgets };
const waiting = WidgetManager.prototype.renderFileQuiz.call(holder, quizCard().data);
assert(/Writing questions/.test(waiting) && !/could not make/.test(waiting) && /data-quiz-start-now/.test(waiting), "the waiting card says what is happening");
answer({ ok:true, questions:good });
await settle();
assert(!quizCard().data.content.writing && quizCard().data.content.questions.length === 5 && first.sci.state.resumeState.questions.length === 5, "the finished questions go onto the same card");
await first.renderFileDiagnosticQuiz("hard", "f1");
assert(asked === 1 && quizCard().data.content.questions[0].question === good[0].question, "opening it again goes on with the same quiz");
first.sci.state.resumeState.completedAt = 1;
file.quizSets.all.questions[0].status = "correct";
await first.renderFileDiagnosticQuiz("hard", "f1");
assert(asked === 1 && quizCard().data.content.questions.every(item => item.status === "unanswered"), "a finished quiz starts over with the saved questions, without the wait");
await first.renderFileDiagnosticQuiz("hard", "f1", null, { fresh:true });
assert(asked === 2 && quizCard().data.content.writing, "New questions asks for new ones");
first.widgets.widgets.delete(quizCard().id);
answer({ ok:true, questions:good.map(item => ({ ...item, question:`New ${item.question}` })) });
await settle();
assert(!quizCard() && file.quizSets.all.questions[0].question.startsWith("New") && first.toasts.some(text => /is ready/.test(text)), "closing the card while it waits keeps the questions for next time");

const old = app(fileFrom(SCIENCE), { resumeState:{ mode:"quiz", fileId:"f1", quizMode:"hard", scopeLabel:"", questions:[{ id:"1", question:"What is the main claim or skill this file is trying to teach?", answer:"x" }] } });
await old.renderFileDiagnosticQuiz("hard", "f1");
assert([...old.widgets.widgets.values()][0].data.content.writing, "an old quiz with questions that fit any file is not continued");
await old.startQuizWithoutAI([...old.widgets.widgets.keys()][0]);
assert([...old.widgets.widgets.values()][0].data.content.questions.every(item => item.type === "blank"), "Start now gives the questions AATA makes itself");
answer({ ok:true, questions:good });
await settle();
assert([...old.widgets.widgets.values()][0].data.content.questions[0].type === "blank" && old.sci.state.activeFiles[0].quizSets.all.questions.length === 5, "a quiz that was started is not swapped, and the better one is saved");
AATA_AI.writeStudyQuestions = write;

assert(!validateWidgetContent("file_quiz", { fileId:"f", fileName:"a", questions:[] }).valid && validateWidgetContent("file_quiz", { fileId:"f", fileName:"a", questions:[], writing:true }).valid, "only a waiting quiz may be empty");
const pinned = [];
WidgetManager.prototype.persistPinned.call({ widgets:new Map([["a", { id:"a", type:"file_quiz", data:{ pinned:true, content:{ writing:true } } }]]), app:{ storage:{ setWidgets:data => pinned.push(...data.widgets) } } });
same(pinned, [], "a waiting card is not kept over a reload, where it would wait for ever");
same(restartQuestions([{ id:"1", topic:"A", question:"a?", answer:"a", status:"weak", userAnswer:"x" }, { id:"2", topic:"B", question:"b?", answer:"b" }], ["b"]).map(item => [item.id, item.status, item.userAnswer]), [["2", "unanswered", undefined], ["1", "unanswered", undefined]], "starting over empties the boxes and puts weak topics first");

// ---- Grades
const expected = "Photosynthesis turns light energy into chemical energy stored in glucose.";
const words = scoreQuizAnswer("sunshine becomes sugar", expected, "", { question:"What does photosynthesis do?" });
let grade = mergeQuizGrades(words, { ok:true, score:0.9, verdict:"correct", feedback:"Yes.", misconception:"Missing chloroplast.", missedKeyPoints:["energy"], remediation:"Read it again." });
assert(grade.feedback === "Yes." && !grade.misconception && !grade.remediation && !grade.missedKeyPoints.length, `a right answer has nothing missing: ${JSON.stringify(grade)}`);
grade = mergeQuizGrades(words, { ok:true, score:0.2, verdict:"weak", feedback:"It is the other way round.", correction:expected });
assert(grade.correction === expected && !grade.misconception && !grade.remediation && !grade.missedKeyPoints.length, "the word check never adds words of its own to the AI's grade");
const shown = (question, content = {}) => WidgetManager.prototype.renderFileQuiz.call({}, { content:{ fileName:"a.txt", questions:[{ id:"1", topic:"Light", question:"Q?", answer:expected, source:"The notes say this.", ...question }], ...content } });
const named = { topic:"Mitosis", question:"What is it called when a cell divides?", answer:"Mitosis makes two identical cells.", citation:"Page 7" };
assert(!/Mitosis/.test(shown(named).split("</h4>")[0]) && /Page 7/.test(shown(named)), "a topic that gives the answer away waits");
assert(/<h4>Mitosis/.test(shown({ ...named, status:"correct", userAnswer:"mitosis" })), "and shows once the answer is checked");
assert(/<h4>Mitosis/.test(shown({ ...named, question:"What does mitosis make?" })), "a topic that is in the question shows");
const right = shown({ status:"correct", score:0.9, feedback:"Yes." }), wrong = shown({ status:"weak", score:0.2, feedback:"Not quite.", misconception:"Missing light, energy." });
assert(!/right idea|missing|Try this|\d%/i.test(right) && /Correct/.test(right), "a right answer shows no correction and no made-up percentage");
assert(/The right idea:<\/b> Photosynthesis turns light/.test(wrong) && /In your notes: The notes say this/.test(wrong) && !/Missing light|\d%/.test(wrong), `a wrong answer shows the right idea from the notes: ${wrong}`);
assert(!/right idea|notes say/.test(shown({})), "the answer is not shown before the student has tried");

const grader = Object.create(AATAApp.prototype);
const blank = { type:"blank", question:"It happens in the _____.", answer:"chloroplast" };
grader.askForGrade = async () => { throw new Error("must not ask"); };
assert((await grader.gradeQuizAnswer(blank, "chloroplast")).verdict === "correct", "the right word needs no AI");
grader.askForGrade = async () => ({ ok:false });
assert((await grader.gradeQuizAnswer(blank, "nucleus")).verdict === "weak", "a missing word is checked with the AI off too");
grader.askForGrade = async () => ({ ok:true, score:0.9, verdict:"correct" });
assert((await grader.gradeQuizAnswer(blank, "the green part")).verdict === "correct", "with the AI on, other words with the same meaning count");
grader.askForGrade = async () => ({ ok:false, message:"off" });
assert(!(await grader.gradeQuizAnswer({ type:"short_answer", answer:"x" }, "y")).ok, "a full answer is never graded without the AI");

// ---- Home's review button
const known = { ...fileFrom(SCIENCE), quizSets:{ all:{ questions:[{ id:"9", topic:"Calvin cycle", type:"short_answer", question:"Where does the Calvin cycle take place?", answer:"In the stroma.", citation:"Section 1", status:"weak", userAnswer:"no idea" }, { id:"8", topic:"Chlorophyll", question:"What does it reflect?", answer:"Green." }] } } };
const review = reviewQuestions(known, ["Calvin cycle"]);
assert(review[0].question === "Where does the Calvin cycle take place?" && review.every(item => item.topic === "Calvin cycle" && item.status === "unanswered" && !item.userAnswer), `the review asks about the topic that is due: ${JSON.stringify(review)}`);
assert(review.slice(1).every(item => /calvin|cycle/i.test(item.source)), "more questions are about the same topic");
const topic = { topic:"Calvin cycle", fileId:"f1", fileName:"notes.txt", recallScore:0.4 };
const home = app(known, { weakTopics:[topic] });
await home.reviewWeakTopics();
const opened = [...home.widgets.widgets.values()][0];
assert(opened.type === "file_quiz" && opened.data.title === "Review: Calvin cycle" && opened.data.content.questions[0].answer === "In the stroma.", "the review button opens the quiz for that topic");
const gone = app({ fileId:"zzz", fileName:"else.txt", canTeach:true }, { weakTopics:[topic] });
await gone.reviewWeakTopics();
assert(/Add notes\.txt again/.test(gone.clarified?.question) && !gone.widgets.widgets.size, "when the file is gone it says which one to add");

// Asked in the chat: the real list, or an honest "none". The AI is not asked.
{
  const said = [], none = app(known), some = app(known, { weakTopics:[topic, { ...topic, topic:"Osmosis" }] });
  for (const made of [none, some]) made.report = (_name, text) => said.push(text);
  none.sayTopics(); await none.reviewWeakTopics(); some.sayTopics();
  assert(said[0] === said[1] && /^Nothing to review right now\./.test(said[0]), `no topics are made up: ${said[0]}`);
  assert(/Calvin cycle\nOsmosis\n/.test(said[2]) && !none.widgets.widgets.size, `the list has the student's own topics: ${said[2]}`);
}

// ---- Plan my day
const at = (hour, minute = 0) => new Date(2026, 9, 14, hour, minute);
const task = (title, more = {}) => ({ id:title, title, status:"active", ...more });
const event = (title, date, time, more = {}) => ({ id:title, title, date, time, status:"active", type:"event", ...more });
const TODAY = "2026-10-14", TOMORROW = "2026-10-15";
const calendar = { events:[event("Soccer", TODAY, "17:00", { durationMinutes:90 }), event("Dentist", TODAY, "09:00"), event("Lab report", TODAY, "21:00", { type:"deadline" }), event("Spirit day", TODAY, ""), event("Chemistry test", TOMORROW, "10:00", { type:"test" })] };
const tasks = [task("Read"), task("Essay", { dueDate:"2026-10-16", estimatedMinutes:120 }), task("Worksheet", { dueDate:TODAY, dueTime:"20:00", estimatedMinutes:40 }), task("Library book", { dueDate:"2026-10-10", estimatedMinutes:10 }), task("Old", { status:"completed" })];
const minutes = text => { const [, hour, minute, half] = /(\d+):(\d+)\s*([AP]M)?/.exec(text); return (Number(hour) % 12 + (half === "PM" ? 12 : 0)) * 60 + Number(minute); };
const range = row => { const [from, to = from] = row.time.split(" - "), half = /[AP]M/.exec(to)[0]; return [minutes(/M/.test(from) ? from : `${from} ${half}`), minutes(to)]; };
let day = buildDayPlan({ tasks, calendar, now:at(16, 2) });
const work = day.plan.filter(row => row.kind === "task");
same([...new Set(work.map(row => row.title))], ["Library book", "Worksheet", "Study for Chemistry test", "Essay"], "late work first, then what is due today, then what is soon");
assert(/^Late/.test(work[0].note) && /^Due today at 8/.test(work[1].note) && day.plan.some(row => row.title === "Soccer" && /5:00/.test(row.time) && /6:30/.test(row.time)), "real due dates and real event times are shown");
assert(!day.plan.some(row => row.title === "Dentist") && day.allDay.includes("Spirit day"), "what is over is left out and an all-day event is named");
assert(!/water|phone|blocker|concrete/i.test(JSON.stringify(day)), "no filler");
for (const row of work) {
  const [from, to] = range(row);
  assert(from >= 16 * 60 + 2 && to <= 22 * 60, `work stays between now and 10 PM: ${row.time}`);
  assert(to <= 17 * 60 || from >= 18 * 60 + 30, `work is not put on top of an event: ${row.time}`);
}
assert(work.every((row, index) => !index || range(row)[0] >= range(work[index - 1])[1]), "blocks do not overlap");
assert(day.waiting.includes("Read") && day.actions[0].prompt === "start focus Library book", "what does not fit is named, and the first button starts the first task");
day = buildDayPlan({ tasks, calendar, now:at(21, 45) });
assert(day.date === TOMORROW && day.title === "Plan for tomorrow" && /late/i.test(day.reason) && range(day.plan[0])[0] === 8 * 60 && !day.actions.some(item => /Start/.test(item.label)), "late at night it plans the next morning");
day = buildDayPlan({ tasks, calendar, now:at(1, 10) });
assert(day.date === TODAY && range(day.plan[0])[0] === 8 * 60, "after midnight the morning is still today");
assert(buildDayPlan({ tasks, now:at(16), tomorrow:true }).date === TOMORROW, "tomorrow can be asked for");
day = buildDayPlan({ now:at(16) });
assert(!day.plan.length && /no tasks/.test(day.reason) && day.actions[0].label === "Add a task", "with nothing to do it says so instead of inventing work");
assert(!buildDayPlan({ tasks:[task("Study chemistry")], calendar, now:at(16) }).plan.some(row => /^Study for/.test(row.title)), "a test that already has a task is not planned twice");

const router = new AATARouter();
const kind = text => router.route(text, { webMode:false, activeWidgets:[], activeFiles:[], tasks:[] }).action?.kind;
for (const text of ["plan my day", "Plan my day!", "can you plan my day please", "plan today", "make a plan for today", "plan tomorrow", "schedule my day", "help me plan out my day"]) assert(kind(text) === "strict_day_plan", `"${text}" does the same as the button, got ${kind(text)}`);
for (const text of ["plan my essay", "plan my week", "plan my day trip essay", "plan my day then explain mitosis", "plan my birthday", "make a plan for my history essay"]) assert(kind(text) !== "strict_day_plan", `"${text}" is not the day plan`);

// ---- Formula: plain typing in the preview
for (const [typed, wanted] of [
  ["x^2/4 + sqrt(x)", "\\frac{x^{2}}{4} + \\sqrt{x}"], ["(a+b)/(2c)", "\\frac{a+b}{2c}"], ["1/2x", "\\frac{1}{2}x"], ["x^10", "x^{10}"], ["2x/3", "\\frac{2x}{3}"],
  ["\\frac{1}{2}/3", "\\frac{1}{2}/3"], ["distance / time", "\\frac{\\text{distance}}{\\text{time}}"], ["sqrt(", "\\text{sqrt}("]
]) same(plainToLatex(typed), wanted, `"${typed}" in the preview`);
assert(/\\pm/.test(plainToLatex("-b +- 1")) && /\\le/.test(plainToLatex("x <= 2")) && /\\pi/.test(plainToLatex("pi r^2")), "signs a keyboard does not have");

// ---- Graph: the usual rules, and a message when it cannot draw
for (const [text, x, wanted] of [["-x^2", 2, -4], ["y = -x^2", 3, -9], ["3-x^2", 2, -1], ["2^-x", 1, 0.5], ["2^3^2", 0, 512], ["|x|", -3, 3], ["||x|-2|", -1, 1], ["2|x|", -3, 6], ["|x-1|/2", 5, 2], ["2x+1", 2, 5], ["(x+1)(x-1)", 3, 8], ["ln(x)", 1, 0], ["sin(x)^2", 1, Math.sin(1) ** 2], ["x\u00b2", 3, 9]]) {
  const value = safeGraphEval(text, x);
  assert(value !== null && Math.abs(value - wanted) < 1e-9, `${text} at ${x} is ${wanted}, got ${value}`);
}
for (const text of ["alert(1)", "x+", "(x", "x;x", "constructor", "1/0"]) assert(safeGraphEval(text, 1) === null, `${text} gives nothing`);
const row = text => validateWidgetContent("graph_widget", { expressions:[{ text }] }).content.expressions[0];
assert(!row("-x^2").error && !row("|x|").error && !row("sqrt(x-5)").error, "these can be drawn, also when they have no value at x = 1");
assert(row("foo(x)")?.text === "foo(x)" && row("foo(x)").error, "an equation AATA cannot draw stays in its box with a message");
assert(latexToGraphExpression("y=\\left|x\\right|") === "|x|" && /=/.test(latexToGraphExpression("x^2 + y^2 = 1")), "a circle is not drawn as a flat line");

console.log("AATA study tools tests passed.");
