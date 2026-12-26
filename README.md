# Rare Breed

Animal trivia where the **rarest correct answer wins**. Name an animal that fits the question. The fewer other people who gave the same answer, the more points you get. A sister game to [Squad Depth](https://github.com/isakarnareinarsson-blip/squad-depth).

Play: https://isakarnareinarsson-blip.github.io/rare-breed/

- **Daily challenge:** five questions, the same for everyone, one attempt, with a leaderboard
- **Team round:** ten questions on one phone, with your best score saved on that phone
- Answers count in English or Danish
- Two wrong guesses and the animal gets away, but you still see the rarest and most-picked answers
- **That should count:** saves a guess you think is right so it can be checked, and gives the try back, once per question

## Run it on your computer
```bash
npx serve .
```
Then open the address it prints (usually http://localhost:3000). It uses the live database, so guesses count.

## Project layout
| File | What it does |
|---|---|
| `index.html` | Page structure |
| `style.css` | All styling |
| `app.js` | Game logic and calls to the database |
| `supabase/migrations/` | Database setup, questions and accepted answers, run in order |

The starting pick counts are estimates based on how well known each animal is. Real answers add to them.
