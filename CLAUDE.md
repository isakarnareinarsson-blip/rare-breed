# Rare Breed: notes for Claude

Animal version of Squad Depth (`~/code/squad-depth`). Same rules, separate questions and leaderboard.

- Vanilla HTML/CSS/JS, no build step. Hosted on GitHub Pages from `main`: a push goes live, so ask first.
- Shares a Supabase project with Squad Depth, Relic Hunt and Coil. Everything here is prefixed `zoo_`; do not touch other tables.
- The browser can read `zoo_questions` only. Answers must never be readable before a question is closed.
- `zoo_leaderboard` is read-only so the Trysil app can fetch it with GET.
- Only the publishable key may appear in client code.
- Database changes are SQL files in `supabase/migrations/`.
- The daily draw skips questions from the previous 4 days, so keep at least 25 active questions.
- Remove test players and test picks after testing: there is only the live database.
