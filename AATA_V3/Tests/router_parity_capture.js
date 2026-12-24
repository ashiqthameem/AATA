// Capture every routing decision the JS router makes across the existing JS suites, and
// print them as JSON for test_router_parity.py to replay through App/aata_router.py.
//
// The backend router must reproduce today's JS decisions on
// every input the suites exercise, plus fresh phrasings no router was tuned on. The suites
// are imported for their inputs and states; their own assertions still run (and must pass)
// but their console output is muted so stdout carries only the JSON.
//
// Each case is recorded at the outermost route() call: input, opts, a clone of the state the
// router read, and Date.now() at that moment (lastRouteContext freshness depends on it).
// The decision is then recomputed with Date.now frozen to that value, so the replay is
// deterministic.

import { core } from "./module_specifiers.js";
import { MESSY, QUESTIONS, COMMANDS } from "./homework_sentences.js";

const { AATARouter } = core;
// test_adversarial.js imports AATA_Core.js without the ?v= query, which Node loads as a
// separate module instance with its own AATARouter class. Both have to be captured.
const unversioned = await import("../App/AATA_Core.js");
const ROUTER_CLASSES = [...new Set([AATARouter, unversioned.AATARouter])];
const originalRoutes = new Map(ROUTER_CLASSES.map(cls => [cls, cls.prototype.route]));
const captured = [];
let depth = 0;

function clone(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

for (const cls of ROUTER_CLASSES) {
  const originalRoute = originalRoutes.get(cls);
  cls.prototype.route = function captureRoute(value, opts = {}) {
    if (depth === 0) {
      captured.push({ input: value, opts: clone(opts) || {}, state: clone(this.getState?.() || {}), now: Date.now(), source: currentSource });
    }
    depth += 1;
    try {
      return originalRoute.call(this, value, opts);
    } finally {
      depth -= 1;
    }
  };
}

// Phrasings written for the 2026-11-01 router probe, none tuned on. Kept here so parity
// covers the inputs the design measured, mistakes included.
const PROBES = [
  "remind me to call the dentist tomorrow", "i need to email my teacher about the essay",
  "what's on my plate today", "what do i have tomorrow", "anything due this week",
  "add buy milk to my list", "put chem lab on friday at 3", "move my calc test to thursday",
  "i finished the reading", "cancel my 4pm", "set a timer for 10", "10 min",
  "focus", "lets lock in", "i want to work on my essay for an hour", "take a break",
  "how long until my next class", "is tomorrow an a day", "what's the weather",
  "will it rain later", "what is photosynthesis", "why is the sky blue",
  "explain recursion like im five", "write a python script that renames files",
  "find me papers on sleep and memory", "latest news", "how am i doing",
  "what should i do next", "plan my week", "i'm behind on everything",
  "calc", "ap physics", "help", "essay", "notes", "tomorrow", "the thing from before",
  "do that again", "what did i say about my goals", "remember that i prefer mornings",
  "forget that", "delete everything", "open the graph", "graph y = x^2",
  "how many days until winter break", "summarize my day", "what's 15% of 80",
  "convert 5 km to miles", "who won the game last night", "turn off the lights",
  "play some music", "switch to my headphones", "switch to airpods", "send this to scholar", "open google scholar", "resume spotify", "stop the music", "start an essay about spotify",
  "change output device to airpods", "use my airpods pro please", "switch audio", "change speakers for the assembly to friday", "change the speakers section of my essay",
  "send this to scholar please", "hand this off to scholar", "send my notes to scholar app", "continue my paper on the rhodes scholar", "send me a study plan to become an ap scholar",
  "show my tasks", "clear chat",
  "i'm tired", "ugh", "ok", "thanks", "never mind", "what can you do",
  // Regex-semantics edge cases: JS and Python disagree on these unless the port is careful.
  "set a timer for 5 minutes\n", "what is photosynthesis", "﻿open calendar", "graph y = x^2 ",
  "OPEN CALENDAR", "remind me in 0 minutes to stretch", "open calendar and minimize tasks",
  "/cal add test friday", "/web latest news", "/research hash tables", "/unknowncmd x",
  "@sage plan my week", "@vera what is 2+2", "@peer compare rust and go", "@both compare rust and go", "hey aata, open tasks",
  "Find me a research paper on DHT", "find papers on DHT routing protocol",
  // Rules no suite reached when parity was first measured (2026-11-04).
  "use vera", "sage mode", "auto mode", "peer review mode", "standby", "settings", "toggle web",
  "show inputs", "open study workspace", "review my essay draft", "fill the google form in this tab",
  "solve the question on my active browser tab", "read this page", "review my ap research paper in google docs", "please fill out this form",
  "close this tab", "explain the event loop in the browser", "add review my google doc to my tasks", "/workspace", "/observe",
  "open analytics graphs", "verify this claim: water boils at 90C", "comparison matrix for cats vs dogs",
  "upload pdf", "what do you know about me", "remind me", "save that", "add this", "graph this",
  "focus on calc", "focus on history", "pause focus", "resume focus", "end focus", "status",
  // Names of tools and cards typed as they are written, plans for the day, and fractions (2026-12-23).
  "timer", "set a timer", "start a timer", "focus timer", "start focus timer", "compare two things", "check a claim", "save chat as a file", "save this chat", "export my chat", "save this chat idea",
  "check in", "a check-in", "open charts", "charts", "Top priority", "study sprint", "study sprint plan", "focus session with tasks", "memories to approve", "study overview",
  "app numbers", "show me the command log", "formula", "please open the formula", "formula for density", "close all cards", "close the cards", "collapse all my cards", "reopen all cards", "bring back the cards",
  "plan my day pls", "i have to plan my day", "i gotta plan my day tomorrow", "i should plan my week", "remind me to plan my day tomorrow",
  "can u remind me to study bio tonight", "can u add math hw due tmrw?", "can you add chem test friday", "can you add chem test friday?", "could you put my essay on the calendar for monday", "can u delete the bio essay", "can you mark bio essay as done?", "can you move the bio essay to friday", "can you add 2 and 3", "can you add fractions with different denominators", "can you add more detail to my essay", "can you move the comma in this sentence", "can you mark my essay", "can you remove the background", "can you put this in simpler words", "can you cancel the x in 2x/x", "can you add some examples", "could you push back on my argument", "can you rename this variable", "can you schedule a study plan for this week", "will you add the test on friday?", "put my essay on the calendar for monday", "put dentist on my calendar friday at 4pm", "can you cancel my dentist appointment",
  "dentist today at 4pm", "party saturday at 7", "band concert dec 30 7pm", "haircut friday", "dinner with grandma tomorrow at 6", "my flight was yesterday at 5pm", "good movies tomorrow", "big news today at 5pm", "soccer friday at 5", "trip friday",
  "yes", "yep", "read hamlet by jan 10", "read hamlet by jan 10 dont forget", "print the permission slip by friday, don't forget!", "read a poem by robert frost", "essay due friday dont forget", "watch out for the bus by 5",
  "homework: math worksheet, read ch 4, essay", "hw tonight: spanish vocab, lab report", "homework: solve 2x+3=7, then find y", "my assignments:\nessay\nlab report", "homework: essay",
  "what is 1/2 of 10", "simplify 12/8", "25/5", "what is 25/5", "9/11", "essay about 9/11", "3/4 cup", "y = 20/5 x", "start 50/10 for 3 rounds",
  "what matters right now", "be strict with me", "make this impossible to fail", "bro im cooked",
  "not what i meant", "general studies", "minimize all widgets", "restore widgets", "move tasks to the left",
  "resize widgets compact", "pin calendar", "unpin calendar", "move calendar up", "focus calendar",
  "close it", "minimize it", "restore it", "pin it", "unpin it", "move it to the left", "make it bigger",
  "shift it down", "select it", "stop it", "resume it", "cancel it", "reset timer", "next month",
  "reschedule my dentist appointment to friday", "cancel my orthodontist appointment", "i finished the calc worksheet",
  "take a 15 minute break", "break for 1 hour", "what's on my schedule for next monday", "when is the next b day",
  "is 10/14 an a day", "next question", "quiz me", "help me study", "teach me this", "continue",
  "summarize page 3 of the pdf", "what does the document say about mitosis", "pages 2-5 quiz me",
  "i keep getting derivatives wrong", "show my mastery", "what is a derivative", "SAT test dates 2027",
  "free AP calc practice", "start pomodoro 50/10 for 3 rounds", "timer 1:30", "2 minutes and 30 seconds",
  "1 and a half hours", "an hour and a half timer", "half an hour", "1 hour 15 minutes",
  "every monday gym at 6pm", "exam on friday", "/stop timer", "/endfocus focus", "/memory inbox",
  "/remember i like tea", "/file", "/globe tokyo", "/graphs", "/claim the earth is flat", "/compare a vs b",
  "/lockin calc", "/checkin", "/route audit", "/diagnostics", "/sci", "/stats", "/workspace essay",
  "/export", "/clear all", "/layout wide", "/tasks", "/tasks buy milk", "/done buy milk", "/focus calc",
  "/timer", "/pomo", "/event party saturday", "/deadline essay monday", "/cal today", "/cal",
  "read https://example.com and summarize it", "look up https://en.wikipedia.org/wiki/Mercury_(planet)", "/web https://en.wikipedia.org/wiki/Mercury_(planet)", "search https://example.com", "weather in chicago tomorrow", "bitcoin price now",
  "turn on bluetooth", "set brightness to 50", "move the app window left", "rm -rf my documents",
  "delete memory about tea", "archive memory x", "clear completed", "delete the calc task",
  "mark calc homework done", "check off laundry item", "put laundry on my list", "i need to finish the lab by friday",
  "analytics graphs", "input history",
  // Tasks, notes and memory in the student's own words.
  "my tasks are math worksheet, read chapter 5 and email coach", "My tasks for today are laundry; dishes", "add these tasks: laundry\nfeed the cat\r\nread",
  "rename Calc homework to Calc packet", "rename \"Calc homework\" to 'Calc packet'", "change calc homework to calc packet", "change calc homework to friday",
  "make the calc homework high priority", "set priority of calc homework to low", "mark calc homework as urgent", "make dinner important",
  "mark calc homework not done", "mark calc homework as done", "calc homework is done", "dinner is done", "is calc homework done?", "check calc homework off", "undo calc homework",
  "i didn't finish old essay", "reopen old essay", "delete calc homework", "drop calc homework", "remove calc homework from my list", "delete the calc test",
  "I need to finish the geography map and email my coach", "we have to call grandma", "i need to write an essay, can you help", "ok i gotta clean my room", "add robotics club every monday at 3:30pm", "what do i have every monday", "practice every tuesday at 5", "english presentation due dec 29", "add tasks: a, b and c",
  "what are my tasks", "what's my homework", "what do i have to do", "what do i have to do today", "clear finished tasks", "week view", "open month view",
  "take a note: buy glue", "take a note to self: buy glue", "write a note to my teacher", "note: locker 214", "jot this down: x = 4",
  "forget that i like tea", "forget it", "forget everything", "forget about my locker", "update my memory",
  "calc homework is due friday", "my bio lab is due monday", "i have math homework due tomorrow", "essay due friday at 5pm", "add bio essay due 10/14", "chem test due friday",
  "remind me the essay is due friday", "what is due friday", "i have a chem test friday", "move the due date of calc homework to monday", "due to rain we stay in friday",
  "what do i have left to do", "what homework do i have", "do i have any homework", "what's on my list", "what else do i have to do", "tasks for today",
  "tasks this week", "what homework do i have for tomorrow", "homework due friday", "push the calc homework back a day", "push back calc homework by 2 weeks", "move the calc homework up a day",
  "postpone the calc homework to monday", "push the calc homework back a week", "push back my calc homework", "cross off calc homework", "cross off the english paper", "check off calc homework from my list",
  "undo", "undo that", "Undo the last change", "actually i haven't finished the old essay", "i\u2019m not done with the old essay", "actually, I didn\u2019t finish old essay yet",
  "add clean room to my list", "add milk and eggs to my list", "add physics worksheet due tomorrow to my tasks", "delete all my tasks", "clear my list", "remove everything from my to-do list",
  "delete the geography essay", "delete old essay report", "rename chapter 9 to read chapter 5", "i have a spanish quiz on monday", "I've got a chem midterm tomorrow", "my spanish quiz is on monday",
  "we have a quiz about cells friday", "i need to study for my spanish quiz on monday", "i have to finish the lab by friday and email my coach", "my homework is math and physics", "my homework is: hard stuff", "tasks: a, b",
  "make a note: buy glue", "write a note to self: buy glue", "my homework is hard", "my homework is boring, can we do something else", "my tasks are overwhelming", "my homework is due",
  "I need to complete the square for x^2+6x+5", "complete the square for x^2+6x+5", "i need to write an equation for y = 2x", "finish this sentence: the cat", "write a note for my mom about being late to school", "write a note thanking my coach",
  "make a note card set about biology", "make a note thanking my coach", "delete the last word in my essay", "remove the comma from this sentence", "delete the essay file", "rename the variable x to count",
  "quiz me on friday's chapter", "i have a final question about friday", "i have a quiz on monday, can you help me study", "what is a quiz", "do i need to study for my quiz?", "i need to study for my test but i'm tired",
  "add 5 to my list", "undo button in word", "my essay is about undoing", "is mia pregnant", "why is jake ignoring emma", "is jake mad at emma",
  "why is dad angry", "what did mr keller say in class", "is my brother home", "tell me a story about a dragon", "tell me a short story", "what is seven times eight",
  "what is x if 2x is 10", "what is the slope of a line through (1,2) and (3,4)", "what is the factorial of 5", "what is a for loop", "what is a variable", "how is jake doing",
  "what was the us role in ww2", "who is the us president", "tell the us apart", "push calc homework back 3 days", "delay it by a day", "move calc homework 2 days earlier",
  "my final is friday at 9am", "my homework is\nmath\nread", "i have quizzes monday and tuesday", "what haven't i done yet", "clear the list", "clear calc homework",
  // Ordinary questions, which use Wikipedia only while Web is on.
  "who invented the telephone", "what\u2019s the capital of Mongolia?", "capital of mongolia", "where is mongolia", "how tall is mount everest", "define osmosis", "explain photosynthesis",
  "can you tell me who wrote hamlet", "tell me about the french revolution", "is a whale a fish?", "what causes rain", "write me a poem about rain", "tell me a joke",
  "what is recursion in python", "how do i study better", "how are you", "who am i", "what does it mean", "why is that", "who is he", "what is 7 \u00d7 8", "solve x^2=4", "how to boil an egg",
  // A topic with Web on, a file with a wish for how the answer should look, and things the AI should write.
  "hoover dam history", "hedy lamarr", "the dust bowl", "my essay", "good morning", "2x+3=7", "summarize this pdf in 3 bullets", "summarize the file in simple words", "explain this file in simple words",
  "summarize this pdf", "explain it simpler", "make me a study guide for the american revolution", "find me a study guide for the american revolution", "make me practice questions about mitosis", "quiz me on this pdf in simple words",
  // The timer, the weather in wrong spellings, and lengths of work.
  "resume my timer", "continue my timer", "unpause my timer", "unpause the timer", "restart my timer", "reset my timer", "resume my focus", "resume my pomodoro", "start my timer", "resume my essay", "restart my computer",
  "history essay due soon, takes 40 min", "i've got a bio lab due soon and it takes 45 min", "my lab report is due soon (2 hours)", "history essay, takes 40 min, due soon", "essay due soon but it takes 2 hours", "math packet due soon ~20 min", "is the essay due soon, 40 min?", "I\u2019ve got an essay due soon, it\u2019ll take 2 hrs", "it's due monday, takes 30 min",
  "how long is left on my timer", "How much time do I have left?", "hows much time left on the timer", "is my timer still running", "when does my focus end", "when does my focus session end", "what time does my timer end", "how many minutes are left", "time left on my timer", "how long until my timer goes off", "is there a timer running", "do i have a timer running", "how much longer on the timer", "is my timer paused", "are any timers running", "how long's left on my tiemr", "hey aata how much time is left on the focus timer pls", "did my timer end", "how long is my timer", "how much time is remaining on my pomodoro", "is the timer done yet", "whats left on my timer", "can you tell me how long is left on my timer", "check my timer",
  "how long is left until winter break", "how much time is left in the period", "how much time do i have left on my test", "how do i stop my timer", "how long should i focus", "is focus important", "when does school end", "how much time is left in the quarter", "when is my break", "how long is my break", "what is a timer", "how much time should i study", "set a timer for 5 minutes", "how long until i go home", "when does the war end", "how long do i have to finish my essay", "why is my timer not going off", "how much time do i have left today", "how long is a focus session", "is the study session at 5",
  "whats the wether in chicago", "whats the weathr in chicago", "wheather in dallas tomorrow", "wether today", "chicago wether", "new york wether tomorrow", "hows the whether today", "how is whether in austin", "what will the wether be like tomorrow", "whats the temprature outside", "forcast for tomorrow", "whether forecast for chicago", "show me the wether", "check wether in boston", "will the whether be good tomorrow", "whether in paris",
  "tell me whether chicago is a state capital", "i dont know whether to study today", "idk wether to study or sleep", "whether in chicago or new york people eat more pizza", "explain whether the sun is a star", "is it clear whether in 1800 people voted", "whether today is a holiday", "not sure whether today", "what is a wether", "does the wether eat grass", "i wonder whether in japan they do this", "what does whether mean", "how is whether used in a sentence", "the question is whether at home we can do it", "essay about whether kids read",
  "essay due friday (takes about 2 hours)", "worksheet for monday, i think it should take me 40 min", "lab report for friday - 1h30m", "study bio for 45 minutes tomorrow", "essay for monday, why does it take 2 hours", "remember that i am allergic to peanuts and my biology teacher is ms rivera",
  "@sage who was napoleon", "what is the ap csa exam", "how much is a macbook", "translate hello to spanish", "teach me photosynthesis",
  // Lengths in many wordings, names that start like a command, cycles, heat and weak topics.
  "what is the water cycle?", "Explain the water cycle in four long paragraphs", "what does the calvin cycle use?", "krebs cycle",
  "the cell cycle", "life cycle of a frog", "rock cycle notes", "draw the carbon cycle",
  "how many atp do 2 cycles make", "explain the 3 rounds of the draft", "nitrogen cycle worksheet due friday", "quiz me on the krebs cycle",
  "compare round 1 and round 2 of the war", "start 4 cycles", "start a focus cycle", "start a round",
  "4 rounds", "4 cycles", "do 3 rounds of 25 minutes", "25/5 for 4 rounds",
  "25 minutes focus 5 minutes break 3 rounds", "start 4 rounds of studying", "start pomodoro for 3 rounds", "give me 2 rounds",
  "let's do 3 more rounds", "write 3 rounds of debate questions", "menstrual cycle phases", "bike cycles",
  "boxing 12 rounds", "lab due friday and mark twain essay due monday", "bio lab due friday, mark antony speech due monday", "math worksheet due friday and drop tower lab due monday",
  "essay due friday and push pull factors worksheet due monday", "lab due friday and change over time essay due monday", "lab due friday and shift work report due monday", "push and pull factors worksheet due friday",
  "change and continuity essay due friday", "mark twain essay due friday", "drop tower lab due monday", "history test next tuesday and move the thing",
  "history test next tuesday and move math test to friday", "history test next tuesday and mark the lab as done", "history test next tuesday and drop the essay due friday", "history test next tuesday and delete my lab due friday",
  "history test next tuesday and change the essay", "history test next tuesday and move it", "history test next tuesday and mark lab report done", "history test friday and push math worksheet due monday",
  "essay due friday and push the lab due monday back to tuesday", "push the lab and history test friday", "what is the tempature of the sun", "temperature of the sun",
  "temprature of boiling water", "what temperature does water boil at", "how hot is the sun", "how does temperature affect enzyme activity",
  "what is the temperature in space", "temperature on mars", "what is the temperature", "temperature",
  "temperature in chicago", "temperature in chicago today", "what's the temperature in new york", "temperature tomorrow",
  "water temperature in miami", "what is absolute zero temperature", "what is temperature", "temperature and pressure relationship",
  "is it cold in boston", "weather in mars pa", "review my weak topics", "start review",
  "what are my weak topics", "whats my weakest subject", "what should i review", "what am i bad at",
  "quiz me on my weak spots", "practice my weak areas", "can you review my weak topics with me", "review my essay",
  "review this", "start review of chapter 4", "i need to review", "what topics should i review for the bio test",
  "go over my notes", "my weak topics", "essay due friday, i need 2 hours", "essay due friday, itll take 2 hours",
  "bio lab due friday and i need 3 hours for it", "essay due friday, i think i need 2 hours", "essay due friday, i'll need 2 hours", "essay due friday, i'm gonna need like 3 hours",
  "essay due friday, we need 2 hours", "essay due friday, that'll take 2 hours", "essay due friday, it's supposed to take 2 hours", "essay due friday, normally takes 2 hours",
  "essay due friday, still need 2 hours", "essay due friday, they take 2 hours", "math worksheet due friday. i need about 40 min", "essay due friday, takes 2 hours and 30",
  "essay due friday, takes 2 hours", "2 hour lab due tomorrow", "45 minute math worksheet tomorrow", "30 minute worksheet due friday",
  "2 hour essay due friday", "45 min essay due friday", "20 minute presentation due friday", "essay on why sleep needs 8 hours due friday",
  "report on the flight that took 40 minutes due friday", "poster on how cookies take 12 minutes due monday", "chem lab where the reaction takes 20 minutes due friday", "physics problem: train takes 2 hours, due friday",
  "essay due friday", "essay due friday, takes 40 min", "movie night friday at 7, 2 hours", "essay due friday, it might take 2 hours",
  "essay due friday, probably takes 2 hours", "essay due friday i need 2 hours", "essay i need 2 hours due friday", "essay, i need 2 hours, due friday",
  "i need 2 hours for essay due friday", "i need 2 hours for my essay due friday", "essay due friday, my teacher said it takes 2 hours", "essay due friday, my teacher said it should take 2 hours",
  "essay due friday and its gonna take me like 2 hours", "essay due friday, will need at least 2 hours to do it", "essay due friday, i'll spend 2 hours on it", "essay due friday, i want to spend 2 hours on it",
  "essay due friday, i need 2 hours for the intro", "essay due friday, takes 2 hours but its hard", "essay due friday takes 2 hours and is hard", "the lab that takes 2 hours is due friday",
  "essay due next week, i need 2 hours", "essay due soon, i need 2 hours", "essay due friday at 5pm i need 2 hours", "essay due friday. it's a 2 hour thing",
  "essay due friday, need 90 min", "essay due friday, i can do it in 2 hours", "essay due friday, prob gonna need an hour and a half", "read chapter 5 takes 40 min due friday",
  "essay on hamlet takes 2 hours due friday", "essay on hamlet due friday, i need 2 hours", "essay on hamlet due friday, which should take 2 hours", "essay on a movie that is 3 hours long due friday",
  "report on a movie 3 hours long due friday", "poster on why it is 24 hours due friday", "essay on how to practice piano for 2 hours due friday", "essay about a train which takes 2 hours due friday",
  "essay on teens who need 9 hours due friday", "report on what happens if it takes 5 minutes due friday", "essay on the 2 hour flight due friday", "2-hour lab due friday",
  "90 minute reading due friday", "1.5 hour project due friday", "10 minute speech due friday", "20 min presentation due friday",
  "45 minute worksheet about the 2 hour war due friday", "two hour lab due friday", "math worksheet due friday, i will need 40 min, and essay due monday, i think 2 hours", "essay due friday, takes 2 hours, high priority",
  "finish my essay by friday, i'll need about 2 hours", "i have a lab due friday and it should take us 3 hours", "dentist friday at 3, it takes 1 hour", "soccer practice friday at 4, we need 2 hours",
  "bio lab due friday, we'll probably need two hours or so", "bio lab due friday, it usually takes me two and a half hours", "bio lab due friday - this will take 3 hrs", "bio lab due friday, those take 3 hrs",
  "bio lab due friday (i need 3 hrs)", "bio lab due friday, honestly it might take 3 hours", "bio lab due friday, it could take up to 3 hours", "bio lab due friday, it can't take more than 3 hours",
  "bio lab due friday, it won't take 3 hours", "essay due friday, ill need 2 hours", "essay due friday, im thinking 2 hours", "essay due friday, i have 2 hours for it",
  "essay due friday, i only have 2 hours", "essay due friday, plan 2 hours", "essay due friday, it'd take 2 hours", "essay due friday, i need 1 or 2 hours",
  "essay due friday, i need 1-2 hours", "essay due friday i think it'll take 2 hours", "essay due friday, 2 hours i think", "essay due friday, 2 hours",
  "essay due friday for 2 hours"
];

const PROBE_STATES = [
  { webMode: false, agentMode: "automatic", tasks: [], recentMessages: [] },
  { webMode: true, agentMode: "automatic", tasks: [], recentMessages: [], defaultWeatherLocation: "Springfield" },
  { webMode: true, agentMode: "automatic", tasks: [{ id: "t1", title: "Calc homework", status: "active" }], recentMessages: [] },
  {
    webMode: false, agentMode: "automatic", activeTimers: 1, tasks: [{ id: "t1", title: "Calc homework", status: "open" }, { id: "t2", title: "Old essay", status: "completed" }],
    recentMessages: [{ role: "assistant", content: "I suggest adding \"review chapter 4\". Try y = x^2 + 1.", ts: 1 }],
    widgetContext: { activeWidget: { id: "w1", type: "tasks", title: "Tasks" }, widgets: [{ id: "w1", type: "tasks" }, { id: "w2", type: "calendar" }] }
  },
  { webMode:false, agentMode:"automatic", tasks:[], recentMessages:[], activeFile:{ fileId:"f1", fileName:"depression.pdf", canTeach:true }, sciContext:{ activeFile:{ fileId:"f1", fileName:"depression.pdf", canTeach:true } } },
  { webMode:false, agentMode:"automatic", tasks:[], recentMessages:[], activeFile:{ fileId:"f1", fileName:"depression.pdf", canTeach:true }, sciContext:{ activeFile:{ fileId:"f1", fileName:"depression.pdf", canTeach:true } }, lastRouteContext:{ query:"why did banks fail", routeTarget:"SAGE_RESPONSE", category:"query.simple", type:"query.simple", sequence:2, createdAt:1 } }
];

let currentSource = "";
const realLog = console.log;
console.log = () => {};
try {
  for (const suite of ["test_behavior_corpus.js", "test_routing.js", "test_adversarial.js"]) {
    currentSource = suite;
    await import(`./${suite}`);
  }
  currentSource = "probe";
  // Homework in the student's own words, with an empty list, and with items to talk about.
  const work = { webMode:false, agentMode:"automatic", recentMessages:[], events:[{ id:"e1", title:"Bio lab test" }], tasks:[{ id:"t1", title:"Literature essay", status:"active" }, { id:"t2", title:"Math HW", status:"active" }, { id:"t3", title:"Bio lab", status:"completed" }] };
  for (const state of [{ webMode:false, agentMode:"automatic", tasks:[], recentMessages:[] }, work, { ...work, lastItems:["t2"] }, { ...work, activeTimers:1, webMode:true }]) {
    for (const input of [...Object.keys(MESSY), ...QUESTIONS, ...COMMANDS]) new AATARouter(() => state).route(input);
  }
  for (const state of PROBE_STATES) {
    for (const input of PROBES) {
      new AATARouter(() => state).route(input);
      new AATARouter(() => state).route(input, { previewOnly: true });
    }
  }
} finally {
  console.log = realLog;
}
for (const [cls, originalRoute] of originalRoutes) cls.prototype.route = originalRoute;

const realNow = Date.now;
const cases = captured.map(item => {
  Date.now = () => item.now;
  try {
    const state = clone(item.state);
    const decision = new AATARouter(() => state).route(item.input, item.opts);
    return { ...item, decision: clone(decision) };
  } finally {
    Date.now = realNow;
  }
});

process.stdout.write(JSON.stringify({ count: cases.length, cases }));
