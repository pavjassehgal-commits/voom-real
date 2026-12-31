# Publication timing

MARA's words have to be true on the day a post goes out. `lib/voom/publication.ts` decides that with rules, without another AI request. It is the only place these rules live.

## Where it applies

| Path | What happens to words that are untrue on the day |
| --- | --- |
| Weekly Plan, new idea, campaigns written by MARA | One correction, then refused. A saved post stays as it was; a campaign action keeps its plain draft. |
| Post and Story picture generation | One more answer is asked for, then refused before the picture is made. Credits go back. |
| Quick video plan | Refused before the video is made. |
| Creative Studio | Sent back to the director with the reason, for the plan and for every later cut. A plan still wrong after its last round is refused. The date is the one the post had when planning started. |
| Automatic approval | Held for the owner's review. |
| Moved posts, suggested words | The owner is told. Nothing is blocked or rewritten. |
| Campaign posts the owner edits | A note is added to the reasons to look again. |
| Campaign posts the owner writes | Not checked. |

What the owner asked for (business description, goal, weekly note, brief, the post itself) is theirs and is never refused.
Saved-post notes and the approval hold do not read the Brand Kit, so an occasion named only there can still raise a doubt.

## Known limits, for future work

1. **English only.** Occasions, greetings, weekdays and written dates are read in English. Arabic, French or any other wording passes unchecked. Adding a language means adding its names and phrases next to the English ones and running `tests/publication-timing-engine.test.mjs` for it.
2. **Dates kept by hand.** The runtime cannot work these out reliably, so they come from published calendars and end: Lunar New Year after 2030, Diwali and Holi after 2029. Past the last year the date counts as unknown and is never guessed. Extend the `listed({...})` tables before then.
3. **Moon-sighted dates.** Ramadan, both Eids, Islamic New Year and Mawlid follow the Umm al-Qura calendar and may differ by a day locally. A day either side is allowed, and a promised date is only asked to be softened.
4. **Occasions without dates.** Songkran, Oktoberfest, Mardi Gras, Passover, Rosh Hashanah, Yom Kippur, Nowruz, Vesak, Mid-Autumn, Onam, Pongal, Navratri, Raksha Bandhan, Ashura, Laylat al-Qadr, Isra and Miraj, Orthodox Christmas and Orthodox Easter may be mentioned, never claimed to be here or near.
5. **Bank holidays** are recognised but never checked: they differ by country, region and year.
6. **Occasions with no name in the table** are noticed only when written like "World … Day", "National … Day" or "International … Day".
7. **Country** is read from what the business says about itself. With none named, a claim is refused only when it is right nowhere.
8. **Timezone** falls back to Asia/Dubai when a business has none saved.
9. **Words only.** Seasonal emoji and what a picture or clip shows are not checked.

To add an occasion, add one entry to `MOMENTS`. The coverage test fails until that occasion also has a hand-written date in the test table.
