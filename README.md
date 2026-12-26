<div align="center">

# session-progress

**A live progress band for long Claude Code tasks, and a short summary when they finish.**

[![License: MIT](https://img.shields.io/badge/license-MIT-4eba65)](LICENSE)
[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-d97757)](https://docs.claude.com/en/docs/claude-code/plugins)
[![Surfaces: terminal, desktop](https://img.shields.io/badge/surfaces-terminal%20%7C%20desktop-5c5c5c)](#good-to-know)

<img src="docs/demo.gif" alt="session-progress following a six-step plan in Claude Code: the live band, its tool calls and files changed opened one at a time, then the summary with the files changed and the call that failed" width="900">

</div>

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install session-progress --marketplace VAlux/claude-session-progress
```

Answer `y` to add the marketplace, then pick a scope. The user scope loads it in every session. It starts working in the current session right away.

The desktop app's Code tab has no `/plugin` command. Install it from a terminal at the user scope, and the local sessions the desktop app starts load it too.

## At a glance

### While Claude works

Ask Claude for something that takes a while, say *"Implement plan.md step by step"*, and after a few seconds a band appears above the prompt:

<img src="docs/band-live.png" alt="The live band: the step in progress, a bar with ~50s left, counts of calls, rounds, files and reads, the cost and tokens on the right, and the reported items ticked off below" width="900">

Read it top to bottom:

- **`Write wordfreq.py counting`**: the step Claude is on now, as Claude reported it.
- **`2/7 items · 13s`**: how many of the reported items are done, and how long the turn has run.
- **The bar and `~50s left`**: how much of the work is behind it, and the countdown for the rest.
- **`⚒ 3 calls  ↻ 2 rounds  ✎ 2 files +14 −1  ⌕ 1 read`**, on the left: what the turn has done so far: tool calls, rounds (model requests), files changed with lines added and removed, and files read. Each number is drawn bright and its unit dim.
- **`⇅ $0.10 · 66k in · 1.2k out`**, on the right where the bar ends: what it has cost so far, then the tokens in and out. Once there is a countdown, it also says what the turn will likely cost in all: `⇅ $0.31 of ~$0.70 ($0.55–0.95) · 210k in`. Click any count to see the list behind it.
- A failed call shows in red at the right of the top row (`⚠ 1 failed`), next to the clock, rather than among the counts.
- **`↳ editing plan.md`**: what is running right now.
- **The steps**: ✓ done, ○ still to do, and a dot that breathes (`· • ●`) beside the one in progress.

### When it finishes

<img src="docs/band-summary.png" alt="The summary: Task complete with a full green bar, then labelled rows: one failed call, four files changed with their line counts opened, the work, the cost and tokens, the tools used, and the first estimate against how long the turn took" width="900">

The bar fills and turns green, and the band becomes a summary: `✓ Task complete`, then one labelled row per topic, in a fixed order:

```
failed   1 call
changed  4 files +156 −11
work     15 calls · 10 rounds · 1 read
cost     $0.22 · estimated ~$0.18 ($0.14–0.25) · 367k in (89% cached) · 5.1k out · claude-sonnet-5-5
tools    Edit 8 · Write 3 · Bash 3 · Read 1
time     estimated ~20s for 2 items · took 38s · re-planned (+6 −1) → a few seconds left at 4s
```

A row with nothing to say is left out, and from the second turn on a `session` row adds the session's totals. Each count is still a button that opens its list under its row. The summary goes away when you send your next prompt.

### How the countdown is worked out

The countdown doesn't guess from the clock. It counts the work Claude has said is left and prices each piece by what similar pieces took before:

1. **What is left.** Claude reports its remaining items through the mod's `progress` tool, each sized small, medium or large (`s`, `m`, `l`). A task list counts too.
2. **How many rounds each needs.** A round is one model request plus the tools it ran. The mod remembers how many rounds items of each size took in your past turns: say a medium item took 4 rounds and a small one 1½.
3. **How fast rounds go right now.** If this turn's rounds take about 15 s each, then two medium items and one small one are (4 + 4 + 1½) × 15 s ≈ **2m 20s**.
4. **Commands it has timed.** An item that is just running a command, like `npm test`, uses how long that command took the last times it ran in this project.
5. **How your past turns compared.** Once 5 turns are on record, if they tend to take 1.3× their first estimate, because work turned up that the first list didn't name, the time left is scaled to match: **~3m left (2–4m)**.
6. **As items finish**, how they compared with their own estimates corrects the rest, and the range narrows.

Steps 5 and 6 form a loop that runs across turns. When a turn ends, the mod keeps its first estimate (before any correction) beside how long the turn took, and works the correction out again from the last 50 of those pairs:

<img src="docs/calibration-loop.png" alt="The self-calibration loop. During a turn: work left becomes a raw estimate (rounds per size times this turn's pace), which is calibrated (time times bias, range widened) and shown as the countdown. After the turn: the raw first estimate and the time it took go into a log row, the calibration is recomputed from the last 50 rows (5 or more needed), and its bias and widen feed the next turn's calibration." width="900">

The log keeps the estimate from before the correction on purpose. If it kept the corrected one, each row would only record what the last correction missed. The correction would then shrink, and turns would start running long again.

Nothing is sent anywhere: what it learns stays in a small file under your Claude Code configuration folder. The details are in [How long is left](#how-long-is-left).

## What it shows

| | |
| --- | --- |
| **While Claude works** | A comet spinner (a bright dot and its fading tail sweeping across three cells) and the step Claude is on, an animated bar, elapsed time, and a row of counts, each with its own icon. On the left, the work: ⚒ calls, ⑂ subagents, ↻ rounds (model requests), ✎ files changed with the lines added and removed, ⌕ files read. On the right, ⇅ the estimated cost in USD, then tokens in and out; with a countdown, the cost, the total it is heading for and its range, then tokens in (see [What it will cost](#what-it-will-cost)). A failure (⚠) sits in red at the right of the top row. Below them, what is running right now. |
| **When you click a count** | Its details open under the row (see [Details](#details)). Click it again to close them. |
| **When the steps are known** | The headline names the step in progress, and the bar moves toward the end as the countdown runs down. The items Claude reports are listed under the bar with ✓ done, ○ to do, and a breathing dot beside the one in progress. A task list's are not, because Claude Code already draws its own. Up to 5 show, around the one in progress; the rest are counted, those before them on a `+N done` row above and those after them on a `+N more` row below. Press either row to list every step, up to the room the band has, and `▴ show fewer` to fold them again. |
| **How long is left** | Once Claude has said what is left, the bar's label counts it down: `~4m left (3–6m)`, then `~1m 30s left`, then `a few seconds left`. It turns amber with `↑` for a few seconds when the estimate grows. When the plan changes, the bar moves to where the new estimate puts it, back or forward, and the label names the change (`+2 items · ~6m left ↑`). See [When the plan changes](#when-the-plan-changes). |
| **When Claude waits on subagents** | While the only calls Claude is waiting on are the subagents it started this turn, and after a turn that ends while they still run, the headline says *Waiting for N subagents* (not *Task complete*) and the head row counts them done out of started: `2/5 subagents`. With two or more, the bar fills by that share, moving on as each one answers, and its label is the longest countdown among those still running. One with no countdown yet does not hide the others', and with none at all the label is empty. A single subagent's wait follows its own countdown instead. Under the bar, each subagent gets a row, in the order they started: `● Write migration · general-purpose · 3/6 items ▰▰▰▱▱▱ · ~2m left ↳ editing db.ts`. A row shows how many of the subagent's tasks or reported items are done, the first number counting the finished ones and the small bar filled to the same share, its own countdown while it has one (else its calls and time so far), and, dim at the end, what it is doing now. It is drawn as the counts are: the name strong while it runs, numbers bright and their units dim, the small bar's fill in the accent (green once it answered), and the countdown in the accent, amber with `↑` for a few seconds after it grows. A running subagent's mark pings like sonar, a ring spreading from the dot and fading (`● ◉ ◎ ○`), each row a beat after the one above, so it is not mistaken for the breathing dot of the step in progress. A finished subagent's row says how long it took (`✓ Explore auth flow · 12 calls · took 1m 05s`), and ■ or ✗ marks one that was interrupted or failed. When they do not all fit, the finished ones fold into a `✓ N done` row first, then the running ones past the room into `+N more`. Press a subagent's row to list its steps under it (its tasks, or the items it reported): up to five, the one in progress in view and breathing, with `+N done` and `+N more` for the rest. Press it again to fold them. One is open at a time, and the other rows fold first to make room for it, always keeping a row of their own or a count. Narrow, a row keeps the name and the time left. Subagents an earlier turn started are not counted, unless the turn has ended with them still running. A turn that sends subagents to the background and ends at once gets the band too, 8 seconds in for two or more subagents (as for a plan of two or more steps) and 20 for one. It stays through Claude's short turns between their answers and goes away when the last one answers. |
| **In a subagent's transcript** | Open a subagent from the tasks list and the band follows that subagent alone: its current task or activity, its own task list or report, its countdown and bar, its tool calls, files, tokens and time. When it answers, the band says *Subagent complete*. A subagent that ends its turn while background work it started still runs (a test suite in a background shell, say) is not complete: its band keeps moving, its row says *Waiting on background work*, and the main wait goes on counting it, until the engine lets it go or it answers again. A subagent the band never saw (one that started before the mod loaded) gets no band, rather than the main one's. |
| **When the band is narrow** | From 70 to 99 columns, rounds and reads fold behind one `⋯ 2 more` button that opens them on a row of their own, and the output tokens and the cost forecast's range drop. Under 70 columns each count is its icon and number (`$0.31/~$0.70` for the cost), subagents fold too, and the top row keeps only the clock. A failure is never folded. |
| **When it finishes** | The bar fills and turns green, or amber if you interrupted it, or red on an error. The summary is a ledger of labelled rows: `failed` (drawn like the rest, so one failed call does not read as a failed turn), `changed`, `work` (calls, subagents, rounds, reads, tasks), `cost` (the estimated cost in USD, what the first forecast said it would be when the turn has a `time` row, tokens in and out with the cache share, the model), `tools` (the most-used ones), `time`, how long the first estimate said the turn would take against how long it took (`estimated ~7m (4–10m) · took 7m 40s`, when the turn had a countdown and ended with nothing left running; after a re-plan it also says what changed, see [When the plan changes](#when-the-plan-changes)), and, from the second turn on, a `session` row of totals, cost included. It leaves the turn's time to Claude Code's own closing line (`Brewed for 5m 59s`). |
| **On your next prompt** | The summary goes away. |

## Details

Each count under the bar is a button. Click it, or focus the band with `ctrl+x tab` and press Enter on it, and the band lists what is behind it. One list is open at a time, and it stays open across turns until you click the count again.

| Count | What it lists |
| --- | --- |
| ⚒ calls | A tally by tool, then the latest calls: ✓ done, ◐ running, ✗ failed (with why), and how long each took |
| ⑂ subagents | Each subagent the turn started: its description and type, its calls, output tokens and time, and what it is doing now |
| ✎ files | Each file changed, by name, with the lines added and removed (`a.ts  +12 −3`). Two files with one name show their folder too. Shell commands that changed files they don't name are listed first (`+ shell changes it can't name: git merge`) |
| ⌕ read | The files read, side by side |
| ↻ rounds | Time spent in the model and in tools, then each model request: the tools it called, its tokens and its time |
| ⇅ tokens | The estimated cost, input split into fresh, cache read and cache write, output per step, the context at the last step, and the model |
| ⚠ failed | Each failed call, a subagent's marked with ⑂, and why it failed |
| ☰ tasks | In the summary: the task list, with ✓ ◐ ○ |

A list shows its latest rows, with a `+N earlier` (or `+N more`) row when others do not fit. Press that row to list them all, up to the room the band has, and press `▴ show fewer` to go back. Closing the list or opening another one starts it capped again.

The summary keeps the finished turn's details, so you can open them after the turn ends. Line counts come from each edit's own patch. A notebook edit, or a rewrite of a file too large to diff, has no line count, and its file reads `changed` instead.

Files changed through Bash count too, as far as the command's text tells: a redirect, `tee`, `sed -i`, `perl -pi`, `rm`/`mv`/`cp`, `git mv`/`rm`/`restore`, and a Python, Node or Ruby script that writes a literal path. These read `changed`. Some commands change files without naming them: `git merge`, `git checkout` of a branch, `git stash pop`, `prettier --write`, a script that writes a path it computes. After one of those, the count reads `3 files changed (+ shell edits)`, or `files changed by shell` when that is all the turn changed, because the real number may be higher.

## How progress is measured

| Source | What the countdown counts |
| --- | --- |
| Claude's own report, through the mod's `progress` tool | The items Claude says are left, each sized `s`, `m` or `l`, or named by the command that running is the item. Claude Code draws nothing for them, so the band lists them under the bar, each with its estimate. |
| A task list (`TodoWrite`, or `TaskCreate` / `TaskUpdate`) | The tasks not yet done, the one in progress by what is left of it |
| None of these | A soft streak sweeps the track. There is nothing to count down, so it does not invent a number, and the bar carries no label: the clock is on the row above. |

A report wins over a task list for the countdown; the rows under the bar and the `2/5 tasks` count keep following a task list when there is one. A task list that is still unfinished carries over to the next turn, and a finished one is cleared; a report belongs to its turn. A subagent's own task list or report never replaces the main one, but a subagent can still mark the main session's tasks done. Its own drives its own band instead.

Markdown files are never read for progress, whatever checkboxes they hold. A file's `- [ ]` boxes may be a plan's steps, but just as often they are a story's acceptance criteria, a pull request checklist or a README's to-do list, which nobody ticks; read as a plan, such a file took over the band's rows for the rest of the session. Only Claude knows which lines are work, so the band follows what Claude reports, with or without any other plugin installed. When Claude works through a plan file, it reports the plan's steps like any other work.

The mod adds two lines to the system prompt: one asking Claude to keep a task list when a task has several known steps, one asking it to report what is left with the `progress` tool when it has not, starting with its first tool calls. How to report is left to the tool's own description, which Claude sees anyway: items of a few words, `done` rather than the whole list again, sent with the first tool calls of the next item and for one item at a time (a `done` for several items at once cannot tell how long each took, so none of them is learned), and no last report once the work is done, since the turn ending closes the last item. Claude does not always follow that line, so a turn that reaches 5 tool calls with no report or task list gets one reminder, attached to that call's result, which the transcript does not show. Claude also often works through its reported items without saying they finished, which leaves the first one shown in progress throughout; so once a report has stood unchanged with items still listed for 3 rounds when the item in progress is size `s`, 6 when it is `m`, unsized or a command, or 8 when it is `l`, the next call gets one reminder that names the item shown in progress and asks Claude to send `done` if it finished, unless it is about to answer. Each new report can bring one such reminder.

## How long is left

Each item is worked out in rounds (a model request and the tools it ran), from how many rounds items of its size took in your past turns (built-in guesses until there are some), times how long this turn's rounds take. History stores rounds, not seconds, so a slower model or a higher effort changes the pace, not the history. A `run` item's estimate is that command's own measured time in this project: the band times every foreground Bash call. As the turn goes, how its finished items compared with their estimates corrects the rest. When Claude answers with one item still listed, that item counts as finished when the answer began.

The range, `(3–6m)`, comes from how much those past times varied. It narrows as items finish. The bar moves at the speed that reaches the end with the countdown and waits at 97% until the turn ends.

### When the plan changes

The bar stands for the share of the turn done, were the estimate right: the time so far against the time so far plus the time left. Between changes it moves on at the countdown's speed. When the plan changes, the bar is put back on that share, which moves it back when work was added and forward when work was dropped:

- **A plan change** is a report that adds items or drops items below the one in progress, or a task list that gains tasks or drops unfinished ones (while no report leads the countdown). Finishing items, ticking tasks or clearing done ones is progress, not a change.
- **A drift** is when the estimate has moved far enough on its own (the pace, a long command) that the bar is more than 10 points off that share. The bar is put back then too. Smaller drifts are left alone, so the bar does not jitter with every round.

On the terminal, a bar that moves back drops at once, and the part it gave back stays amber for a moment, then drains away. A bar that moves forward eases up, and the part it gained glows, then fades. The desktop shows the same spans at its redraws, once a second: the part given back in amber, the part gained in a lighter tint, both gone within a second or two. For 5 seconds the label names the change, `+2 items`, `−1 task` or `re-planned` (for both), with `↑` in amber when the estimate grew or `↓` in green when the bar moved forward. On a narrow terminal the change is dropped from the label before the range is.

The summary's `time` row still compares the first estimate with how long the turn took, but once the plan has changed, that gap is mostly the work that was added, so the line says so. It adds how many items the first estimate was for, how many re-plans there were (the line leaves the count out after just one) with the items they added and dropped in all, and the estimate the last re-plan led to, as time left at the point it came:

```
time     estimated ~2m for 3 items · took 17m 00s · re-planned 2× (+7 −1) → ~4m left at 13m 00s
```

A plan change the first estimate already covered (one made before there was any estimate) is not counted. Without re-plans the line reads as it always has. The log the countdown checks itself against keeps the first estimate either way, since work that turns up later is part of what it learns to expect.

### When a plan is approved

Approving a plan (leaving plan mode through Claude's `ExitPlanMode`) does not end the turn, but the estimate until then was for the planning. So the countdown starts over instead of counting the implementation as work added: the planning's items, its first estimate and its re-plans are dropped, finished tasks leave the count, the bar empties, and Claude is asked for the steps left. A task list is estimated again once the round after the approval is over, since that round usually rewrites it. The clock, the counts and the cost still cover the whole turn.

The summary's `time` row then holds the new estimate against the implementation alone, and says how long the turn had run before it, your reading of the plan included:

```
time     estimated ~5m for 6 items · took 7m 10s after 11m 20s of planning · re-planned (+1) → ~2m left at 4m 30s
```

The log keeps the implementation's time too, so planning does not teach the countdown to expect longer work. The round that waited for your approval is left out of the pace. A plan you turn down changes nothing, and neither does leaving plan mode with the keyboard, which no tool call tells the band about.

It also checks itself against your past turns. Each turn's first estimate is kept beside what the turn took, and once 5 turns are on record, the last 50 correct the estimates that follow: the time left is scaled by how much longer (or shorter) turns took than first estimated, often because work turned up that the first list did not name, and the range is widened or narrowed until about 6 turns in 10 would have landed inside it. With few turns on record the correction counts for less, and within a turn it gives way to the turn's own items as they finish. It applies to the time left as a whole, not to each item's own estimate, and leaves a command's measured time as it is.

There is no countdown before Claude has said what is left — a report or a task list — while a subagent the turn waits on has none (with two or more waited on, while none of them has one), once Claude reports nothing left yet keeps working, and once an item runs far past its range (twice its top) with no report for 12 rounds.

### What it will cost

The forecast turns the time left into rounds, at the mean time this turn's rounds have taken, and prices each one at the model's list prices. A round reads the whole prompt again from the cache, adds to it, and writes an answer, so each costs a little more than the one before. How much a round adds and writes comes from this turn's rounds so far, leaning on your past turns' while there are few. A command's measured time costs nothing but the round that starts it. The forecast total is what the turn has spent plus all of that, and its range is the countdown's range, priced the same way.

It moves when a round finishes or the plan changes, rather than each second: a long command takes time, but spends nothing. While Claude waits on subagents, what each has left adds up, where their times overlap. There is no forecast without a countdown, for a model with no known price, or once the turn has ended. What background subagents spend after that is still counted, in the session's totals and, for the turn that started them, in the summary.

The summary's `cost` row compares the first forecast with the whole bill, subagents included. After a re-plan it gives the total that led to instead of the range:

```
cost     $1.08 · estimated ~$0.70 → ~$1.10 after re-plan · 1.2M in (93% cached) · 14k out · claude-opus-5-5
```

### What it remembers

What it learns is kept in the mod's own store, a JSON file under your Claude Code configuration directory: samples per size, the last 10 run times of each command per project, kept by a hash of the command rather than its text, and each turn's first estimate, as shown and before that correction, against what followed (the last 200), which is what the correction is worked out from, and how its accuracy can be judged on your own turns. It also keeps the first cost forecast against what the turn cost, the tokens of the last 200 rounds of main turns and of subagents, and the last 500 finished items: each one's size, time, rounds and tokens, with the model's name and whether a subagent did it, and nothing of what the work was. The items change no estimate yet (see [Develop](#develop)). Each report is a tool call Claude makes alongside its others: tens of output tokens, and no extra model request. The tool's definition also adds a few hundred input tokens to each request, and a report Claude sends on its own costs a round. Most of those were a last `done` sent just before the answer, which is why Claude is asked to skip it. Each reminder, when a turn gets one, is under 100 input tokens. Its rows are hidden from the transcript.

## When it appears

Quick answers and short Q&A never show the band. It appears once a turn has run:

| | |
| --- | --- |
| 20 s, with at least 3 tool calls | ordinary multi-step work |
| 8 s, with a task list or report of 2+ steps | planned work, which shows sooner |
| 45 s | anything that runs long |

The thresholds are the constants at the top of [`hooks/register.tsx`](hooks/register.tsx).

While the band shows, Claude Code's own spinner line (`Sauteing… (12s, 300 tokens)`) is hidden, since the band's head row has the clock and its stats the tokens. Before the band appears, after the turn, while you have collapsed the band, and in VS Code, the spinner is drawn as usual, and it stays whenever it names a state in place of its word. A subagent's spinner is always left alone. Set `spinner` to `keep` to always see it.

## Settings

Change it in `/config`, or with `claude plugin configure session-progress`.

| Setting | Values | What it does |
| --- | --- | --- |
| `stepRows` | **`auto`**, `always`, `never` | When the band lists the steps under its bar. `auto` lists the items Claude reports, since Claude Code draws its own task list. `always` lists task lists too, and `never` lists nothing. |
| `eta` | **`on`**, `off` | Whether the band counts down the work left. `off` registers no tool, adds no prompt line, records nothing, and the bar shows the share of a task list done. |
| `spinner` | **`auto`**, `keep` | Whether Claude Code's spinner line shows while the band does. `auto` hides it then, and only then; `keep` always shows it. |

To make the band your only task view, hide Claude Code's own list with `ctrl+t` and set `stepRows` to `always`.

## Good to know

- It draws in the terminal and in the desktop app. The desktop band is drawn as the app draws its own controls rather than in terminal characters: a slim bar as wide as the band, three dots that light in turn as its spinner, small icons for each status and count, and smaller type for the counts and notes. Its bar moves on with each redraw, once a second, instead of shimmering, and the finish lands at once instead of easing in. The VS Code extension and the mobile app have no band above the prompt, so they show nothing extra.
- Costs, and the forecast of them, are estimates: each model step's tokens at Anthropic's list prices (the table at the top of [`hooks/frames.ts`](hooks/frames.ts)), subagents included. A model missing from the table adds nothing and has no forecast, and a plan's discount or a different provider's rate is not reflected.
- The countdown is an estimate: early on it rests on few items and Claude's own sizing, and the summary's `time` row shows how far off it was, and how far the plan changed on the way.
- A command's learned time includes any wait for you to approve it, so a run you approved slowly reads long until later runs push it out. A refused command is never learned.
- Collapse the band at any time with `ctrl+x ctrl+a`, or with the `[-]` mark at its right edge; Claude Code's spinner line comes back until you open it again.
- A bug in the mod never blocks a tool call: its tool hook passes the call through if it fails.
- It shares the space above the prompt: another mod's band there (factory-floor's strip, say) is drawn above it, not hidden.
- It is built on Claude Code's function-hooks plugin API, which is in early access and may change between releases.

## Develop

```sh
git clone https://github.com/VAlux/claude-session-progress
claude --plugin-dir ./claude-session-progress     # load the working copy for one session
claude plugin validate ./claude-session-progress
claude plugin test ./claude-session-progress
```

The mod times items by rounds, but a round that reads one file and one that writes 300 lines take very different times. Whether timing them by their tokens would do better is a question for your own turns, so the mod records each finished item, and a script (Node 22.15 or later) guesses each one both ways from those before it:

```sh
node --experimental-strip-types scripts/compare-time-models.mts
```

The time model should change only if tokens cut the usual error by at least 15% over at least 50 items, with a range that holds about as many of them.

| Path | What it holds |
| --- | --- |
| [`hooks/register.tsx`](hooks/register.tsx) | The hooks: turn and tool tracking, task lists, the system-prompt lines, the band |
| [`hooks/details.ts`](hooks/details.ts) | What each count opens onto: the per-call, per-file and per-step records, line counting, and the detail rows |
| [`hooks/eta.ts`](hooks/eta.ts) | The countdown: pace, each item's spread, the total, the fill, and what a loop learns |
| [`hooks/cost.ts`](hooks/cost.ts) | The cost forecast: the countdown's time as rounds, and what each round costs |
| [`hooks/samples.ts`](hooks/samples.ts) | What finished items and rounds spent, as the store keeps it |
| [`hooks/evaluate.ts`](hooks/evaluate.ts) | The comparison of time models behind [`scripts/compare-time-models.mts`](scripts/compare-time-models.mts) |
| [`hooks/report.ts`](hooks/report.ts) | The `progress` tool, its prompt line, and reading reports into a work list |
| [`hooks/history.ts`](hooks/history.ts) | The countdown's samples in the mod's store |
| [`hooks/frames.ts`](hooks/frames.ts) | Bar and spinner frames (terminal cells; the desktop bar's runs and spinner), formatting |
| [`hooks/icons.ts`](hooks/icons.ts) | The desktop band's icons, as small SVG images (line icons adapted from [Lucide](https://lucide.dev), ISC) |
| [`types/index.d.ts`](types/index.d.ts) | The mod's state contract |
| [`tests/`](tests) | Behaviour tests, run with `claude plugin test` |

The demo in [`docs/`](docs) was recorded with [VHS](https://github.com/charmbracelet/vhs) from [`docs/demo.tape`](docs/demo.tape). The two band screenshots under [At a glance](#at-a-glance) are frames cut from it.

## License

[MIT](LICENSE)
