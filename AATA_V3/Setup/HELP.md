# AATA help

The longer answers. To download and start AATA, follow the [front page](../../README.md) first.

- [What AATA does](#what-aata-does)
- [What goes online](#what-goes-online)
- [What is kept](#what-is-kept)
- [What the setup does](#what-the-setup-does)
- [The security warning](#the-security-warning)
- [Fixing problems](#fixing-problems)
- [Update AATA and keep your data](#update-aata-and-keep-your-data)
- [Uninstall](#uninstall)
- [Files AATA can read](#files-aata-can-read)
- [Other AI models](#other-ai-models)
- [School schedule](#school-schedule)
- [For people changing the code](#for-people-changing-the-code)
- [Wikipedia](#wikipedia)

## What AATA does

- **Tasks:** tell AATA what you have to do, such as `bio lab due friday` or `I have to finish the map and email
  my coach`. Tasks show under Today on Home and on the calendar, where you can tick them off. You can also change
  them by typing: `mark bio lab as done`, `move bio lab to monday`, `rename ...`, `delete ...`, or `undo` to take the
  last change back.
- **Calendar:** a full screen with a month and a week, for tasks, events and things that repeat.
- **Memory:** one text file, `Memory.md`, that you can read and change in the app or in any text editor. AATA uses the
  parts that fit your question. It asks before it saves something you only mentioned; `remember that ...` saves it
  straight away.
- **Tools:** focus timer, day plan, graphs, formulas, a globe, quizzes from your files and more. The main ones are in
  front, search finds the rest, and typing a tool's name in the chat opens it too.

AATA uses two AI models. They run on your own computer through a free program called Ollama, with no account or key
needed:

- **SAGE** (`gemma2:2b`): quick answers
- **VERA** (`llama3.1:8b`): deeper explanations and research

AATA picks between them, or you can choose one in the **AI** menu at the top. With **Both**, SAGE answers and then VERA
takes a second look at that answer. A second look is not a guarantee: any AI answer can be wrong, so check facts that
matter.

## What goes online

The AI's answers are always written on your computer, but these features need outside information. Except for Speak and
Dictate, they run only when you turn Web on (next to the input), press **Use web once** or **Allow once**, or type a
command such as `/web` or `/research` (typing the command counts as your permission for that one request).

- **Looking things up:** AATA looks things up on Wikipedia, through Wikipedia's own free public service. With Web on,
  ask an ordinary factual question such as `why do volcanoes erupt`, or type `look up photosynthesis`. Questions about
  you, maths, code, writing and your tasks are not looked up. If there is no good article, the AI answers from its own
  knowledge and says so. Your search words go to Wikipedia; for a longer question, an AI model on your computer may
  first turn them into likely article names. The answer is written on your computer from the articles found, and it
  names and links to them. AATA does not search the rest of the web.
- **Research** (`/research`): VERA turns your request into up to 3 Wikipedia searches and reads up to 3 articles. Your
  saved memory, tasks, calendar and chat are not used to write the searches.
- **What it cannot look up yet:** live news, prices, sports scores, the time in other places, test dates and deadlines,
  videos and other websites. Wikipedia is not live, so AATA says so when it spots a request like that. It can miss an
  unusual wording, and the AI can still make mistakes, so check important facts in the linked article.
- **Waiting:** Wikipedia lets AATA ask 10 times a minute. After several lookups in a row, the next one can take up to a
  minute longer.
- **Weather:** the place name goes to Open-Meteo. Temperatures are in Fahrenheit; Settings has a Celsius switch.
- **Reading a web link you paste:** AATA downloads that one page straight from its website, only when you ask it to with
  Web on, or when you press **Use web once** or **Allow once**. "Read" shows the page's text; "summarize", "explain" or
  "quiz me on" plus the link gets an answer written on your computer from that text. It cannot see your screen or your
  browser tabs, and it cannot read pages that need a sign-in.
- **Speak and Dictate buttons:** these use your browser's own speech service, which may send your voice to the browser's
  maker (such as Google for Chrome). Do not use them if you do not want that.

Setup also needs the internet, to download whatever your computer is missing.

## What is kept

Your data is not part of the download, so a fresh copy starts empty. It lives on your computer in `AATA_V3/Data/`, which
git ignores.

Your last chat is kept in your browser on this computer and is not sent anywhere, so reloading the page does not lose it
and **Continue last chat** on Home opens it again. Only the words come back, not the cards. **Clear chat** removes it.
On a computer you share, clear the chat before you leave.

## What the setup does

It checks your computer first and shows what you have, what is missing, how big each part is and how much free space you
have. **Nothing is downloaded until you type a letter and press Enter:**

- `Y`: download everything that is missing, then start AATA.
- `B`: only the basics, without the AI (a small download). This choice shows only when the basics are missing too.
- `N`: download nothing.

What it can add:

- **Python** (the language AATA is written in): if you already have a suitable one (3.12 to 3.15, also from Homebrew,
  Anaconda or uv), AATA uses it and downloads no other. If not, it puts a private copy inside AATA's own folder. Your
  own Python and your settings are not changed.
- **AATA's packages** (small parts it needs): kept inside AATA's own folder.
- **Ollama** (the program that runs the AI): used if you have it. If not, the official version from ollama.com is
  installed like any other app. It may open its own window; on a Mac it may ask for your password to add its `ollama`
  command, and you can say no to that.
- **AI models** (about 6.5 GB together): only the missing ones are downloaded, by Ollama.

Python and Ollama are checked before they are used: Python by its published checksum, and Ollama by its maker's
signature. AATA's packages are not checked in that way. They come from PyPI (pypi.org, the usual place for Python
packages) through Python's own installer, pip, over a secure connection, and AATA does not compare them with a checksum
or signature of its own.

**Space and memory:** everything needs about 9 GB of free space on a Mac or 14 GB on Windows. 16 GB of memory or more is
best: `llama3.1:8b` needs about 8 GB free while it runs, and answers are slower on a computer without a fast graphics
chip. The AI needs macOS 14 or newer on a Mac. On Windows, AATA needs Windows 10 (version 1803) or newer.

**If the AI download stops,** double-click the start file again soon: within an hour it continues. After that, Ollama may
delete the unfinished model and start that one again.

**Windows:** the Windows setup has been tried on one Windows computer so far, and it worked. Please
[report any problem](https://github.com/ashiqthameem/AATA/issues) you see.

## The security warning

AATA is a free student project and is not signed by Apple or Microsoft, so your computer cannot tell who made it. The
warning is normal for files like this, but it is a real warning: only continue if you downloaded AATA from
[its own GitHub page](https://github.com/ashiqthameem/AATA). The files are plain text, so you can open and read them
first.

### Mac

These steps are for macOS 15 or newer; older versions are similar.

1. Double-click the file. macOS says it was not opened. Choose **Done**, not Move to Trash.
2. Open **System Settings > Privacy & Security** and scroll down to **Security**.
3. Next to the message about the file, click **Open Anyway**. The button is there for about an hour after step 1.
4. Confirm, and enter your Mac password if it asks.

macOS may also ask if Terminal can use the folder AATA is in. AATA needs that to read its own files.

### Windows

- If you see **Open File - Security Warning**, choose **Run**.
- If you see **Windows protected your PC**, choose **More info**, then **Run anyway**.
- If **Smart App Control** blocks it, there is no way to allow one file. Do not turn off your computer's protection for
  AATA; use another computer.

On a school or work computer, these choices may be switched off. Ask whoever manages it.

## Fixing problems

If something goes wrong, the window stays open and says what happened. It is always safe to double-click the start file
again.

- **No internet, or the network blocks it:** some school networks block these downloads. Try another one.
- **Another program is using port 8000 or 5500** (numbers AATA needs on your computer): close any other AATA window, or
  restart the computer. AATA never closes other programs.
- **AATA cannot save files in its own folder:** move the whole folder to Documents.
- **A folder name has a `/`, `:` or `;` in it:** rename that folder without it.
- **The AI does not fit on the disk:** the window says how much space is needed. AATA works without its AI until then.
- **"Terminate batch job (Y/N)?" on Windows:** this can show after you press Control+C to stop AATA. Type `Y` and press
  Enter.

### If the AI does not answer

AATA says what is wrong and shows the command that fixes it.

- Ollama is not running: open the Ollama app, or run `ollama serve`.
- A model is missing: double-click the start file again and answer `Y`, or run the command shown.

Tasks, calendar, timers and memory still work without the AI.

### Still stuck?

Open the [Issues page](https://github.com/ashiqthameem/AATA/issues) and say whether you use Mac or Windows, what you did,
and what the window said. Anyone can read it, so leave out your name, passwords and other personal information.

## Update AATA and keep your data

1. Stop AATA. Download the new ZIP and unzip it, but do not delete the old folder yet.
2. Copy the `Data` folder from the old `AATA_V3` folder into the new `AATA_V3` folder.
3. Double-click the start file in the new folder. The small parts are set up again; Ollama and the models are not
   downloaded again.
4. Check that your tasks are there, then delete the old folder.

## Uninstall

1. Press **Clear chat** in AATA to remove your last chat from the browser. Then stop AATA and delete its folder. This
   also deletes your AATA data, so copy `AATA_V3/Data` first if you want it. The private Python and AATA's packages are
   inside the folder, so they go too.
2. If you do not use Ollama for anything else, remove the two models first with `ollama rm gemma2:2b` and
   `ollama rm llama3.1:8b`. Then, on Windows, uninstall Ollama in Settings > Apps. On a Mac, quit Ollama and move it from
   Applications to the Trash; the hidden folder `.ollama` in your home folder holds its models and settings.

## Files AATA can read

AATA reads up to the first 80 pages of a PDF, or 30 pages of a scan, and says so when a file has more. If a PDF is
locked with a password, save a copy without the password and upload that.

**Only on a Mac for now:**

- reading scanned PDFs. On Windows, use a PDF with text you can select.
- reading a class schedule from a picture. On Windows, add your classes in the calendar.
- the desktop window. On Windows, AATA opens in the browser.

## Other AI models

You can use other Ollama models by setting `AATA_SAGE_MODEL` or `AATA_VERA_MODEL` before starting AATA. Use models that
run on your computer: Ollama also offers online ones with "cloud" in the name, and AATA refuses those. `OLLAMA_URL`
should stay on this computer too; if you point it at another computer, your questions are sent there.

## School schedule

The A/B block-schedule features read your district calendar and course plans from
`AATA_V3/Data/AATA_SchoolCalendar.json` and `AATA_CoursePlans.json`. A fresh install has neither;
[`AATA_V3/Tests/fixtures/`](../Tests/fixtures/) holds samples showing the format.

## For people changing the code

- `AATA_V3/App/start_aata.command` (or `start_aata.bat`) does the same setup and start, but shows the logs and restarts
  the backend when a file changes.
- `start_aata_desktop.command` opens AATA in its own window. This works on a Mac only; on Windows, use the browser.
- The setup itself is in [`AATA_V3/Setup/`](./).
- To run the tests: `cd AATA_V3/Tests && npm test`.

## Wikipedia

Article text comes from Wikipedia and is shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). If you reuse it, credit the article. AATA is not
connected to or approved by Wikipedia.

The code, fonts, icons and map data AATA includes from other projects are listed with their licences in
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
