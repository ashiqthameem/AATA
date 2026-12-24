// The three full screens: Calendar, Memory and Tools. Each has its own address (#calendar,
// #memory, #tools), so the browser's Back button closes it like any other page.
import { dateKey, parseDateKey, addDays, parseDateTimeFromText } from "./AATA_Core.js?v=4.4.2";
import { formatDate, formatClock } from "./AATA_Widgets.js?v=4.4.2";

const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
const longDate = key => new Intl.DateTimeFormat("en-US", { weekday:"long", month:"long", day:"numeric" }).format(parseDateKey(key));

// ---- What is on a day ---------------------------------------------------------------------

const TICKED_EVENTS = new Set(["deadline", "assignment", "study"]);

// Tasks and events of one day, in order. A dated task also has a calendar event; it counts once.
export function dayItems(calendar = {}, tasks = [], key = "", today = dateKey(new Date())) {
  const items = [];
  for (const task of tasks) {
    if (task?.dueDate !== key || !["active", "completed"].includes(task.status)) continue;
    const done = task.status === "completed";
    items.push({ kind:"task", id:task.id, title:task.title, date:key, time:task.dueTime || "", type:"task", done, canTick:true, late:!done && key < today, priority:task.priority || "medium" });
  }
  for (const event of calendar.events || []) {
    if (event?.date !== key || !["active", "completed", "archived"].includes(event.status) || event.taskId) continue;
    const done = event.status === "completed" || event.completed === true;
    items.push({ kind:"event", id:event.id, title:event.title, date:key, time:event.time || "", type:event.type || "event", done, canTick:TICKED_EVENTS.has(event.type), late:false, place:event.location || "", minutes:event.durationMinutes || 0, repeats:Boolean(event.generatedFromRuleId) });
  }
  return items.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
}

// The few lines Home shows: what is late, what is today, then what is coming or has no date.
export function homePlan(calendar = {}, tasks = [], today = dateKey(new Date()), ranked = tasks, limit = 4) {
  const now = dayItems(calendar, tasks, today, today);
  const asItem = task => ({ kind:"task", id:task.id, title:task.title, date:task.dueDate || "", time:"", type:"task", done:false, canTick:true, late:Boolean(task.dueDate) && task.dueDate < today });
  const open = ranked.filter(task => task.status === "active");
  const late = open.filter(task => task.dueDate && task.dueDate < today).map(asItem);
  const undated = open.filter(task => !task.dueDate).map(asItem);
  const soon = [];
  for (let day = 1; day <= 3; day += 1) soon.push(...dayItems(calendar, tasks, dateKey(addDays(parseDateKey(today), day)), today).filter(item => !item.done && (item.kind === "task" || item.type === "test" || item.type === "deadline")));
  const all = [...late, ...now.filter(item => !item.done), ...undated, ...soon, ...now.filter(item => item.done)];
  let next = null;
  if (!all.length) {
    for (const event of calendar.events || []) if (event.status === "active" && event.date > today && (!next || `${event.date}${event.time || ""}` < `${next.date}${next.time || ""}`)) next = { title:event.title, date:event.date, time:event.time || "" };
  }
  return { rows:all.slice(0, limit), more:Math.max(0, all.length - limit), next };
}

// ---- Markdown, safely ---------------------------------------------------------------------

// Everything is escaped first, so nothing in the file can become a tag or a script.
function inlineMarkdown(source = "") {
  const code = [];
  return esc(String(source).replace(/\u0000/g, "").replace(/(`+)([^`]|[^`].*?[^`])\1(?!`)/g, (_all, _ticks, text) => `\u0000${code.push(text) - 1}\u0000`))
    .replace(/\\([\\`*_{}[\]()#+.!~|-]|&lt;|&gt;)/g, (_all, char) => `&#${char.length > 1 ? (char === "&lt;" ? 60 : 62) : char.charCodeAt(0)};`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_all, text, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`)
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, (_all, before, url) => `${before}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<strong>$1</strong>")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<del>$1</del>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/\u0000(\d+)\u0000/g, (_all, index) => `<code>${esc(code[Number(index)])}</code>`);
}

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

export function renderMarkdown(text = "") {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n"), out = [];
  let index = 0;
  const isBlock = line => /^\s{0,3}(?:#{1,6}\s|```|~~~|>|<!--)/.test(line) || ITEM.test(line) || /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const fence = /^\s{0,3}(```+|~~~+)/.exec(line);
    if (fence) {
      const body = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith(fence[1])) body.push(lines[index++]);
      index += 1;
      out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    if (line.trimStart().startsWith("<!--")) {
      while (index < lines.length && !lines[index].includes("-->")) index += 1;
      index += 1;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { const level = Math.min(6, heading[1].length + 1); out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`); index += 1; continue; }
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); index += 1; continue; }
    if (/^\s{0,3}>/.test(line)) {
      const body = [];
      while (index < lines.length && /^\s{0,3}>/.test(lines[index])) body.push(lines[index++].replace(/^\s{0,3}>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(body.join("\n"))}</blockquote>`);
      continue;
    }
    if (ITEM.test(line)) {
      const depth = ITEM.exec(line)[1].length, ordered = /\d/.test(ITEM.exec(line)[2]), items = [];
      while (index < lines.length) {
        const found = ITEM.exec(lines[index]);
        if (found && found[1].length <= depth) { items.push([found[3]]); index += 1; continue; }
        if (!lines[index].trim()) {
          const following = lines[index + 1] || "";
          if (!/^\s{2,}\S/.test(following) && !(ITEM.test(following) && ITEM.exec(following)[1].length <= depth)) break;
          items.at(-1).push(""); index += 1; continue;
        }
        if (!found && !/^\s/.test(lines[index]) && isBlock(lines[index])) break;
        items.at(-1).push(lines[index].slice(Math.min(depth + 2, lines[index].search(/\S/)))); index += 1;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map(rows => {
        const box = /^\[([ xX])\]\s+(.*)$/.exec(rows[0]);
        const first = box ? `<span class="md-box${box[1] === " " ? "" : " done"}" role="img" aria-label="${box[1] === " " ? "Not done" : "Done"}"></span>${inlineMarkdown(box[2])}` : inlineMarkdown(rows[0]);
        const rest = rows.slice(1).join("\n");
        return `<li>${first}${rest.trim() ? (isBlock(rows[1] || "") || !rows[1] ? renderMarkdown(rest) : `<br>${renderMarkdown(rest).replace(/^<p>([\s\S]*?)<\/p>/, "$1")}`) : ""}</li>`;
      }).join("")}</${tag}>`);
      continue;
    }
    if (/\|/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[index + 1] || "")) {
      const cells = row => row.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
      const head = cells(line), rows = [];
      index += 2;
      while (index < lines.length && /\|/.test(lines[index])) rows.push(cells(lines[index++]));
      out.push(`<div class="md-table"><table><thead><tr>${head.map(cell => `<th>${inlineMarkdown(cell)}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${head.map((_cell, column) => `<td>${inlineMarkdown(row[column] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    const body = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !isBlock(lines[index])) body.push(lines[index++]);
    out.push(`<p>${body.map(inlineMarkdown).join("<br>")}</p>`);
  }
  return out.join("");
}

// ---- Opening, closing and the Back button -------------------------------------------------

const TITLES = { calendar:"Calendar", memory:"Memory", tools:"Tools" };

export class ScreenManager {
  constructor(app) {
    this.app = app;
    this.current = "";
    this.calendar = new CalendarScreen(app, this);
    this.memory = new MemoryScreen(app, this);
    this.tools = new ToolsScreen(app, this);
  }

  get root() { return document.getElementById("screen"); }
  title() { return TITLES[this.current] || ""; }

  open(name, options = {}) {
    if (!TITLES[name] || !this.root) return false;
    if (this.current !== name) {
      if (!this.mayLeave()) return false;
      const depth = Number(history.state?.aataDepth || 0) + 1;
      if (location.hash !== `#${name}`) history.pushState({ aataDepth:depth }, "", `${location.pathname}${location.search}#${name}`);
      this.show(name);
    }
    this[name].opened?.(options);
    return true;
  }

  // False when the student chose to stay because of unsaved writing.
  close() {
    if (!this.current) return true;
    if (!this.mayLeave()) return false;
    this.hide();
    const depth = Number(history.state?.aataDepth || 0);
    if (depth) history.go(-depth);
    else history.replaceState(null, "", `${location.pathname}${location.search}`);
    return true;
  }

  mayLeave() {
    if (!this.current || !this[this.current].unsaved?.()) return true;
    if (!window.confirm("Leave without saving? What you typed will be lost.")) return false;
    this[this.current].discard();
    return true;
  }

  // Back and Forward in the browser, and an address opened directly.
  syncToAddress() {
    const name = TITLES[location.hash.slice(1)] ? location.hash.slice(1) : "";
    if (name === this.current) return;
    if (!this.mayLeave()) { history.pushState({ aataDepth:Number(history.state?.aataDepth || 0) + 1 }, "", `#${this.current}`); return; }
    if (name === "calendar") this.app.calendar.data.selectedDate = dateKey(new Date());
    if (name) { this.show(name); this[name].opened?.({}); } else this.hide();
  }

  show(name) {
    const root = this.root, before = this.current;
    if (before) this[before].closed?.();
    this.app.closeMenus?.();
    this.current = name;
    root.className = `screen ${name}-screen`;
    root.innerHTML = `<header class="screen-bar"><button type="button" class="back-button" data-screen-back>${icon("arrow-left")}<span>Back</span></button><h2 id="screen-title" tabindex="-1">${TITLES[name]}</h2><button type="button" class="action-btn quiet screen-timer" data-screen-timer hidden>${icon("clock")}<b data-screen-time></b></button><div class="screen-actions" data-screen-actions></div></header><div class="screen-body" data-screen-body></div>`;
    root.querySelector("[data-screen-back]").addEventListener("click", () => this.close());
    root.querySelector("[data-screen-timer]")?.addEventListener("click", () => this.app.showRunningTimer());
    this.showTimer();
    root.onkeydown = event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target.matches("textarea")) return;
      event.stopPropagation();
      if (!this[name].escape?.()) this.close();
    };
    document.querySelector(".aata-main").inert = true;
    document.body.dataset.screen = name;
    this.markNav();
    this[name].mount(root.querySelector("[data-screen-body]"), root.querySelector("[data-screen-actions]"));
    root.querySelector("#screen-title").focus({ preventScroll:true });
  }

  // A timer that is going stays in view on every full screen. Its time comes with each tick.
  showTimer() {
    const button = this.current ? this.root?.querySelector("[data-screen-timer]") : null;
    if (!button) return;
    const standby = this.app.standby, timer = standby?.runningTimer?.();
    button.hidden = !timer;
    if (!timer) return;
    button.querySelector("[data-screen-time]").textContent = standby.timerWords(timer);
    button.setAttribute("aria-label", `Open ${timer.title || "the timer"}`);
    button.title = timer.title || "Timer";
  }

  hide() {
    const name = this.current;
    if (!name) return;
    this[name].closed?.();
    this.current = "";
    this.root.className = "screen hidden";
    this.root.innerHTML = "";
    document.querySelector(".aata-main").inert = false;
    delete document.body.dataset.screen;
    this.markNav();
    document.getElementById(`${name}-btn`)?.focus({ preventScroll:true });
  }

  markNav() {
    for (const name of Object.keys(TITLES)) {
      const button = document.getElementById(`${name}-btn`);
      if (name === this.current) button?.setAttribute("aria-current", "page"); else button?.removeAttribute("aria-current");
    }
    const home = document.getElementById("home-btn");
    if (!this.current && this.app.standby?.active) home?.setAttribute("aria-current", "page"); else home?.removeAttribute("aria-current");
  }

  refresh(name) { if (this.current === name) this[name].render(); }
}

// ---- Calendar -----------------------------------------------------------------------------

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

class CalendarScreen {
  constructor(app) { this.app = app; this.draft = ""; this.kind = ""; this.editing = null; this.problem = ""; this.plan = {}; }

  get data() { return this.app.calendar.data; }
  get selected() { return this.data.selectedDate || dateKey(new Date()); }
  get view() { return this.data.view === "week" ? "week" : "month"; }

  mount(body, actions) {
    this.body = body;
    this.app.calendar.cleanup(new Date());
    actions.innerHTML = `<div class="segmented" role="group" aria-label="View"><button type="button" data-cal-view="month">Month</button><button type="button" data-cal-view="week">Week</button></div>`;
    this.actions = actions;
    actions.addEventListener("click", event => {
      const view = event.target.closest("[data-cal-view]")?.dataset.calView;
      if (view) { this.data.view = view; this.app.saveCalendar(); this.render(); }
    });
    body.addEventListener("click", event => void this.click(event));
    body.addEventListener("submit", event => void this.submit(event));
    body.addEventListener("input", event => {
      if (!event.target.matches("[data-cal-add]")) return;
      this.draft = event.target.value;
      if (this.kindChosen) return;
      const kind = /\b(?:due|homework|hw|essay|assignment|worksheet|finish|submit|project|read|report|packet|turn in)\b/i.test(this.draft) ? "task" : "event";
      if (kind !== this.kind) { this.kind = kind; this.markKind(); }
    });
    body.addEventListener("keydown", event => this.keys(event));
    this.kind = "event"; this.kindChosen = false; this.draft = ""; this.editing = null; this.problem = "";
  }

  opened() { this.render(); }
  closed() { this.editing = null; }
  escape() { if (!this.editing) return false; this.editing = null; this.render(); return true; }

  step(direction) {
    const date = parseDateKey(this.selected);
    if (!direction) this.select(dateKey(new Date()));
    else if (this.view === "week") this.select(dateKey(addDays(date, 7 * direction)));
    else {
      const last = new Date(date.getFullYear(), date.getMonth() + direction + 1, 0).getDate();
      this.select(dateKey(new Date(date.getFullYear(), date.getMonth() + direction, Math.min(date.getDate(), last))));
    }
  }

  select(key, focus = false) {
    this.data.selectedDate = key;
    this.editing = null; this.problem = "";
    this.app.saveCalendar();
    this.render();
    if (focus) this.body.querySelector(`[data-cal-day="${key}"]`)?.focus();
  }

  // First and last day on screen.
  range() {
    const date = parseDateKey(this.selected);
    if (this.view === "week") { const start = addDays(date, -date.getDay()); return [start, addDays(start, 6)]; }
    const first = new Date(date.getFullYear(), date.getMonth(), 1), last = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    return [addDays(first, -first.getDay()), addDays(last, 6 - last.getDay())];
  }

  // School days and course deadlines come from the student's own school calendar, when there is one.
  async loadSchool(start, end) {
    const key = `${start}:${end}`;
    if (this.plan.key === key || this.app.backendStatus?.status === "offline") return;
    this.plan = { key, days:{}, deadlines:[] };
    const found = await this.app.fetchSchoolPlan(start, end);
    if (!found.ok || this.plan.key !== key) return;
    for (const day of found.schoolDays || []) if (day.cycleLetter) this.plan.days[day.date] = day.cycleLetter;
    this.plan.deadlines = found.deadlines || [];
    if ((this.plan.deadlines.length || Object.keys(this.plan.days).length) && this.body?.isConnected) this.render();
  }

  items(key) {
    const course = (this.plan.deadlines || []).filter(item => item.date === key).map((item, index) => ({ kind:"course", id:`course-${index}`, title:[item.course, item.title].filter(Boolean).join(": "), date:key, time:"", type:"deadline", done:false, canTick:false, guessed:(item.warnings || []).length > 0 }));
    return [...dayItems(this.data, this.app.tasks.tasks, key), ...course];
  }

  render() {
    if (!this.body?.isConnected) return;
    const typing = document.activeElement?.matches?.("[data-cal-add]") ? document.activeElement.selectionStart : null;
    // Do not redraw over a form the student is filling in.
    if (this.editing && this.body.querySelector("[data-cal-edit]")?.contains(document.activeElement)) return;
    for (const button of this.actions.querySelectorAll("[data-cal-view]")) button.setAttribute("aria-pressed", String(button.dataset.calView === this.view));
    const [start, end] = this.range(), date = parseDateKey(this.selected);
    void this.loadSchool(dateKey(start), dateKey(end));
    const title = this.view === "month"
      ? new Intl.DateTimeFormat("en-US", { month:"long", year:"numeric" }).format(date)
      : `${new Intl.DateTimeFormat("en-US", { month:"short", day:"numeric" }).format(start)} to ${new Intl.DateTimeFormat("en-US", { month:"short", day:"numeric", year:"numeric" }).format(end)}`;
    const word = this.view === "month" ? "month" : "week";
    this.body.innerHTML = `<div class="cal ${this.view}-view">
      <section class="cal-main" aria-label="${esc(title)}">
        <div class="cal-bar"><h3>${esc(title)}</h3><button type="button" class="soft-button" data-cal-step="0">Today</button><button type="button" class="icon-button" data-cal-step="-1" aria-label="Previous ${word}">${icon("arrow-left")}</button><button type="button" class="icon-button" data-cal-step="1" aria-label="Next ${word}">${icon("arrow-right")}</button></div>
        ${this.view === "month" ? this.month(start, end, date.getMonth()) : this.week(start)}
      </section>
      <aside class="cal-side" aria-label="${esc(longDate(this.selected))}">${this.side()}</aside>
    </div>`;
    if (typing !== null) { const input = this.body.querySelector("[data-cal-add]"); input?.focus(); input?.setSelectionRange(typing, typing); }
  }

  dayButton(key, content, extra = "") {
    const today = dateKey(new Date()), items = this.items(key);
    const label = `${longDate(key)}${key === today ? ", today" : ""}${items.length ? `, ${items.length} item${items.length === 1 ? "" : "s"}` : ""}`;
    return `<button type="button" class="cal-day${key === today ? " today" : ""}${key === this.selected ? " selected" : ""}${extra}" data-cal-day="${key}" tabindex="${key === this.selected ? 0 : -1}" aria-pressed="${key === this.selected}" aria-label="${esc(label)}">${content}</button>`;
  }

  month(start, end, month) {
    const cells = [];
    for (let day = start; day <= end; day = addDays(day, 1)) {
      const key = dateKey(day), items = this.items(key), letter = this.plan.days?.[key];
      const chips = items.slice(0, items.length > 3 ? 2 : 3).map(item => `<span class="cal-chip ${esc(item.type)}${item.done ? " done" : ""}${item.late ? " late" : ""}">${esc(item.title)}</span>`).join("");
      cells.push(this.dayButton(key, `<span class="cal-number">${day.getDate()}${letter ? `<i>${esc(letter)}</i>` : ""}</span><span class="cal-chips">${chips}${items.length > 3 ? `<span class="cal-more">${items.length - 2} more</span>` : ""}</span>`, day.getMonth() === month ? "" : " other"));
    }
    return `<div class="cal-names" aria-hidden="true">${WEEKDAY_NAMES.map(name => `<span>${name}</span>`).join("")}</div><div class="cal-month" style="--weeks:${cells.length / 7}">${cells.join("")}</div>`;
  }

  week(start) {
    return `<div class="cal-week">${Array.from({ length:7 }, (_unused, index) => {
      const day = addDays(start, index), key = dateKey(day), items = this.items(key);
      return `<div class="cal-column${key === this.selected ? " selected" : ""}">${this.dayButton(key, `<span>${WEEKDAY_NAMES[day.getDay()]}</span><b>${day.getDate()}</b>`)}<div class="cal-list">${items.map(item => `<div class="cal-block ${esc(item.type)}${item.done ? " done" : ""}${item.late ? " late" : ""}">${item.time ? `<span>${esc(formatClock(item.time))}</span>` : ""}<b>${esc(item.title)}</b></div>`).join("")}</div></div>`;
    }).join("")}</div>`;
  }

  side() {
    const key = this.selected, today = dateKey(new Date()), items = this.items(key), letter = this.plan.days?.[key];
    const tasks = this.app.getRankedTasks().filter(task => task.status === "active");
    const extra = [["Late", tasks.filter(task => task.dueDate && task.dueDate < today && task.dueDate !== key)], ["No date yet", tasks.filter(task => !task.dueDate)]]
      .filter(([, list]) => list.length)
      .map(([name, list]) => `<section class="side-group"><h4>${name}</h4><ul class="plan-items">${list.map(task => this.row({ kind:"task", id:task.id, title:task.title, date:task.dueDate || "", time:"", type:"task", done:false, canTick:true, late:Boolean(task.dueDate), priority:task.priority }, true)).join("")}</ul></section>`).join("");
    return `<header class="side-head"><h3>${esc(longDate(key))}</h3><p>${[key === today ? "Today" : "", letter ? `${esc(letter)} day` : "", items.length ? "" : "Nothing planned"].filter(Boolean).join(", ")}</p></header>
      ${items.length ? `<ul class="plan-items">${items.map(item => this.row(item)).join("")}</ul>` : ""}
      <form class="cal-add" data-cal-form>
        <div class="add-line"><input data-cal-add maxlength="300" aria-label="Add to ${esc(longDate(key))}" placeholder="math test 10am" value="${esc(this.draft)}"><button type="submit" class="icon-button solid" aria-label="Add">${icon("plus")}</button></div>
        <div class="add-kind" role="group" aria-label="What to add"><button type="button" data-cal-kind="event" aria-pressed="${this.kind === "event"}">Event</button><button type="button" data-cal-kind="task" aria-pressed="${this.kind === "task"}">Task</button><small>${this.problem ? "" : `"every Monday" repeats it`}</small></div>
        ${this.problem ? `<p class="form-problem" role="alert">${esc(this.problem)}</p>` : ""}
      </form>${extra}`;
  }

  row(item, showDate = false) {
    if (this.editing?.id === item.id && this.editing.kind === item.kind) return `<li>${this.form(item)}</li>`;
    const when = [showDate && item.date ? formatDate(item.date) : "", item.time ? formatClock(item.time) : "", item.minutes ? `${item.minutes} min` : "", item.place, item.repeats ? "Repeats" : "", item.priority === "high" ? "High priority" : "", item.guessed ? "AATA worked out this date, so check it" : ""].filter(Boolean).join(", ");
    const mark = item.canTick
      ? `<button type="button" class="tick${item.done ? " done" : ""}" data-${item.kind}-toggle="${esc(item.id)}" aria-pressed="${item.done}" aria-label="${esc(`${item.done ? "Mark not done" : "Mark done"}: ${item.title}`)}">${icon("check")}</button>`
      : `<i class="event-mark ${esc(item.type)}" aria-hidden="true"></i>`;
    return `<li class="plan-item${item.done ? " done" : ""}${item.late ? " late" : ""}">${mark}<div><b>${esc(item.title)}</b>${when ? `<span>${esc(when)}</span>` : ""}</div>${item.kind === "course" ? "" : `<button type="button" class="icon-button" data-cal-edit-item="${esc(item.id)}" data-kind="${item.kind}" aria-label="${esc(`Edit ${item.title}`)}">${icon("pencil")}</button>`}</li>`;
  }

  form(item) {
    return `<form class="plan-edit" data-cal-edit data-kind="${item.kind}" data-id="${esc(item.id)}">
      <label>Name<input name="title" required maxlength="200" value="${esc(item.title)}"></label>
      <div class="two"><label>Day<input name="date" type="date" value="${esc(item.date)}"${item.kind === "event" ? " required" : ""}></label><label>Time<input name="time" type="time" value="${esc(item.time)}"></label></div>
      ${item.kind === "task" ? `<label>Priority<select name="priority">${["high", "medium", "low"].map(level => `<option value="${level}"${level === item.priority ? " selected" : ""}>${level[0].toUpperCase()}${level.slice(1)}</option>`).join("")}</select></label>` : ""}
      <div class="btn-row"><button type="submit" class="action-btn primary">Save</button><button type="button" class="action-btn quiet" data-cal-cancel>Cancel</button><button type="button" class="action-btn quiet danger" data-cal-delete="one">${item.repeats ? "Delete this day" : "Delete"}</button>${item.repeats ? `<button type="button" class="action-btn quiet danger" data-cal-delete="series">Stop repeating</button>` : ""}</div>
    </form>`;
  }

  markKind() { for (const button of this.body.querySelectorAll("[data-cal-kind]")) button.setAttribute("aria-pressed", String(button.dataset.calKind === this.kind)); }

  async click(event) {
    const target = name => event.target.closest(`[data-${name}]`);
    const step = target("cal-step"), day = target("cal-day"), edit = target("cal-edit-item"), remove = target("cal-delete");
    if (step) { this.step(Number(step.dataset.calStep)); this.body.querySelector(`[data-cal-step="${step.dataset.calStep}"]`)?.focus(); }
    else if (day) this.select(day.dataset.calDay, true);
    else if (target("cal-kind")) { this.kind = target("cal-kind").dataset.calKind; this.kindChosen = true; this.markKind(); }
    else if (target("task-toggle")) await this.keepFocus("task-toggle", target("task-toggle").dataset.taskToggle, id => this.app.toggleTask(id));
    else if (target("event-toggle")) await this.keepFocus("event-toggle", target("event-toggle").dataset.eventToggle, id => this.app.toggleEvent(id));
    else if (edit) { this.editing = { id:edit.dataset.calEditItem, kind:edit.dataset.kind }; this.render(); this.body.querySelector("[data-cal-edit] input")?.focus(); }
    else if (target("cal-cancel")) { const { id } = this.editing || {}; this.editing = null; event.target.blur(); this.render(); this.body.querySelector(`[data-cal-edit-item="${CSS.escape(id || "")}"]`)?.focus(); }
    else if (remove) {
      const { id, kind } = this.editing;
      this.editing = null; event.target.blur();
      await this.app.removePlanItem(kind, id, remove.dataset.calDelete === "series");
      this.body.querySelector("[data-cal-add]")?.focus();
    }
  }

  async keepFocus(name, id, action) { await action(id); this.body.querySelector(`[data-${name}="${CSS.escape(id)}"]`)?.focus(); }

  async submit(event) {
    event.preventDefault();
    if (event.target.matches("[data-cal-edit]")) {
      const { id, kind } = event.target.dataset, values = Object.fromEntries(new FormData(event.target));
      this.editing = null; document.activeElement?.blur();
      if (values.date) this.data.selectedDate = values.date;
      await this.app.editPlanItem(kind, id, values);
      this.body.querySelector(`[data-cal-edit-item="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    await this.add();
  }

  async add() {
    const text = this.draft.trim();
    if (!text) { this.body.querySelector("[data-cal-add]")?.focus(); return; }
    const when = parseDateTimeFromText(text), day = parseDateKey(this.selected);
    const repeats = /\bevery\b|\bdaily\b|\bweekly\b/i.test(text) && this.kind === "event";
    const dated = when.explicitDate ? text : repeats ? /\bevery (?:week|other week)\b|\bweekly\b/i.test(text) ? `${text} on ${["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][day.getDay()]}` : text : `${text} on ${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`;
    const check = repeats ? this.app.calendar.parseRecurrenceText(dated) : this.app.calendar.parseEventText(dated);
    // "Math test next week" does not say which day, and the day that happens to be selected is not it.
    this.problem = when.vague && !repeats ? `Which day ${when.vague}? Add it, like: ${text.slice(0, 40)} Friday` : check.valid ? "" : check.errors[0] || "AATA did not understand that. Try: math test 10am";
    if (this.problem) { this.render(); this.body.querySelector("[data-cal-add]")?.focus(); return; }
    this.draft = ""; this.kindChosen = false;
    if (repeats) await this.app.addRecurringRoutine(dated);
    else if (this.kind === "task") { const task = await this.app.addTask(dated); if (task?.dueDate) this.data.selectedDate = task.dueDate; }
    else await this.app.addCalendarEvent(dated);
    this.kind = "event";
    this.render();
    this.body.querySelector("[data-cal-add]")?.focus();
  }

  keys(event) {
    const day = event.target.closest?.("[data-cal-day]");
    const move = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7 }[event.key];
    if (!day || !move) return;
    event.preventDefault();
    this.select(dateKey(addDays(parseDateKey(day.dataset.calDay), move)), true);
  }
}

// ---- Memory -------------------------------------------------------------------------------

const SECTION_HINTS = {
  "About me":"Your name, your grade, what you like.", School:"Classes, teachers, your locker.", Goals:"What you are working toward.",
  Preferences:"How you want AATA to help.", Routines:"What you do every week.", Notes:"Anything you want to keep."
};

class MemoryScreen {
  constructor(app) { this.app = app; this.query = ""; this.mode = "read"; this.draft = ""; this.base = ""; this.conflict = null; this.open = ""; this.editing = ""; this.adding = null; this.typed = null; }

  get data() { return this.app.memory.data; }
  lines() { return String(this.data.text || "").replace(/\r\n?/g, "\n").split("\n"); }

  mount(body, actions) {
    this.body = body; this.actions = actions;
    this.query = ""; this.mode = "read"; this.conflict = null; this.open = this.editing = ""; this.adding = null; this.typed = null;
    body.addEventListener("click", event => void this.click(event));
    actions.addEventListener("click", event => void this.click(event));
    body.addEventListener("submit", event => void this.submit(event));
    actions.addEventListener("input", event => { if (event.target.matches("[data-mem-search]")) { this.query = event.target.value.trim().toLowerCase(); this.renderPage(); } });
    body.addEventListener("input", event => { if (event.target.matches("[data-mem-text]")) { this.draft = event.target.value; this.preview(); } else if (event.target.closest(".mem-form")) this.typed = event.target.value; });
    body.addEventListener("keydown", event => { if (event.target.matches("[data-mem-text]") && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void this.save(); } });
    // Enter saves a memory and Shift+Enter starts a new line, as in the chat box. While a language
    // keyboard is still building a word, Enter belongs to that keyboard.
    body.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 || !event.target.matches(".mem-form textarea")) return;
      event.preventDefault();
      if (!this.saving) event.target.closest("form").requestSubmit();
    });
    this.render();
    // The file can change in another app while this screen is open.
    this.watch = setInterval(() => void this.check(), 4000);
    void this.check();
  }

  // The cursor starts after the words that are there, so typing adds to them.
  focusEdit() { const area = this.body.querySelector("[data-mem-edit] textarea"); area?.focus(); area?.setSelectionRange(area.value.length, area.value.length); }
  closed() { clearInterval(this.watch); this.mode = "read"; this.draft = ""; this.conflict = null; }
  unsaved() { return this.mode === "edit" ? this.draft !== this.started : Boolean(this.typed?.trim()); }
  discard() { this.mode = "read"; this.draft = this.started = ""; this.conflict = null; this.closeForm(); }
  closeForm() { this.editing = this.open = ""; this.adding = null; this.typed = null; }
  // Another form or the whole file would replace the small form, so what is typed in it is asked about first.
  formMayClose() { return this.mode === "edit" || !this.unsaved() || window.confirm("Close without saving? What you typed will be lost."); }
  escape() { if (!(this.editing || this.adding || this.open)) return false; if (this.formMayClose()) { this.closeForm(); this.renderPage(); } return true; }

  opened({ section = "", id = "", edit = false } = {}) {
    if (this.mode === "edit") return;
    if (id && edit) this.editing = id;
    this.render();
    const place = id ? this.body.querySelector(`[data-mem-id="${CSS.escape(id)}"]`) : section ? [...this.body.querySelectorAll("[data-mem-section]")].find(item => item.dataset.memSection.toLowerCase() === section.toLowerCase()) : null;
    place?.scrollIntoView({ block:id ? "center" : "start" });
    if (edit) this.focusEdit();
  }

  async check() {
    if (!this.body?.isConnected || document.hidden) return;
    const data = await this.app.storage.loadMemory();
    if (!this.body?.isConnected || this.saving) return;
    this.offline = Boolean(data.offline);
    if (this.offline) { this.renderBanner(); return; }
    if (this.mode === "edit") {
      if (data.revision !== this.base && data.revision !== this.conflict?.revision) {
        // Nothing typed yet: show the newer file. Otherwise the student chooses.
        if (!this.unsaved()) { this.app.memory.setData(data); this.startEdit(); this.app.toast("Your memory was changed in another app. This is the new version.", "memory"); }
        else { this.conflict = data; this.renderEditor(); }
      }
      return;
    }
    if (data.revision === this.data.revision) { this.renderBanner(); return; }
    this.app.memory.setData(data);
    this.renderPage();
  }

  render() {
    if (!this.body?.isConnected) return;
    if (this.mode === "edit") { if (!this.body.querySelector("[data-mem-text]")) this.renderEditor(); return; }
    const stuck = this.data.readOnly ? " disabled" : "";
    const search = this.actions.querySelector("[data-mem-search]");
    if (!search) this.actions.innerHTML = `<label class="search-box">${icon("search")}<input type="search" data-mem-search aria-label="Search memory" placeholder="Search" value="${esc(this.query)}"></label><button type="button" class="soft-button" data-mem-action="edit-file"${stuck}>${icon("pencil")}<span>Edit file</span></button><button type="button" class="action-btn primary" data-mem-action="add"${stuck}>Add</button>`;
    this.renderPage();
  }

  renderBanner() {
    const host = this.body.querySelector("[data-mem-banner]");
    if (!host) return;
    const notice = !this.offline && this.data.notice;
    const text = this.offline ? "AATA is not running, so this is the last copy the page saw. Changes cannot be saved." : [this.data.warning, notice?.message].filter(Boolean).join(" ");
    host.innerHTML = `<p>${esc(text)}</p>${notice ? `<div class="btn-row">${notice.copy ? `<button type="button" class="action-btn primary" data-mem-action="bring_back">Bring it back</button><button type="button" class="action-btn" data-mem-action="keep_new">Keep the new file</button>` : `<button type="button" class="action-btn" data-mem-action="keep_new">OK</button>`}</div>` : ""}`;
    host.hidden = !text;
  }

  // The file as a page: its own headings, paragraphs and lists, with one small menu per memory.
  renderPage() {
    if (!this.body?.isConnected || this.mode === "edit" || this.saving) return;
    const lines = this.lines(), nodes = this.data.nodes.filter(node => !node.part);
    if (this.editing && !nodes.some(node => node.id === this.editing)) {
      // The memory being edited was changed in another app. What was typed is offered as a new one.
      this.editing = "";
      if (this.typed) { this.adding = { section:"" }; this.app.toast("That memory was changed in another app. Your text is still here, as a new memory.", "memory"); }
    }
    const field = document.activeElement?.closest?.(".mem-form") ? document.activeElement : null, caret = field?.selectionStart;
    const shown = nodes.filter(node => !this.query || `${node.title} ${node.summary} ${node.section} ${node.heading} ${Number.isInteger(node.line) ? lines.slice(node.line, node.endLine + 1).join(" ") : ""}`.toLowerCase().includes(this.query));
    const sections = [];
    let fence = "";
    for (const line of lines) {
      const mark = /^ {0,3}(```+|~~~+)/.exec(line)?.[1] || "";
      if (fence ? mark.startsWith(fence) : mark) { fence = fence ? "" : mark; continue; }
      if (fence) continue;
      const found = /^#{1,2}[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line);
      if (found && found[1].trim() && !(found[0].startsWith("# ") && found[1].trim().toLowerCase() === "memory") && !sections.includes(found[1].trim())) sections.push(found[1].trim());
    }
    for (const node of nodes) if (!sections.includes(node.section)) sections.splice(node.section ? sections.length : 0, 0, node.section);
    const isArchive = name => /^archived?$/i.test(name);
    const visible = sections.filter(name => !this.query || shown.some(node => node.section === name));
    const part = name => {
      const own = shown.filter(node => node.section === name);
      let heading = "", rows = "";
      for (const node of own) {
        if (node.heading !== heading) { heading = node.heading; if (heading) rows += `<h4>${inlineMarkdown(heading)}</h4>`; }
        rows += this.entry(node, lines);
      }
      const adding = this.adding?.section === name && !this.query;
      const head = `<header><h3>${name ? inlineMarkdown(name) : "Before the first heading"}</h3>${name && !isArchive(name) && !this.data.readOnly && !this.query ? `<button type="button" class="icon-button" data-mem-action="add" data-section="${esc(name)}" aria-label="${esc(`Add to ${name}`)}">${icon("plus")}</button>` : ""}</header>`;
      const body = `${adding ? this.addForm(name) : ""}${rows || (adding ? "" : `<p class="mem-empty">${esc(SECTION_HINTS[name] || "Nothing here yet.")}</p>`)}`;
      return isArchive(name)
        ? `<section class="mem-section archive" data-mem-section="${esc(name)}"><details${this.query || this.archiveOpen ? " open" : ""} data-mem-archive><summary>Archive, ${own.length} kept but not used by AATA</summary>${body}</details></section>`
        : `<section class="mem-section${rows ? "" : " bare"}" data-mem-section="${esc(name)}">${head}${body}</section>`;
    };
    const waiting = (this.app.memoryCandidates || []).filter(item => item.status === "pending");
    const index = visible.map(name => `<button type="button" data-mem-jump="${esc(name)}"><span>${esc(name || "Top")}</span><i>${shown.filter(node => node.section === name).length || ""}</i></button>`).join("");
    const top = this.body.scrollTop;
    this.body.innerHTML = `<div class="mem">
      <nav class="mem-index" aria-label="Sections">${index}</nav>
      <article class="mem-page">
        <div class="mem-banner" data-mem-banner role="status" hidden></div>
        ${waiting.length && !this.query ? `<section class="mem-waiting" aria-label="Waiting for you"><h3>AATA would like to remember</h3>${waiting.map(item => `<div><p>${esc(item.text || item.summary || item.title)}${item.replaces && item.conflicts?.[0] ? `<small>Replaces: ${esc(item.conflicts[0].summary || item.conflicts[0].title)}</small>` : ""}</p><span class="btn-row"><button type="button" class="action-btn" data-mem-accept="${esc(item.id)}">${item.replaces ? "Replace" : "Save"}</button><button type="button" class="action-btn quiet" data-mem-dismiss="${esc(item.id)}">Don't save</button></span></div>`).join("")}</section>` : ""}
        ${this.adding && !this.adding.section && !this.query ? this.addForm("") : ""}
        ${visible.length ? visible.map(part).join("") : `<p class="mem-empty big">${this.query ? "Nothing in your memory matches that." : "Nothing saved yet. Tell AATA something to remember, or press Add."}</p>`}
      </article>
    </div>`;
    this.body.scrollTop = top;
    if (field) { const again = this.body.querySelector(".mem-form textarea"); again?.focus({ preventScroll:true }); again?.setSelectionRange(caret, caret); }
    this.renderBanner();
  }

  // The Markdown of one memory, without its list mark.
  source(node, lines = this.lines()) {
    if (!Number.isInteger(node.line)) return node.summary || node.title;
    const rows = lines.slice(node.line, node.endLine + 1), first = ITEM.exec(rows[0]);
    return first ? [first[3], ...rows.slice(1).map(row => row.slice(Math.min(first[0].length - first[3].length, Math.max(0, row.search(/\S/)))))].join("\n") : rows.join("\n");
  }

  words(node, lines) {
    const text = this.source(node, lines);
    // "[ ] Pack a bag" only means a box to tick inside a list, so it goes back into one.
    return /^\[[ xX]\]\s/.test(text) ? renderMarkdown(`- ${text.replace(/\n/g, "\n  ")}`) : renderMarkdown(text);
  }

  entry(node, lines) {
    if (this.editing === node.id) return `<form class="mem-form" data-mem-edit data-id="${esc(node.id)}"><textarea name="text" rows="3" aria-label="Memory">${esc(this.typed ?? this.source(node, lines))}</textarea><div class="btn-row"><button type="submit" class="action-btn primary">Save</button><button type="button" class="action-btn quiet" data-mem-action="cancel">Cancel</button></div></form>`;
    const open = this.open === node.id, archived = node.status === "archived";
    const menu = this.data.readOnly ? "" : `<button type="button" class="icon-button" data-mem-menu="${esc(node.id)}" aria-expanded="${open}" aria-label="${esc(`Change: ${node.title}`)}">${icon("more")}</button>`;
    return `<div class="mem-entry${open ? " open" : ""}" data-mem-id="${esc(node.id)}"><div class="md">${this.words(node, lines)}</div>${menu}${open ? `<div class="btn-row"><button type="button" class="mini-action" data-mem-action="edit" data-id="${esc(node.id)}">Edit</button><button type="button" class="mini-action" data-mem-action="${archived ? "restore" : "archive"}" data-id="${esc(node.id)}">${archived ? "Use again" : "Archive"}</button><button type="button" class="mini-action danger" data-mem-action="remove" data-id="${esc(node.id)}">Forget</button></div>` : ""}</div>`;
  }

  addForm(section) {
    return `<form class="mem-form" data-mem-add data-section="${esc(section)}"><textarea name="text" rows="2" aria-label="What should AATA remember?" placeholder="${esc(section === "Notes" ? "Write a note" : "What should AATA remember?")}">${esc(this.typed ?? "")}</textarea><div class="btn-row"><button type="submit" class="action-btn primary">Save</button><button type="button" class="action-btn quiet" data-mem-action="cancel">Cancel</button></div></form>`;
  }

  async click(event) {
    const find = name => event.target.closest(`[data-${name}]`);
    const jump = find("mem-jump"), menu = find("mem-menu"), action = find("mem-action"), accept = find("mem-accept"), dismiss = find("mem-dismiss");
    if (event.target.closest("summary")) { this.archiveOpen = !event.target.closest("details").open; return; }
    if (jump) {
      const place = [...this.body.querySelectorAll("[data-mem-section]")].find(item => item.dataset.memSection === jump.dataset.memJump);
      place?.querySelector("details")?.setAttribute("open", "");
      place?.scrollIntoView({ block:"start", behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    } else if (menu) {
      this.open = this.open === menu.dataset.memMenu ? "" : menu.dataset.memMenu;
      this.renderPage();
      this.body.querySelector(`[data-mem-menu="${CSS.escape(menu.dataset.memMenu)}"]`)?.focus();
    } else if (accept) await this.app.acceptMemoryCandidate(accept.dataset.memAccept);
    else if (dismiss) this.app.dismissMemoryCandidate(dismiss.dataset.memDismiss);
    else if (action) await this.act(action.dataset.memAction, action.dataset);
  }

  async act(name, { id = "", section = "" } = {}) {
    if (["add", "edit", "edit-file", "archive", "restore", "remove"].includes(name) && !this.formMayClose()) return;
    if (["bring_back", "keep_new"].includes(name)) { await this.app.changeMemory({ action:name }); this.app.updateProblemButton(); this.renderPage(); }
    else if (name === "cancel") { this.closeForm(); this.renderPage(); this.body.querySelector(".mem-section .icon-button")?.focus(); }
    else if (name === "add") { this.closeForm(); this.adding = { section }; this.query = ""; const box = this.actions.querySelector("[data-mem-search]"); if (box) box.value = ""; this.renderPage(); this.body.querySelector("[data-mem-add] textarea")?.focus(); }
    else if (name === "edit") { this.closeForm(); this.editing = id; this.renderPage(); this.focusEdit(); }
    else if (name === "edit-file") { this.closeForm(); await this.freshen(); this.startEdit(); }
    else if (name === "save-file") await this.save();
    else if (name === "close-file") { if (!this.unsaved() || window.confirm("Close without saving? What you typed will be lost.")) { this.discard(); this.actions.innerHTML = ""; this.render(); } }
    else if (name === "use-disk") { this.app.memory.setData(this.conflict); this.startEdit(); }
    else if (name === "keep-mine") { this.base = this.conflict.revision; this.conflict = null; await this.save(); }
    else if (name === "time" || name === "dictate") this.type(name);
    else if (["archive", "restore", "remove"].includes(name)) {
      this.closeForm();
      const result = await this.app.changeMemory({ action:name, id });
      this.renderPage();
      if (result.status !== "saved") return;
      if (result.undo) this.app.toastUndo({ archive:"Archived. AATA no longer uses it.", restore:"AATA uses it again.", remove:"Forgotten." }[name], result.undo);
    }
  }

  async submit(event) {
    event.preventDefault();
    const form = event.target, text = String(new FormData(form).get("text") || "").trim();
    if (!text) { form.querySelector("textarea").focus(); return; }
    const change = form.matches("[data-mem-edit]") ? { action:"edit", id:form.dataset.id, text } : { action:"add", text, section:form.dataset.section };
    this.saving = true;  // The redraw after saving must not take this form for an unfinished one.
    const result = await this.app.changeMemory(change);
    this.saving = false;
    if (result.status !== "saved") { this.renderPage(); return; }  // The form stays, so nothing typed is lost.
    this.closeForm();
    this.renderPage();
    if (result.result === "exists") this.app.toast("That is already in your memory.", "memory");
  }

  // ---- Editing the whole file

  async freshen() { const data = await this.app.storage.loadMemory(); if (!data.offline) this.app.memory.setData(data); }

  startEdit() {
    if (this.data.readOnly) return;
    this.mode = "edit"; this.conflict = null;
    this.draft = this.started = this.lines().join("\n");
    this.base = this.data.revision;
    this.renderEditor();
    const area = this.body.querySelector("[data-mem-text]");
    area?.focus(); area?.setSelectionRange(0, 0);
    if (area) area.scrollTop = 0;
  }

  renderEditor() {
    const area = this.body.querySelector("[data-mem-text]"), place = area ? [area.selectionStart, area.scrollTop] : null;
    this.actions.innerHTML = `<button type="button" class="soft-button" data-mem-action="dictate" title="Your browser may send your voice to its own online speech service">${icon("mic")}<span>Dictate</span></button><button type="button" class="soft-button" data-mem-action="time">${icon("clock")}<span>Add time</span></button><button type="button" class="soft-button quiet" data-mem-action="close-file"><span>Cancel</span></button><button type="button" class="action-btn primary" data-mem-action="save-file">Save</button>`;
    this.body.innerHTML = `<div class="mem-editor">
      ${this.conflict ? `<div class="mem-conflict" role="alert"><p><b>Your memory was changed in another app.</b> The other version is on the right. Nothing is saved until you choose.</p><button type="button" class="action-btn" data-mem-action="use-disk">Use the other version</button><button type="button" class="action-btn primary" data-mem-action="keep-mine">Save mine instead</button></div>` : ""}
      <label><span>This is a plain text file on your computer, Memory.md, in AATA's Data folder.</span><textarea data-mem-text spellcheck="true"></textarea></label>
      <section aria-label="${this.conflict ? "The other version" : "Preview"}"><span>${this.conflict ? "The other version" : "Preview"}</span><div class="md" data-mem-preview></div></section>
    </div>`;
    const fresh = this.body.querySelector("[data-mem-text]");
    fresh.value = this.draft;
    if (place) { fresh.focus(); fresh.setSelectionRange(place[0], place[0]); fresh.scrollTop = place[1]; }
    this.preview();
  }

  preview() {
    const host = this.body.querySelector("[data-mem-preview]");
    if (!host) return;
    clearTimeout(this.previewTimer);
    const draw = () => { const text = this.conflict ? this.conflict.text : this.draft; host.innerHTML = renderMarkdown(text.slice(0, 60000)) + (text.length > 60000 ? "<p>The preview stops here. The whole file is still saved.</p>" : ""); };
    if (host.childElementCount) this.previewTimer = setTimeout(draw, 160); else draw();
  }

  type(what) {
    const area = this.body.querySelector("[data-mem-text]");
    if (!area) return;
    if (what === "dictate") { this.app.startVoiceCapture({ target:area, append:true }); return; }
    const stamp = new Intl.DateTimeFormat([], { month:"short", day:"numeric", hour:"numeric", minute:"2-digit" }).format(new Date());
    area.focus();
    area.setRangeText(`[${stamp}] `, area.selectionStart, area.selectionEnd, "end");
    this.draft = area.value; this.preview();
  }

  async save() {
    if (this.saving) return;
    this.saving = true;
    const result = await this.app.storage.postMemory("file", { text:this.draft, base_revision:this.base });
    this.saving = false;
    if (result.status === "conflict") { this.conflict = result.data; this.renderEditor(); return; }
    if (result.status !== "saved") { this.app.toast(result.message || "AATA could not save that.", "error"); return; }
    this.app.memory.setData(result.data);
    this.discard();
    this.actions.innerHTML = "";
    this.render();
    this.app.toast("Memory saved.", "success");
  }
}

// ---- Tools --------------------------------------------------------------------------------

// Every tool once. "main" ones are on the screen; the rest are under More tools, the "Advanced" ones in
// a fold of their own. Search finds them all. Rarely used commands are not listed but can be typed.
export const TOOLS = [
  { id:"upload-quiz", icon:"paperclip", name:"Quiz me on a file", about:"Upload notes or a PDF and answer questions on it", words:"test study upload pdf practice", main:true },
  { id:"pomodoro", icon:"clock", name:"Focus timer", about:"Work, then a short break", words:"pomodoro study time", minutes:[25, 50], main:true },
  { id:"strict_day_plan", icon:"route", name:"Plan my day", about:"Puts your tasks into times for today", words:"schedule planner", main:true },
  { id:"graph_open", icon:"curve", name:"Graph", about:"Draw functions and compare them", words:"plot math function calculator", main:true },
  { id:"formula", icon:"sigma", name:"Formula", about:"Write maths neatly and copy it", words:"latex equation math", main:true },
  { id:"globe_open", icon:"globe", name:"Globe", about:"Find a country or place", words:"map geography country location", main:true },
  { id:"file_upload", group:"Study", name:"Upload a file", about:"Ask about it, or have it explained", words:"pdf notes document" },
  { id:"sci_dashboard", group:"Study", name:"Study overview", about:"Your tasks, topics and files together", words:"dashboard progress" },
  { id:"timer", group:"Plan", name:"Timer", about:"", words:"countdown minutes alarm clock", minutes:[5, 10, 25], custom:true },
  { id:"tasks_open", group:"Plan", name:"My tasks", about:"The list, in the chat", words:"to do todo homework" },
  { id:"sci_next_action", group:"Plan", name:"What should I do next?", about:"", words:"suggest priority important first" },
  { id:"comparison_open", group:"Look up", name:"Compare two things", about:"", words:"versus table difference" },
  { id:"claim_verify_open", group:"Look up", name:"Check a claim", about:"", words:"fact true false verify" },
  { id:"research", group:"Look up", name:"Wikipedia research", about:"Several articles, with sources", words:"web search article" },
  { id:"export", group:"This chat", name:"Save chat as a file", about:"", words:"export download markdown" },
  { id:"clear-chat", group:"This chat", name:"Clear chat", about:"Closes its cards too", words:"delete empty new" },
  { id:"diagnostics_open", group:"Help", name:"System check", about:"What is working and what is not", words:"problem error help ollama" },
  { id:"stats_open", group:"Advanced", name:"App numbers", about:"Models, mode and counts", words:"stats counts" },
  { id:"route_audit_open", group:"Advanced", name:"Command log", about:"How AATA understood you", words:"debug audit" }
];

export function findTools(query = "") {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return TOOLS.filter(tool => words.every(word => `${tool.name} ${tool.about} ${tool.words} ${tool.group || ""}`.toLowerCase().includes(word)));
}

class ToolsScreen {
  constructor(app) { this.app = app; this.query = ""; this.more = this.advanced = false; }

  mount(body, actions) {
    this.body = body; this.query = "";
    actions.innerHTML = `<label class="search-box">${icon("search")}<input type="search" data-tool-search aria-label="Find a tool" placeholder="Find a tool"></label>`;
    actions.addEventListener("input", event => { this.query = event.target.value.trim(); this.render(); });
    actions.addEventListener("keydown", event => { if (event.key === "Enter") this.body.querySelector("button")?.click(); });
    body.addEventListener("click", event => {
      const button = event.target.closest("[data-tool]");
      if (button) void this.app.runTool(button.dataset.tool, Number(button.dataset.minutes));
    });
    body.addEventListener("toggle", event => { if (event.target.matches("[data-more]")) this.more = event.target.open; if (event.target.matches("[data-advanced]")) this.advanced = event.target.open; }, true);
    body.addEventListener("submit", event => { event.preventDefault(); void this.app.runTool("timer", Number(event.target.elements.minutes.value)); });
    this.render();
  }

  row(tool) {
    const inside = `${tool.main ? `<span class="tool-icon">${icon(tool.icon)}</span>` : ""}<span class="tool-words"><b>${esc(tool.name)}</b>${tool.about ? `<small>${esc(tool.about)}</small>` : ""}</span>`;
    if (!tool.minutes) return `<button type="button" class="tool-row" data-tool="${tool.id}">${inside}</button>`;
    return `<div class="tool-row with-times">${inside}<span class="tool-times">${tool.minutes.map(minutes => `<button type="button" class="mini-action" data-tool="${tool.id}" data-minutes="${minutes}" aria-label="${esc(tool.name)}, ${minutes} minutes">${minutes} min</button>`).join("")}${tool.custom ? `<form><input name="minutes" type="number" min="1" max="480" inputmode="numeric" placeholder="15" aria-label="Your own minutes" required><button type="submit" class="mini-action">Start</button></form>` : ""}</span></div>`;
  }

  render() {
    if (!this.body?.isConnected) return;
    if (this.query) {
      const found = findTools(this.query);
      this.body.innerHTML = `<div class="tools-page">${found.length ? `<div class="tool-list">${found.map(tool => this.row({ ...tool, main:false })).join("")}</div>` : `<p class="mem-empty big">No tool matches that. You can also ask for it in the chat.</p>`}</div>`;
      return;
    }
    const rest = TOOLS.filter(tool => !tool.main && tool.group !== "Advanced"), advanced = TOOLS.filter(tool => tool.group === "Advanced"), groups = [...new Set(rest.map(tool => tool.group))];
    this.body.innerHTML = `<div class="tools-page"><div class="tool-main">${TOOLS.filter(tool => tool.main).map(tool => this.row(tool)).join("")}</div>
      <details class="tool-more" data-more${this.more ? " open" : ""}><summary>More tools</summary><div class="tool-groups">${groups.map(group => `<section><h3>${esc(group)}</h3>${rest.filter(tool => tool.group === group).map(tool => this.row(tool)).join("")}</section>`).join("")}</div>
      <details class="tool-advanced" data-advanced${this.advanced ? " open" : ""}><summary>Advanced</summary><div class="tool-groups"><section>${advanced.map(tool => this.row(tool)).join("")}</section></div></details></details></div>`;
  }
}
