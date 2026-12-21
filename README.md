# Claude Wrapped

Your year with Claude Code, played back and put on a share card: a rank and its badge, tokens, commits made with
Claude, agent hours, retail cost and one sentence. Unofficial. Your logs and your numbers stay on your computer.
Two things can leave it: an empty ping when the command runs, so runs can be counted, and the card image when you
share it with a link.

<p>
  <img src="https://raw.githubusercontent.com/martinvion/claude-year/main/docs/card.jpg" width="25%" alt="A Claude Wrapped card, post shape">
  <img src="https://raw.githubusercontent.com/martinvion/claude-year/main/docs/card-story.jpg" width="17.5%" alt="A Claude Wrapped card, story shape">
  <img src="https://raw.githubusercontent.com/martinvion/claude-year/main/docs/card-wide.jpg" width="55%" alt="A Claude Wrapped card, wide shape">
</p>

Sample cards, made-up numbers. More at [martuno.xyz/claude-year](https://martuno.xyz/claude-year).

## Get yours

```bash
npx claude-year
```

That is the whole thing. A few seconds later it shows your numbers and waits for Enter, then your recap opens in
your browser at [martuno.xyz/claude-year/play](https://martuno.xyz/claude-year). It plays your year in a few short
screens: your tokens, your biggest months, the commits you made with Claude, the hours your agents worked, your
rush hour, your four stats and your rank. The last screen is your card. Beside it you choose what leads (your rank
or your tokens) and click a network. X, LinkedIn, Facebook, WhatsApp and Slack get a link that shows the card by
itself; Instagram gets a story image saved to your downloads.

The page comes from the site, but your numbers are not sent to it: they travel in the part of the address after
`#`, which a browser never transmits, and the page removes them from the address bar once it has read them. Offline,
or with `--local`, the same page opens from a file in `~/Downloads`.

No network takes an image from a share button, which is why most of them get a link. To make it, the card image is
uploaded to [martuno.xyz/claude-year](https://martuno.xyz/claude-year); the page says so next to the buttons. What
is sent: two images of the card, its title, its sentence and the name on it. It stays 120 days, it is not listed
anywhere, and you get a link that removes it. If the site cannot be reached, the image is copied instead and you
paste it. "Save image" under the card uploads nothing, and `CLAUDE_YEAR_SITE= npx claude-year` turns links off
altogether.

The 4:5 card (2160 × 2700 PNG) is also written to `~/Downloads` and, on macOS, already copied to the clipboard
(`--no-open` skips the page and the clipboard). Needs Node 18 or later, and Chrome, Edge or Brave to draw the
image. Built and tested on macOS; Linux and Windows are untested.

From the command line: `--layout tokens` to lead with the tokens instead of the rank, `--format story` or
`--format wide` for another shape of the image written to `~/Downloads`, `--handle @you` to sign it.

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

## What it sends

- **One empty ping per run**, to martuno.xyz, so runs can be counted. It carries no statistic, no name and no
  identifier: only whether this looks like the first run on this computer. `--no-ping`, `CLAUDE_YEAR_NO_PING=1`
  or `DO_NOT_TRACK=1` turns it off, and the command says so when it runs.
- **The card image**, only when you share on a network with a link (see above).

The site counts its page views with Cloudflare Web Analytics, which sets no cookie.

## The year is partly an estimate

Claude Code deletes session logs after about a month, so tokens, cost and agent hours can only be measured on
the days that still have logs. Commits go back over the whole year. The card works out how many tokens went with
each commit made with Claude on the measured days, and counts every commit made on a day without logs at that
rate (if you have no such commits, it does the same with prompts). Estimated figures are rounded to two digits.
The card shows them like any other figure; the command line prints what was measured next to what was estimated.
`--no-estimate` shows measured figures only.

## Layout

- `skills/claude-wrapped/SKILL.md`: what Claude follows
- `skills/claude-wrapped/scripts/wrapped.mjs`: stats and rendering, no dependency
- `skills/claude-wrapped/assets/card.html`: the page: the animation, the card in its three shapes, the share buttons
- `skills/claude-wrapped/assets/fonts/`: Inter, JetBrains Mono (SIL OFL 1.1)
- `site/`: the home page, the page that plays the recap and the share links at martuno.xyz/claude-year (a
  Cloudflare Worker). Not part of the npm package

## Not affiliated

An independent project, not made or endorsed by Anthropic. The rank comes from the card's own score: six steps,
from Prompt Rookie to Final Boss. It is not a ranking against other people.

MIT licence. Fonts under the SIL Open Font License 1.1.
