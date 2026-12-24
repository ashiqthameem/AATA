// Every message gets a real answer on the page: problems under their own message, Stop, what stays in
// the conversation, what counts as a false claim, and how an answer is laid out.
import { readFileSync } from "node:fs";
import { core } from "./module_specifiers.js";
import { AATAApp, minimalMarkdown } from "../App/AATA_App.js";
const { AATA_AI, AATARouter, validateActionClaim, UNCLEAR_REPLY } = core;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const same = (left, right, message) => assert(JSON.stringify(left) === JSON.stringify(right), `${message}: ${JSON.stringify(left)}`);
const router = new AATARouter(() => ({ webMode:false, agentMode:"automatic" }));
const pause = ms => new Promise(done => setTimeout(done, ms));

// ---- What is a false claim, the same list as the backend's test
const cases = JSON.parse(readFileSync(new URL("./fixtures/claim_sentences.json", import.meta.url), "utf8"));
for (const [ok, rows] of [[true, cases.allowed], [false, cases.blocked]]) for (const row of rows) {
  assert(validateActionClaim(row.text, { originalInput:row.asked || "" }, {}).ok === ok, `${ok ? "should be shown" : "should be held back"}: ${row.text}`);
}

// ---- Only what the student saw stays in the conversation
const route = router.route("explain osmosis");
const send = (text = "explain osmosis") => AATA_AI.sendMessage(text, { routeMetadata:{ ...route.routeMetadata }, requestId:`id-${text}`, contextFlags:{} });
const realRetry = AATA_AI.fetchJsonWithRetry, realFetch = globalThis.fetch;
AATA_AI.clearHistory();
for (const [answer, kept] of [[{ ok:false, errors:["MODEL_TIMEOUT"], response:"Too slow." }, 0], [{ response:"Hidden.", verification_report:{ passed:false } }, 0], [{ response:"Water moves." }, 2]]) {
  AATA_AI.fetchJsonWithRetry = async () => answer;
  await send();
  assert(AATA_AI.getRecentHistory().length === kept, `${JSON.stringify(answer)} should leave ${kept} messages`);
}
AATA_AI.forgetLastExchange();
same(AATA_AI.getRecentHistory(), [], "an answer the page held back is taken out again");
AATA_AI.fetchJsonWithRetry = async () => ({ response:["Steps:", ...Array.from({ length:9 }, (_, i) => `${i + 1}. Step number ${i + 1}`)].join("\n") });
await send();
assert(AATA_AI.getRecentHistory().at(-1).content.includes("9. Step number 9"), "a follow-up can ask about the last step");
AATA_AI.fetchJsonWithRetry = realRetry;

// ---- Stop ends the request here and in the backend, and never tries again
AATA_AI.clearHistory();
AATA_AI.setBackendToken("token");
const asked = [];
let failFirst = false;
globalThis.fetch = (url, options) => {
  asked.push([new URL(url).pathname, options.body]);
  if (url.endsWith("/stop")) return Promise.resolve({ ok:true, status:200, json:async () => ({ ok:true }) });
  if (failFirst) return Promise.resolve({ ok:false, status:500, statusText:"no" });
  return new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name:"AbortError" }))));
};
for (failFirst of [false, true]) {
  asked.length = 0;
  const waiting = send().then(() => null, error => error);
  await pause(60);
  AATA_AI.cancelActiveRequest("message");
  const error = await waiting;
  assert(error?.stopped === true && error.message === "Stopped.", "a stopped request says it was stopped");
  await pause(20);
  same(asked.map(([path]) => path), ["/message", "/message/stop"], "one request, one stop, no second try");
  assert(JSON.parse(asked[1][1]).request_id === "id-explain osmosis", "the stop names its request");
}
asked.length = 0;
AATA_AI.cancelActiveRequest("message");
await pause(10);
assert(!asked.length && !AATA_AI.getRecentHistory().length, "with nothing running there is nothing to stop");
globalThis.fetch = realFetch;

// ---- The page around it
function element() {
  const names = new Set(), attributes = {};
  const use = { setAttribute(_name, value) { use.href = value; } };
  return { value:"", style:{}, textContent:"", scrollHeight:1000, scrollTop:500, clientHeight:500, children:[], attributes, use,
    classList:{ toggle(name, on) { if (on) names.add(name); else names.delete(name); }, contains:name => names.has(name) },
    setAttribute(name, value) { attributes[name] = value; }, querySelector:selector => selector === "use" ? use : element(), focus() {},
    get lastElementChild() { return this.children.at(-1) || null; }, get childElementCount() { return this.children.length; } };
}
globalThis.document = { body:{ classList:element().classList, dataset:{} } };
function page() {
  const cards = new Map(), chat = element();
  const widgets = {
    widgets:cards, findMatches:type => [...cards.values()].filter(card => card.data.type === type),
    create(data) { const card = { id:`card-${cards.size}-${chat.children.length}`, data, element:{ data } }; cards.set(card.id, card); chat.children.push(card.element); return card; },
    close(id) { const card = cards.get(id); cards.delete(id); if (chat.children.includes(card?.element)) chat.children.splice(chat.children.indexOf(card.element), 1); }
  };
  const app = Object.assign(Object.create(AATAApp.prototype), {
    widgets, chatLog:[], sci:{ snapshot:() => ({}) }, webMode:false, conversationId:"one", lines:[],
    el:{ chatMessages:chat, chatInput:element(), sendButton:element(), typingIndicator:element(), typingLabel:element(), webToggleBtn:element() },
    updateWidgetCounts() {}, updateStatusBar() {}, updateRoutePreview() {}, refreshAgentStatus() {}, issueCapabilityGrant:async () => null,
    renderMessage(role, text) { app.lines.push([role, text]); chat.children.push({ role, text }); }
  });
  return app;
}
const problem = (app, question, code = "ACTION_NOT_EXECUTED") => { app.renderMessage("user", question); app.pendingRoute = router.route(question); app.renderErrorCard(code, "It did not work.", ""); };

let app = page();
problem(app, "why does ice float on water");
problem(app, "explain density to me");
same(app.el.chatMessages.children.map(item => item.role || item.data.type), ["user", "error_card", "user", "error_card"], "each problem sits under its own message");
for (const card of app.widgets.widgets.values()) assert(card.data.content.actions.includes("retry"), "a plain question can be tried again");
app.renderErrorCard("ACTION_NOT_EXECUTED", "It did not work.", "");
assert(app.widgets.widgets.size === 2, "the same problem twice in a row is shown once");

// Try again on the older one asks it again at the end, where the answer goes.
let sent = [];
const realSend = AATA_AI.sendMessage;
AATA_AI.sendMessage = async text => { sent.push(text); return { response:"Less dense." }; };
app.processResult = result => app.renderMessage("assistant", result.response);
const [older, newest] = [...app.widgets.widgets.keys()];
await app.retryFromError(older);
same(app.lines.slice(-2), [["user", "why does ice float on water"], ["assistant", "Less dense."]], "an older question is shown again above its answer");
await app.retryFromError(newest);
same(sent, ["why does ice float on water", "explain density to me"], "each card tries its own question");

// A stopped answer is not a problem.
app = page();
app.requestFailed(Object.assign(new Error("Stopped."), { stopped:true }), "why does ice float", "X", "x", "x");
assert(!app.widgets.widgets.size && app.lines.at(-1)[1] === "Stopped." && app.el.chatInput.value === "why does ice float", "the question goes back in the box");
app.el.chatInput.value = "something new";
app.requestFailed(Object.assign(new Error("Stopped."), { stopped:true }), "why does ice float", "X", "x", "x");
assert(app.el.chatInput.value === "something new", "words already in the box are kept");
app.requestFailed(new Error("no"), "q", "X", "x", "x");
assert(app.widgets.widgets.size === 1, "a real problem still gets a card");

// Send is Stop while busy.
app = page();
app.el.chatInput.value = "next question";
app.setBusy(true, "vera_only");
const { sendButton, typingLabel, typingIndicator, chatMessages } = app.el;
assert(sendButton.classList.contains("stop") && !sendButton.classList.contains("ready") && !sendButton.disabled && sendButton.attributes["aria-label"] === "Stop" && sendButton.use.href === "#icon-stop" && sendButton.attributes["aria-disabled"] === "false", "while busy the button is Stop and can be pressed");
assert(chatMessages.scrollTop === chatMessages.scrollHeight && !typingIndicator.classList.contains("hidden"), "a chat at its end moves up with the thinking line");
let stops = 0;
const realCancel = AATA_AI.cancelActiveRequest;
AATA_AI.cancelActiveRequest = () => { stops += 1; };
app.stopAnswer();
assert(!stops, "the second click of a double click does not stop");
app.busySince -= 1000; app.stopAnswer();
assert(stops === 1, "Stop stops");
await app.sendMessage();
assert(/Still answering/.test(typingLabel.textContent) && app.el.chatInput.value === "next question" && !app.lines.length && stops === 1, "Enter while busy says why nothing was sent and keeps the words");
chatMessages.scrollTop = 0;
app.setThinkingLine("Reading");
assert(chatMessages.scrollTop === 0, "someone reading further up is not moved");
app.setBusy(false);
assert(!sendButton.classList.contains("stop") && sendButton.classList.contains("ready") && sendButton.attributes["aria-label"] === "Send" && typingIndicator.classList.contains("hidden"), "afterwards it is Send again");
AATA_AI.cancelActiveRequest = realCancel;

// Web is for one message, and says so.
app.webMode = true; const label = element();
app.el.webToggleBtn.querySelector = () => label;
app.updateWebButton();
assert(label.textContent === "Web: next message", "the button says how long Web stays on");
app.webUsed();
assert(!app.webMode && label.textContent === "Web: off", "an answered lookup turns it off");
app.webMode = true;
AATA_AI.sendMessage = async () => ({ ok:false, errors:["WIKIPEDIA_BUSY"] });
app.processResult = () => {};
for (const [answer, on] of [[{ ok:false, errors:["WIKIPEDIA_BUSY"] }, true], [{ response:"Found." }, false]]) {
  AATA_AI.sendMessage = async () => answer;
  app.pendingRoute = { ...router.route("explain osmosis"), toolMode:"web_search" };
  await app.retryFromError("");
  assert(app.webMode === on, `Web should be ${on ? "still on after a failed" : "off after a good"} lookup`);
}
AATA_AI.sendMessage = realSend;
const source = readFileSync(new URL("../App/AATA_App.js", import.meta.url), "utf8"), css = readFileSync(new URL("../App/AATA.css", import.meta.url), "utf8"), html = readFileSync(new URL("../App/AATA.html", import.meta.url), "utf8");
assert(!/lookups in a row/.test(source), "a slow answer must not be blamed on earlier lookups");
assert(html.includes('id="icon-stop"') && css.includes(".send-button.stop"), "the Stop button has its picture and colours");

// ---- Keyboard mashing gets a plain sentence, not a question card that waits for an answer
for (const text of ["asdfghjkl", "sdkfjh sdkjfh"]) {
  const mash = router.route(text);
  assert(mash.handledLocally && mash.action.question === UNCLEAR_REPLY, `${text} should not go to the AI`);
  app = page(); app.pendingRoute = mash; app.renderClarification(mash.action);
  assert(app.lines[0][1] === UNCLEAR_REPLY && !app.pendingClarification && !app.widgets.widgets.size, "the next message is not joined onto it");
}
for (const text of ["what does asdf mean", "qwerty layout history", "mitosis vs meiosis", "convert MMDCCL"]) assert(router.route(text).label !== "Did not understand", `${text} is a real question`);

// ---- How an answer is laid out
const plain = text => minimalMarkdown(text).replace(/\n/g, "");
for (const [text, wanted] of [
  ["| Cause | WW1 |\n|---|:-:|\n| **Arms** | Yes |\n| Few |\nDone", '<div class="md-table"><table><thead><tr><th>Cause</th><th>WW1</th></tr></thead><tbody><tr><td><strong>Arms</strong></td><td>Yes</td></tr><tr><td>Few</td><td></td></tr></tbody></table></div><p>Done</p>'],
  ["### Causes\nMany.", '<section class="output-section"><h4>Causes</h4><p>Many.</p></section>'],
  ["1. One\n\nWhy one.\n\n2. Two\n3. Three", '<ol><li>One</li></ol><p>Why one.</p><ol><li value="2">Two</li><li>Three</li></ol>'],
  ["1. One\n   - a\n   - b\n2. Two", "<ol><li>One<ul><li>a</li><li>b</li></ul></li><li>Two</li></ol>"],
  ["1. **One**\n- a\n2. Two", "<ol><li><strong>One</strong><ul><li>a</li></ul></li><li>Two</li></ol>"],
  ["* a\n    * b\n* c", "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>"],
  ["1. Subtract 7:\n   3x = 15\n2. Divide", "<ol><li>Subtract 7:<p>3x = 15</p></li><li>Divide</li></ol>"],
  ["**Solve for *x***: 2 * 3 * 4", "<p><strong>Solve for <em>x</em></strong>: 2 * 3 * 4</p>"],
  ["_x_ is 2_a_ and snake_case_name", "<p><em>x</em> is 2<em>a</em> and snake_case_name</p>"],
  ["It costs $5 and $10, or $20/hour to $30/hour.", "<p>It costs $5 and $10, or $20/hour to $30/hour.</p>"]
]) same(plain(text), wanted, `layout of ${JSON.stringify(text)}`);
const nasty = plain('| <img src=x onerror=alert(1)> | b |\n|---|---|\n| <script>1</script> | [x](javascript:alert(1)) |\n\n# <b>h</b>\n- <i>i</i>\n$<u>^2$ \\(<s>^2\\) `<a>` \u00000\u0000');
assert(!/<(?:img|script|b|i|u|s|a)[\s>]/.test(nasty), `nothing the AI writes becomes a tag: ${nasty}`);

const formulas = [];
globalThis.window = { katex:{ renderToString(formula, options) { if (formula === "\\bad") throw new Error("no"); formulas.push([formula, options.displayMode, options.trust]); return "[maths]"; } } };
same(plain("Area is $x^2$, $y$ and \\(a+b\\).\n\\[\nx = \\frac{1}{2}\n\\]\nPay $5 or $10. \\(\\bad\\)"), "<p>Area is [maths], [maths] and [maths].</p><p>[maths]</p><p>Pay $5 or $10. \\(\\bad\\)</p>", "maths is drawn, prices and broken maths stay as written");
same(formulas, [["x = \\frac{1}{2}", true, false], ["a+b", false, false], ["x^2", false, false], ["y", false, false]], "each formula once, never trusted with links");
delete globalThis.window;

console.log("AATA reply tests passed.");
process.exit(0);
