# Claude Wrapped

Your year with Claude Code as a share card: tokens, retail cost, commits made with Claude, prompts, agent hours,
a profile and one sentence. Unofficial. Everything is computed on your computer; nothing is uploaded.

<p>
  <img src="https://raw.githubusercontent.com/martinvion/claude-year/main/docs/card-ink.jpg" width="32%" alt="A Claude Wrapped card, ink theme">
  <img src="https://raw.githubusercontent.com/martinvion/claude-year/main/docs/card-paper.jpg" width="32%" alt="A Claude Wrapped card, paper theme">
  <img src="https://raw.githubusercontent.com/martinvion/claude-year/main/docs/card-blueprint.jpg" width="32%" alt="A Claude Wrapped card, blueprint theme">
</p>

Sample cards, made-up numbers.

## Get yours

```bash
npx claude-year
```

That is the whole thing. A few seconds later the card (2160 × 2700 PNG) is in `~/Downloads`, open, and on macOS
already copied to the clipboard so you can paste it into a post (`--no-open` does neither). Needs Node 18 or
later, and Chrome, Edge or Brave to draw the image. Built and tested on macOS; Linux and Windows are untested.

Ten looks: `npx claude-year --theme luxe` (or `paper`, `signal`, `cobalt`, `lime`, `blueprint`, `aurora`, `ember`,
`neon`; `ink` is the default, `all` renders the ten). Add your handle with `--handle @you`.

## With Claude Code, as a skill

Clone this repository, link the skill, and ask Claude for "my Claude Wrapped": Claude writes the sentence on the
card itself.

```bash
git clone https://github.com/martinvion/claude-year && cd claude-year
ln -s "$PWD/skills/claude-wrapped" ~/.claude/skills/claude-wrapped
```

## What it reads

- `~/.claude/history.jsonl`: what you typed. Prompts are only counted.
- `~/.claude/projects/**/*.jsonl`: session logs, for tokens, cost and agent time. Claude Code deletes them after
  30 days unless `cleanupPeriodDays` is raised, so those figures cover the days that still have logs.
- The git history of the repositories you opened with Claude Code and of their neighbours in the same folder
  (plus `--repos <folder>`): the commits you authored with a `Co-Authored-By: Claude` line. This is what lets the card go back over the whole year.

No text, project name or file path is kept or shown.

## Layout

- `skills/claude-wrapped/SKILL.md`: what Claude follows
- `skills/claude-wrapped/scripts/wrapped.mjs`: stats and rendering, no dependency
- `skills/claude-wrapped/assets/card.html`: the card layouts and themes
- `skills/claude-wrapped/assets/fonts/`: Inter, Instrument Serif, JetBrains Mono (SIL OFL 1.1)

## Not affiliated

An independent project, not made or endorsed by Anthropic. The score is the card's own scale, not a ranking.

MIT licence. Fonts under the SIL Open Font License 1.1.
