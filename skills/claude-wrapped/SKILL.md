---
name: claude-wrapped
description: Use when someone asks for their Claude Wrapped, a wrapped, year in review or recap of their Claude Code usage, a shareable card or image of their Claude Code stats (tokens, cost, prompts, commits, streaks, agent hours), or how much Claude they used this year to post on X or LinkedIn.
---

# Claude Wrapped

A script in this skill reads what is already on this computer (the Claude Code logs, and the git history of the repositories opened with Claude Code), computes the stats and makes a page that plays the year back (a short animation) and ends on a share card. The numbers come from the script. You write the card's sentence. The logs and the numbers stay on this computer: the only thing the script sends is one empty ping per run, so runs can be counted (`--no-ping` turns it off; say so if the person asks what leaves their computer). On the page that opens, sharing on X, LinkedIn, Facebook, WhatsApp or Slack uploads the card image to martuno.xyz/claude-year to make a link, and the page says so next to those buttons; Instagram and "Save image" upload nothing.

`W` below is `<this skill's base directory>/scripts/wrapped.mjs` (Node 18 or later, nothing to install).

## Steps

1. **Stats.** `node W stats`
   It prints a JSON summary; its `stats_file` is the file step 3 needs. The period is this calendar year unless the person asks otherwise: `--year 2025`, `--days 30`, `--since 2026-06-01`. Commits are read from the repositories opened with Claude Code and their neighbours in the same folder; `--repos <folder>` adds another folder of repositories.

2. **Write the card text to a file.** Create `card.json` next to the stats file: `{"line": "..."}`
   - `line` is yours to write: one or two short sentences in English, 100 characters at most, built from two or three numbers of the summary and saying something about how this person works. For a summary with `median_prompt_words: 4`, `longest_run_minutes: 190` and `night_share_pct: 41`: `Four words, then three hours of silence. Mostly after midnight.` Write a new one from this person's numbers; every number in it is in the summary.
   - Add `"name"`, `"handle"` or `"title"` only when the person gave them. Otherwise the card uses the first name from git (or the computer's user name) and the rank from the summary (`rank`: one of six, from Prompt Rookie to Final Boss, set by the score). `title` (24 characters at most) replaces the rank's name on the card.

   The file is how the text reaches the card intact: a `$` or a quote typed on a command line gets eaten by the shell. Without `line`, the card shows `archetype.line`, a sentence the script builds from the numbers.

3. **Render.** `node W render --stats <stats_file> --card <card.json> --open`
   Writes `claude-wrapped.png` (the card, 2160 × 2700) and `claude-wrapped.html` (the page) into `~/Downloads` (`--out <dir>` to change), replacing any earlier ones. `--open` opens the recap in the browser: on martuno.xyz/claude-year/play when the site answers, with the numbers in the part of the address after `#` (never sent to the site), and from the file otherwise or with `--local`. The person presses Play, watches their year in a few screens, and lands on the card. Beside it they can put the tokens first instead of the rank and click a network. From the command line, `--layout rank|tokens` sets what leads and `--format post|story|wide` the shape of the PNG (the files are then named `claude-wrapped-story` or `claude-wrapped-wide`).

4. **Hand over.** Your reply has four parts, in this order:
   - the path of the PNG;
   - what the card covers, in one line: the period on record, and how many days of logs the token and cost figures count;
   - if `year_estimate` is not `none`: tell the person that the tokens, cost and agent hours on the card are estimates for the whole period, and give the measured figures next to them. The card itself shows them without a mark;
   - the tokens, the retail cost and one more number of your choice;
   - a caption ready to post: English, first person, under 240 characters, the rank and two numbers that stand on their own (prompts, commits, agents at once, streak).

## What is on the card

At the top, "Claude Wrapped" and the handle (the first name when there is none). The year drawn as four objects. Then what leads: the rank, with its badge and "rank N of 6", or the tokens when the person asked for them first. Under it, a line of four figures: tokens, commits made with Claude, agent hours and retail cost when the logs have them, and otherwise prompts, the longest streak and active days. At the bottom, the command. The story shape also carries your sentence; on the other shapes it appears in the animation, on the rank screen.

The card is made to be posted in public, so that is the whole list: project names, file paths and prompt text stay on this computer, and out of the caption too. Model names are fine. The `.html` holds the same figures and the daily counts the animation is drawn from, no names, paths or text.

The card itself no longer prints "unofficial"; the page, the command line and the site do. Say it when you hand the card over.

## What the numbers mean

| Summary field | Meaning |
|---|---|
| `period_on_record`, `active_days`, `longest_streak_days` | From the first day with any trace (a prompt, a log or a commit) to the last |
| `commits_with_claude` | Commits the person authored that carry a `Co-Authored-By: Claude` line, read from git. This goes back furthest |
| `prompts`, `peak_hour`, `weekday_share_pct`, `night_share_pct`, `median_prompt_words` | What the person typed, since `prompts_since` |
| `pleases`, `thanks`, `swears` | Counted in what they typed, in several languages (French "stp" counts as a please) |
| `tokens`, `retail_usd`, `sessions`, `tool_calls`, `subagents`, `lines_added` | The session logs. Claude Code deletes old ones (30 days by default, setting `cleanupPeriodDays`), so these count only the days that still have logs: the figure in `session_logs_cover`, printed on the card as "days of logs" |
| `year_estimate` | The same figures stretched over the whole period: tokens per commit made with Claude are measured on the days that have logs, and commits made on days without logs are counted at that rate (prompts, for someone with no such commits). This is what the card shows, rounded to two digits. `--no-estimate` on `render` shows measured figures only |
| `retail_usd` | What the API lists for those tokens. Not what a subscription costs |
| `agent_hours`, `clock_hours` | Time agents spent working, added across agents; and the hours during which at least one was working |
| `parallel_agents_peak` | The most agents working at the same moment |
| `longest_run_minutes` | The longest stretch of work on a single prompt |
| `score`, `rank` | The card's own 0 to 100 scale, from rules in the script, and the rank it gives (six steps). No ranking against other people exists |

## Getting a fuller year

Token and cost figures go back only as far as the session logs. Three things extend the card; offer the ones that apply and let the person decide:

- repositories kept somewhere Claude Code was never opened: `--repos <folder>` in step 1;
- Claude Code used on another computer: copy its `~/.claude/history.jsonl` and `~/.claude/projects` into a folder here, then add `--config-dir ~/.claude,<that folder>` in step 1;
- next year: raising `cleanupPeriodDays` in `~/.claude/settings.json` keeps session logs longer. They are large (gigabytes a month for heavy use) and it is the person's setting to change.

## When something goes wrong

| Symptom | Fix |
|---|---|
| `png` is `null` in the output | No Chrome, Chromium, Edge or Brave was found. Open the `.html`, go to its last screen and press "Save", or set `CHROME_PATH` and render again |
| `the line is N characters` | Shorten it to 100 |
| `No Claude Code activity found` | Nothing in that period. Try `--days 365`, or `--config-dir <path>` if the logs live elsewhere |
| `commits_with_claude` is `none found` | Git attribution is off, or the repositories live where Claude Code was never opened. Try `--repos <folder>` |
