// Telling AATA about tasks, notes and memory in ordinary words, and which questions use Wikipedia.
// The same cases run through the backend router in test_router_parity.py.
import { core } from "./module_specifiers.js";

const { AATARouter } = core;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const state = {
  webMode: false, agentMode: "automatic", recentMessages: [],
  tasks: [{ id: "t1", title: "History essay", status: "active" }, { id: "t2", title: "Read chapter 4", status: "active" }, { id: "t3", title: "Bio lab", status: "completed" }]
};
const router = new AATARouter(() => state);
const route = text => router.route(text);

for (const [text, kind, check] of [
  ["my tasks are math homework, read chapter 5 and email coach", "tasks_add", a => a.text === "math homework, read chapter 5 and email coach"],
  ["My tasks for today are laundry, dishes", "tasks_add", a => a.when === "today"],
  ["add these tasks:\nlaundry\ndishes", "tasks_add", a => a.text.includes("\n")],
  ["history essay is done", "task_done", a => a.text === "history essay"],
  ["mark history essay as done", "task_done", a => a.text === "history essay"],
  ["mark bio lab not done", "task_reopen", a => a.text === "bio lab"],
  ["reopen bio lab", "task_reopen"],
  ["rename history essay to World War essay", "task_rename", a => a.target === "history essay" && a.text === "World War essay"],
  ["make the history essay high priority", "task_priority", a => a.priority === "high" && a.text === "history essay"],
  ["set priority of history essay to low", "task_priority", a => a.priority === "low"],
  ["delete history essay", "task_delete"],
  ["remove read chapter 4 from my list", "task_delete", a => a.text === "read chapter 4"],
  ["history essay is due friday", "calendar_move", a => a.target === "history essay" && a.when === "friday"],
  ["my chem worksheet is due monday", "task_add", a => a.text === "chem worksheet due monday"],
  ["essay due Friday", "task_add"],
  ["i have a chem test friday", "calendar_add"],
  ["what are my tasks", "tasks_open"],
  ["what do i have to do today", "agenda_day", a => a.when === "today"],
  ["clear finished tasks", "tasks_clear_completed"],
  ["take a note: buy glue", "memory_note", a => a.text === "buy glue"],
  ["forget that i like tea", "memory_delete", a => a.text === "i like tea"],
  ["week view", "calendar_open", a => a.view === "week"]
]) {
  const { action } = route(text);
  assert(action?.kind === kind, `"${text}" should be ${kind}, got ${action?.kind}`);
  assert(!check || check(action), `"${text}" has the wrong details: ${JSON.stringify(action)}`);
}

// Words that sound like a task but are not about one on the list.
for (const text of ["dinner is done", "is history essay done?", "write a note to my teacher", "forget it", "make dinner important", "when is my essay due", "drop the bass"]) {
  assert(!/^(?:tasks?_(?!open)|memory_)/.test(route(text).action?.kind || ""), `"${text}" must not change anything, got ${route(text).action?.kind}`);
}

// What students really type. Each of these once went to a small model, which then made something up.
for (const [text, kind, detail] of [
  [ "what do i have left to do", "tasks_open" ],
  [ "what homework do i have", "tasks_open" ],
  [ "do i have any homework", "tasks_open" ],
  [ "what's on my list", "tasks_open" ],
  [ "what else do i have to do", "tasks_open" ],
  [ "tasks for today", "agenda_day", "today" ],
  [ "tasks this week", "agenda_day", "this week" ],
  [ "what homework do i have for tomorrow", "agenda_day", "tomorrow" ],
  [ "homework due friday", "agenda_day", "friday" ],
  [ "push the history essay back a day", "calendar_move", "1 day later" ],
  [ "push back history essay by 2 weeks", "calendar_move", "2 weeks later" ],
  [ "move the history essay up a day", "calendar_move", "1 day earlier" ],
  [ "postpone the history essay to monday", "calendar_move", "monday" ],
  [ "push the history essay back a week", "calendar_move", "1 week later" ],
  [ "push back my history essay", "calendar_move", "" ],
  [ "cross off history essay", "task_done" ],
  [ "cross off the english paper", "task_done" ],
  [ "check off history essay from my list", "task_done" ],
  [ "undo", "undo_last" ],
  [ "undo that", "undo_last" ],
  [ "Undo the last change", "undo_last" ],
  [ "actually i haven't finished the bio lab", "task_reopen" ],
  [ "i\u2019m not done with the bio lab", "task_reopen" ],
  [ "actually, I didn\u2019t finish bio lab yet", "task_reopen" ],
  [ "add clean room to my list", "task_add", "clean room" ],
  [ "add milk and eggs to my list", "tasks_add", "milk and eggs" ],
  [ "add physics worksheet due tomorrow to my tasks", "task_add", "physics worksheet due tomorrow" ],
  [ "delete all my tasks", "tasks_clear_all" ],
  [ "clear my list", "tasks_clear_all" ],
  [ "remove everything from my to-do list", "tasks_clear_all" ],
  [ "delete the geography essay", "task_delete" ],
  [ "delete bio lab report", "task_delete" ],
  [ "rename chapter 9 to read chapter 5", "task_rename" ],
  [ "i have a spanish quiz on monday", "calendar_add", "spanish quiz on monday" ],
  [ "I've got a chem midterm tomorrow", "calendar_add", "chem midterm tomorrow" ],
  [ "my spanish quiz is on monday", "calendar_add", "spanish quiz monday" ],
  [ "we have a quiz about cells friday", "calendar_add" ],
  [ "i need to study for my spanish quiz on monday", "tasks_add", "study for my spanish quiz on monday" ],
  [ "i have to finish the lab by friday and email my coach", "tasks_add" ],
  [ "my homework is math and physics", "tasks_add", "math and physics" ],
  [ "my homework is: hard stuff", "tasks_add", "hard stuff" ],
  [ "tasks: a, b", "tasks_add", "a, b" ],
  [ "make a note: buy glue", "memory_note" ],
  [ "write a note to self: buy glue", "memory_note" ]
]) {
  const { action } = route(text);
  assert(action?.kind === kind, `"${text}" should be ${kind}, got ${action?.kind}`);
  assert(detail === undefined || (action.when ?? "") === detail || action.text === detail, `"${text}" has the wrong details: ${JSON.stringify(action)}`);
}
// Talk about work, maths and writing is not a change to the list, the calendar or memory.
for (const text of ["my homework is hard", "my homework is boring, can we do something else", "my tasks are overwhelming", "I need to complete the square for x^2+6x+5", "complete the square for x^2+6x+5", "i need to write an equation for y = 2x", "finish this sentence: the cat", "write a note for my mom about being late to school", "write a note thanking my coach", "make a note card set about biology", "make a note thanking my coach", "delete the last word in my essay", "remove the comma from this sentence", "delete the essay file", "rename the variable x to count", "quiz me on friday's chapter", "i have a final question about friday", "i have a quiz on monday, can you help me study", "what is a quiz", "do i need to study for my quiz?", "i need to study for my test but i'm tired", "add 5 to my list", "undo button in word", "my essay is about undoing"]) assert(!/^(?:tasks?_|memory_|calendar_|undo)/.test(route(text).action?.kind || ""), `"${text}" must be answered, not acted on, got ${route(text).action?.kind}`);

const facts = ["who invented the telephone", "what is photosynthesis", "capital of mongolia", "What\u2019s the capital of Mongolia?", "why is the sky blue", "tell me about the French Revolution", "is a whale a fish?", "define osmosis", "can you tell me who wrote hamlet", "how tall is mount everest", "what causes rain",
  "what was the us role in ww2", "what caused the us civil war", "how does the us government work", "who is the father of modern physics", "what is the area of france", "how many bones are in the body"];
const others = [
  "what's my name", "who am i", "how do i study better", "what is the best way to feel better", // about the student
  "write me a poem about rain", "tell me a joke", "translate hello to spanish", // writing
  "what is 2+2", "solve x^2=4", "what is 15% of 80", "how many feet in a mile", // maths
  "what is recursion in python", "write a python function", // code
  "what are my tasks", "what's due today", "when is my essay due", // tasks and calendar
  "hello", "thanks", "how are you", "what does it mean", "why is that", "who is he", // chat
  "is mia pregnant", "why is jake ignoring emma", "is jake mad at emma", "why is dad angry", "what did mr keller say in class", "is my brother home", "tell me a story about a dragon", "tell me a short story", "what is seven times eight", "what is x if 2x is 10", "what is the slope of a line through (1,2) and (3,4)", "what is the factorial of 5", "what is a for loop", "what is a variable", "how is jake doing", // people the student knows, stories, maths and code
  "@sage who was napoleon", "how much is a macbook", "latest news"
];
const sent = [];
for (const text of facts) {
  state.webMode = false;
  sent.push([text, route(text).toolMode || "none"]);
  state.webMode = true;
  const found = route(text);
  assert(found.type === "web.factual" && found.toolMode === "web_search", `"${text}" should use Wikipedia with Web on, got ${found.type}`);
}
assert(sent.every(([, tool]) => tool === "none"), `with Web off nothing is looked up: ${JSON.stringify(sent)}`);
for (const text of others) assert(route(text).type !== "web.factual", `"${text}" must not be looked up by itself`);
assert(route("look up photosynthesis").type !== "web.factual" && route("look up photosynthesis").toolMode === "web_search", "asking for a lookup still works as before");

// Said to AATA, "I have to" is work for the list. Asking for help with it is not.
state.webMode = false;
for (const [text, wanted] of [
  ["I need to finish the geography map and email my coach", "finish the geography map and email my coach"], ["i have to do my bio lab", "do my bio lab"], ["we have to call grandma", "call grandma"]
]) assert(route(text).action?.kind === "tasks_add" && route(text).action.text === wanted, `"${text}" should be added as tasks`);
for (const text of ["i need to write an essay about macbeth, can you help", "i need to get better at math", "do i need to print my essay?", "i have to write a better intro", "i need to read this faster"])
  assert(!/^tasks?_/.test(route(text).action?.kind || ""), `"${text}" is not a task to add`);
assert(route("add robotics club every monday at 3:30pm").action.kind === "calendar_recurrence" && route("add robotics club every monday at 3:30pm").action.text === "robotics club every monday at 3:30pm", "'every' repeats, also after 'add'");
assert(route("what do i have every monday").action?.kind !== "calendar_recurrence", "a question never adds a routine");
assert(route("english presentation due dec 29").action.kind === "task_add", "short month names are dates");

// Memory goes with a question about the student, and not with one about the world.
assert(route("what is my locker number").contextFlags.includeMemory && !route("what is osmosis").contextFlags.includeMemory, "only questions about the student bring memory along");

console.log("Task talk tests passed.");
