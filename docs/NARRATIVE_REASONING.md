# Narrative reasoning standard (26 Dec 2026)

Owner direction: match reasoning must feel authentic and be very easy to
understand, with facts and clear reasoning — not a surface stat dump.

## The standard

Every point follows **fact -> what it means -> risk -> verdict**, in simple
human words. Only verified supplied data (form, table, home/away goals for
and against, top scorers, head-to-head, named absences, quoted odds). Never
invent tactics, injuries, lineups or motivation. No stock phrases ("on
paper", "this fixture pits", "those records point to", "lively contest").

- `matchPreview`: 2 short paragraphs, about 110–160 words (was 120–200).
- `reasoning`: about 55–90 words (was 60–110), ending in a clear verdict
  naming the pick exactly, with the main risk named honestly.

## Before / after (Newcastle v Manchester City, supplied facts only)

Before: "Newcastle welcome a Manchester City side six points above them in
the Premier League table: City are second on 31 points, while Newcastle are
seventh on 25. City have scored 13 goals in seven away league games, while
Newcastle have conceded 11 in eight at home. Those attacking records point
to a lively contest…"

After: "City have the better attack, scoring 13 in seven away games with
Haaland already on 13, so Newcastle will defend for long spells. But City
also give chances away, nine conceded in those seven, and Newcastle score
enough at home, 10 in eight, for Barnes and company to trouble them. The
risk is a tight game where Newcastle sit in and the second goal never
comes. Both teams to score makes more sense than forcing a City win."

## Cost: no increase, small decrease

- No extra model call. Validation (`src/lib/ai/narrativeLint.ts`) is local
  and deterministic, and a lint finding never rejects a draft or triggers a
  retry — stat-dump/stock sentences are removed only when enough honest
  prose remains; verdict/risk/grounding findings are log warnings.
- Prompt: the editorial block shrank from 5,756 to 2,835 characters
  (~730 fewer input tokens per call at ~4 chars/token; the system prompt is
  cached, so the saving is mostly cache-write and uncached providers).
- Output: targets cut by ~40 words of preview and ~20 words of reasoning
  per pick (~80 fewer output tokens at the top of the range).
- Pick selection, gates, confidence and prices are untouched.

## Checks

`npm run check:narrative-reasoning` — before/after fixture, lint removal,
verdict/risk/ungrounded-number detection, prompt length and wiring.
