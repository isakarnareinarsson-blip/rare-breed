/* Rare Breed: animal rarity trivia (vanilla JS + Supabase JS v2). */

// ───────────────────────── Configuration ─────────────────────────
// Supabase dashboard > Connect (or Settings > API Keys).
// Use the publishable key (or the older "anon" key). Both are safe to ship
// in a public page. NEVER put the secret / service_role key here.
const SUPABASE_URL = 'https://jyyzhvyblfpovyxzsqgi.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_cKLNSIwyWlMJ1t3iAhu4IQ_ixoxQHij';

const MAX_WRONG_GUESSES = 2;    // second wrong guess on a question = it gets away
const ROUND_LENGTH = 10;
const RECENT_LENGTH = 15;       // questions this phone tries not to repeat in the next round
const JACKPOT_LABEL = 'Unicorn';
// ──────────────────────────────────────────────────────────────────

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const views = ['loading', 'start', 'error', 'question', 'result', 'leaderboard', 'round'];
  const el = {
    home: $('home-btn'),
    scoreboard: $('scoreboard'),
    progress: $('progress'),
    totalScore: $('total-score'),
    dailyForm: $('daily-form'),
    username: $('username-input'),
    dailyStart: $('daily-start'),
    startFeedback: $('start-feedback'),
    leaderboardLink: $('leaderboard-link'),
    roundStart: $('round-start'),
    roundFeedback: $('round-feedback'),
    errorTitle: $('error-title'),
    errorBody: $('error-body'),
    errorRetry: $('error-retry'),
    prompt: $('prompt'),
    form: $('guess-form'),
    input: $('guess-input'),
    submit: $('guess-submit'),
    feedback: $('feedback'),
    skip: $('skip-btn'),
    appeal: $('appeal'),
    appealHint: $('appeal-hint'),
    flag: $('flag-btn'),
    reveal: $('reveal-btn'),
    resultPrompt: $('result-prompt'),
    resultCard: $('result-card'),
    resultJackpot: $('result-jackpot'),
    resultAnswer: $('result-answer'),
    resultLine: $('result-line'),
    resultDetail: $('result-detail'),
    resultPct: $('result-pct'),
    resultPoints: $('result-points'),
    trail: $('trail'),
    resultTables: $('result-tables'),
    rarestList: $('rarest-list'),
    mostPickedList: $('most-picked-list'),
    next: $('next-btn'),
    boardTitle: $('board-title'),
    boardLine: $('board-line'),
    board: $('board'),
    boardRound: $('board-round'),
    boardRefresh: $('board-refresh'),
    roundTitle: $('round-title'),
    roundLine: $('round-line'),
    recap: $('recap'),
    roundAgain: $('round-again'),
    roundHome: $('round-home'),
    jackpotName: $('jackpot-name'),
  };

  const state = {
    mode: null,          // 'daily' | 'round'
    pool: [],            // every active question { id, prompt }
    dailyIds: [],        // today's five, kept out of team rounds
    // The questions being played: { id, prompt, wrong, flagged, last_wrong, done, answer, points }.
    // flagged = "That should count" has been used on it.
    questions: [],
    index: 0,
    score: 0,
    busy: false,
    username: '',
  };

  let db = null;

  // ───────────────────────── Small helpers ─────────────────────────

  // localStorage can be unavailable (private mode); the game works without it.
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* ignore */ } },
  };

  // A random id for this browser. It ties a leaderboard name to this device for the day.
  function deviceToken() {
    let token = store.get('rb_token');
    if (!token) {
      token = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'rb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      store.set('rb_token', token);
    }
    return token;
  }
  const TOKEN = deviceToken();

  function show(name) {
    for (const v of views) $('view-' + v).hidden = v !== name;
    window.scrollTo(0, 0);
  }

  function shuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function ordinal(n) {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return n + 'th';
    return n + (['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  }

  // Keep ranges like "2008–09" on one line.
  function noBreak(text) {
    return text.replace(/(\d[–-])(\d)/g, '$1⁠$2');
  }

  function formatPct(pct, pickCount) {
    if (pickCount === 0) return '0%';
    if (pct < 0.1) return '<0.1%';
    return (pct >= 10 ? Math.round(pct) : pct.toFixed(1).replace(/\.0$/, '')) + '%';
  }

  function setMessage(target, text, cardClass) {
    target.textContent = '';
    if (!text) return;
    if (cardClass) {
      const card = document.createElement('span');
      card.className = cardClass;
      card.setAttribute('aria-hidden', 'true');
      target.append(card);
    }
    const msg = document.createElement('span');
    msg.textContent = text;
    target.append(msg);
  }

  async function rpc(name, args) {
    try {
      const { data, error } = await db.rpc(name, args);
      if (error) console.error(error);
      return error ? null : data;
    } catch (e) {
      console.error(e);
      return null;
    }
  }

  function currentQuestion() {
    return state.questions[state.index];
  }

  function isLastQuestion() {
    return !state.questions.some((q, i) => i > state.index && !q.done);
  }

  // False once the player has left the question, for example while an answer was on its way.
  function isStillOn(question) {
    return state.mode !== null && question === currentQuestion() && !$('view-question').hidden;
  }

  function updateScoreboard() {
    el.scoreboard.hidden = false;
    const place = `uestion ${state.index + 1} of ${state.questions.length}`;
    el.progress.textContent = state.mode === 'daily' ? 'Daily: q' + place : 'Q' + place;
    el.totalScore.textContent = state.score;
  }

  function setBusy(busy) {
    state.busy = busy;
    el.submit.disabled = busy;
    el.skip.disabled = busy;
    el.flag.disabled = busy;
    el.reveal.disabled = busy;
    el.submit.textContent = busy ? 'Checking…' : 'Lock in answer';
  }

  function showError(title, body, canRetry) {
    el.scoreboard.hidden = true;
    el.errorTitle.textContent = title;
    el.errorBody.textContent = body;
    el.errorRetry.hidden = !canRetry;
    show('error');
  }

  // ───────────────────────── Theme ─────────────────────────

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    store.set('rb_theme', theme);
    for (const radio of document.querySelectorAll('input[name="theme"]')) {
      radio.checked = radio.value === theme;
    }
  }

  // ───────────────────────── Start screen ─────────────────────────

  async function init() {
    el.jackpotName.textContent = JACKPOT_LABEL;
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

    if (SUPABASE_URL.includes('YOUR_SUPABASE') || SUPABASE_ANON_KEY.includes('YOUR_SUPABASE')) {
      showError('Connect your Supabase project',
        'Open app.js and replace SUPABASE_URL and SUPABASE_ANON_KEY with the values from your Supabase project, then reload.', false);
      return;
    }
    if (!window.supabase) {
      showError('The Supabase library did not load',
        'Check your connection or any content blocker, then try again.', true);
      return;
    }
    db = db || window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    show('loading');
    const [{ data: questions, error }, daily] = await Promise.all([
      db.from('zoo_questions').select('id, prompt').eq('is_active', true),
      rpc('zoo_daily_challenge', {}),
    ]);

    if (error || !questions) {
      console.error(error);
      showError('Could not load the questions',
        'The game could not reach its database. Check your connection and try again.', true);
      return;
    }
    if (questions.length === 0) {
      showError('No questions yet', 'Add at least one active question in Supabase, then reload.', true);
      return;
    }
    if (!daily) {
      showError('The daily challenge is not set up yet',
        'Run the files in supabase/migrations, then reload.', true);
      return;
    }

    state.pool = questions;
    state.dailyIds = daily.question_ids || [];
    showStart();
  }

  function showStart() {
    state.mode = null;
    el.scoreboard.hidden = true;
    el.username.value = store.get('rb_username') || store.get('sd_username') || '';
    setMessage(el.startFeedback, '');
    setMessage(el.roundFeedback, '');
    show('start');
  }

  // ───────────────────────── Daily challenge ─────────────────────────

  async function startDaily(event) {
    event.preventDefault();
    const name = el.username.value.trim();
    if (name.length < 2) {
      setMessage(el.startFeedback, 'Type a name of at least 2 characters for the leaderboard.');
      el.username.focus();
      return;
    }

    el.dailyStart.disabled = true;
    const data = await rpc('zoo_start_daily', { p_username: name, p_token: TOKEN });
    el.dailyStart.disabled = false;

    if (!data) {
      setMessage(el.startFeedback, 'Could not start the challenge. Check your connection and try again.');
      return;
    }
    if (data.status !== 'ok') {
      setMessage(el.startFeedback, data.message);
      el.username.select();
      return;
    }

    state.mode = 'daily';
    state.username = data.username;
    state.score = data.score;
    state.questions = data.questions;
    store.set('rb_username', data.username);

    const firstOpen = state.questions.findIndex((q) => !q.done);
    if (data.finished || firstOpen === -1) {
      showLeaderboard();          // already played today
      return;
    }
    state.index = firstOpen;
    showQuestion();
  }

  async function showLeaderboard() {
    el.scoreboard.hidden = true;
    el.board.textContent = '';
    el.boardLine.textContent = 'Loading…';
    show('leaderboard');
    el.boardTitle.focus({ preventScroll: true });

    const data = await rpc('zoo_leaderboard', {});
    if (!data) {
      el.boardLine.textContent = 'Could not load the leaderboard. Check your connection and refresh.';
      return;
    }

    const entries = data.entries || [];
    const mine = entries.find((e) => state.username && e.username.toLowerCase() === state.username.toLowerCase());
    if (mine) {
      el.boardLine.textContent = `${mine.username}, you scored ${mine.score} and sit ${ordinal(mine.rank)} of ${entries.length}. A new five arrives tomorrow.`;
    } else if (entries.length) {
      el.boardLine.textContent = `${entries.length} ${entries.length === 1 ? 'player has' : 'players have'} finished today's five.`;
    } else {
      el.boardLine.textContent = '';
    }

    if (entries.length === 0) {
      const li = document.createElement('li');
      li.className = 'board__empty';
      li.textContent = "Nobody has finished today's challenge yet. Be the first.";
      el.board.append(li);
      return;
    }
    for (const entry of entries) {
      const li = document.createElement('li');
      if (entry === mine) li.className = 'is-yours';
      const rank = document.createElement('span');
      rank.className = 'board__rank';
      rank.textContent = entry.rank;
      const name = document.createElement('span');
      name.className = 'board__name';
      name.textContent = entry.username;
      const score = document.createElement('span');
      score.className = 'board__score';
      score.textContent = entry.score;
      li.append(rank, name, score);
      el.board.append(li);
    }
  }

  // ───────────────────────── Team round ─────────────────────────

  function recentIds() {
    try {
      const ids = JSON.parse(store.get('rb_recent'));
      return Array.isArray(ids) ? ids : [];
    } catch (e) { return []; }
  }

  function rememberQuestion(id) {
    const ids = recentIds().filter((other) => other !== id);
    store.set('rb_recent', JSON.stringify([...ids, id].slice(-RECENT_LENGTH)));
  }

  // Ten random questions. Ones this phone has not had lately go first, then the longest ago.
  function roundQuestions() {
    const recent = recentIds();
    const deck = shuffle(state.pool.filter((q) => !state.dailyIds.includes(q.id)));
    deck.sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id));      // not recent = -1
    return shuffle(deck.slice(0, ROUND_LENGTH)).map((q) => ({ id: q.id, prompt: q.prompt }));
  }

  function startRound() {
    const questions = roundQuestions();
    if (questions.length === 0) {
      showStart();
      setMessage(el.roundFeedback, 'There are no questions left outside today\'s five.');
      return;
    }
    state.mode = 'round';
    state.questions = questions;
    state.index = 0;
    state.score = 0;
    showQuestion();
  }

  function showRoundEnd() {
    const stored = store.get('rb_best_round');
    const best = stored === null ? null : Number(stored) || 0;
    if (best === null || state.score > best) store.set('rb_best_round', String(state.score));

    el.scoreboard.hidden = true;
    el.roundTitle.textContent = `You scored ${state.score} ${state.score === 1 ? 'point' : 'points'}`;
    if (best === null) el.roundLine.textContent = 'That is the score to beat on this phone.';
    else if (state.score > best) el.roundLine.textContent = `A new best on this phone. The old one was ${best}.`;
    else if (state.score === best) el.roundLine.textContent = 'Exactly the same as your best on this phone.';
    else el.roundLine.textContent = `Your best on this phone is ${best}.`;

    el.recap.textContent = '';
    for (const question of state.questions) {
      const li = document.createElement('li');
      const text = document.createElement('div');
      const prompt = document.createElement('p');
      prompt.className = 'recap__prompt';
      prompt.textContent = noBreak(question.prompt);
      const answer = document.createElement('p');
      answer.className = 'recap__answer';
      answer.textContent = question.answer || 'No answer';
      const points = document.createElement('span');
      points.className = 'recap__points';
      points.textContent = question.points || 0;
      text.append(prompt, answer);
      li.append(text, points);
      el.recap.append(li);
    }
    show('round');
    el.roundTitle.focus({ preventScroll: true });
  }

  // ───────────────────────── Playing a question ─────────────────────────

  function showQuestion() {
    const question = currentQuestion();
    if (state.mode === 'round') rememberQuestion(question.id);
    question.wrong = question.wrong || 0;      // a resumed daily question may already have wrong guesses
    setBusy(false);
    el.input.value = '';
    el.input.removeAttribute('aria-invalid');
    el.prompt.textContent = noBreak(question.prompt);
    updateScoreboard();
    show('question');

    if (question.wrong >= MAX_WRONG_GUESSES) {
      setMessage(el.feedback, 'You have used both guesses on this one.', 'mark');
      showAppeal();
      el.flag.focus();
      return;
    }
    setMessage(el.feedback, question.wrong > 0
      ? 'You already have one wrong guess here. One more and it gets away.'
      : '', question.wrong > 0 ? 'mark' : null);
    showAppeal();
    el.input.focus();
  }

  // Offers "That should count" after a wrong guess, once per question.
  // After the second one the question pauses: the answers stay hidden until the player chooses.
  function showAppeal() {
    const question = currentQuestion();
    const paused = question.wrong >= MAX_WRONG_GUESSES;
    el.form.hidden = paused;
    el.skip.hidden = paused;
    el.reveal.hidden = !paused;
    el.appeal.hidden = question.flagged || question.wrong === 0 || !question.last_wrong;
    el.appealHint.textContent = `Sure that “${question.last_wrong}” is right? Save it to be checked and get this try back. Once per question.`;
  }

  async function flagGuess() {
    if (state.busy) return;
    const question = currentQuestion();
    const guess = question.last_wrong;
    setBusy(true);
    const data = state.mode === 'daily'
      ? await rpc('zoo_daily_flag', { p_username: state.username, p_token: TOKEN, p_question_id: question.id })
      : await rpc('zoo_flag', { p_question_id: question.id, p_guess: guess });
    setBusy(false);
    if (!isStillOn(question)) return;

    if (!data || data.status !== 'ok') {
      setMessage(el.feedback, (data && data.message) || 'Could not save your guess, so you did not get the try back. Check your connection and press the button again.');
      return;
    }
    question.flagged = true;
    question.wrong -= 1;
    showAppeal();
    el.input.value = '';
    el.input.removeAttribute('aria-invalid');
    setMessage(el.feedback, `“${guess}” is saved for checking, and you have that try back. ${question.wrong > 0
      ? 'One more wrong guess and it gets away.' : 'Guess again.'}`);
    el.input.focus();
  }

  async function submitGuess(event) {
    event.preventDefault();
    if (state.busy) return;

    const guess = el.input.value.trim();
    if (!guess) {
      setMessage(el.feedback, 'Type an answer first.');
      el.input.focus();
      return;
    }

    setBusy(true);
    const question = currentQuestion();
    const data = state.mode === 'daily'
      ? await rpc('zoo_daily_guess', { p_username: state.username, p_token: TOKEN, p_question_id: question.id, p_guess: guess })
      : await rpc('zoo_guess', { p_question_id: question.id, p_guess: guess });
    setBusy(false);
    if (!isStillOn(question)) return;

    if (!data) {
      setMessage(el.feedback, 'Your answer did not get through. Check your connection and lock it in again.');
      return;
    }

    if (data.status === 'correct') {
      showHit(data);
    } else if (data.status === 'incorrect') {
      handleMiss(guess, data);
    } else {
      setMessage(el.feedback, data.message || 'Something went wrong. Try again.');
    }
  }

  function handleMiss(guess, data) {
    const question = currentQuestion();
    question.wrong += 1;
    question.last_wrong = guess;
    // In the daily challenge the database keeps count; in a team round the page does.
    const gotAway = state.mode === 'daily' ? Boolean(data.out) : question.wrong >= MAX_WRONG_GUESSES && question.flagged;
    if (gotAway) {
      showNoScore('It got away',
        `“${guess}” is not a valid answer either. You are out of guesses, so no points for this one.`, true, fetchReveal(data));
      return;
    }
    showAppeal();
    if (question.wrong >= MAX_WRONG_GUESSES) {
      setMessage(el.feedback, `“${guess}” is not a valid answer either. That was your second wrong guess.`, 'mark');
      el.flag.focus();
      return;
    }
    el.input.setAttribute('aria-invalid', 'true');
    setMessage(el.feedback,
      `“${guess}” is not a valid answer. It heard you: one more wrong guess and it gets away.`, 'mark');
    el.input.select();
    el.input.focus();
  }

  // Ends the question without points: a skip, or "Show the answers" after the second wrong guess.
  async function giveUp(title, line, gone) {
    if (state.busy) return;
    const question = currentQuestion();
    let data = null;
    if (state.mode === 'daily') {
      setBusy(true);
      data = await rpc('zoo_daily_guess',
        { p_username: state.username, p_token: TOKEN, p_question_id: question.id, p_guess: null });
      setBusy(false);
      if (!isStillOn(question)) return;
      if (!data || data.status !== 'skipped') {
        setMessage(el.feedback, (data && data.message) || 'That did not get through. Check your connection and try again.');
        return;
      }
    }
    showNoScore(title, line, gone, fetchReveal(data));
  }

  // Fills one of the two small tables on the result screen.
  function renderTable(listEl, rows, yourAnswer) {
    listEl.textContent = '';
    for (const row of rows || []) {
      const li = document.createElement('li');
      const yours = row.answer === yourAnswer;
      if (yours) li.className = 'is-yours';

      const name = document.createElement('span');
      name.textContent = yours ? `${row.answer} (you)` : row.answer;

      const pct = document.createElement('span');
      pct.className = 'table__pct';
      const value = Number(row.pick_pct);
      pct.textContent = value === 0 ? '0%' : formatPct(value, 1);

      li.append(name, pct);
      listEl.append(li);
    }
    listEl.closest('.table').hidden = !rows || rows.length === 0;
  }

  function renderTables(data, yourAnswer) {
    const rarest = (data && data.rarest) || [];
    const mostPicked = (data && data.most_picked) || [];
    renderTable(el.rarestList, rarest, yourAnswer);
    renderTable(el.mostPickedList, mostPicked, yourAnswer);
    el.resultTables.hidden = !rarest.length && !mostPicked.length;
  }

  // The answers for a question the player has just missed or skipped.
  // The daily challenge sends them along with the final guess; a team round asks for them.
  function fetchReveal(data) {
    return state.mode === 'daily' ? data : rpc('zoo_reveal', { p_question_id: currentQuestion().id });
  }

  function showResultShell() {
    currentQuestion().done = true;
    el.resultPrompt.textContent = noBreak(currentQuestion().prompt);
    el.next.textContent = !isLastQuestion() ? 'Next question'
      : state.mode === 'daily' ? 'See the leaderboard' : 'See your result';
    el.totalScore.textContent = state.score;
    show('result');
    el.next.focus({ preventScroll: true });
  }

  // A valid answer.
  function showHit(data) {
    const pct = Number(data.pick_pct);
    const points = Number(data.score);
    const jackpot = Boolean(data.is_unicorn);
    const question = currentQuestion();
    question.answer = data.answer;
    question.points = points;

    state.score = state.mode === 'daily' ? Number(data.daily_total) : state.score + points;

    el.resultCard.hidden = true;
    el.resultJackpot.hidden = !jackpot;
    el.resultJackpot.textContent = JACKPOT_LABEL;
    el.resultAnswer.textContent = data.answer;

    if (data.pick_count === 0) {
      el.resultLine.textContent = `Nobody had picked this before you. There are ${data.answer_count} valid answers.`;
    } else if (data.popularity_rank === 1) {
      el.resultLine.textContent = `The most-picked answer of all ${data.answer_count}. Dig deeper next time.`;
    } else {
      el.resultLine.textContent = `${ordinal(data.popularity_rank)} most-picked of ${data.answer_count} valid answers.`;
    }

    el.resultDetail.hidden = false;
    el.resultPct.textContent = formatPct(pct, data.pick_count);
    el.resultPoints.textContent = '+' + points;
    renderTables(data, data.answer);

    // Paw prints appear one by one, as far into the forest as the score goes.
    // A jackpot reaches the end, where something is looking back.
    const run = jackpot ? 1 : points / 100;
    el.trail.classList.remove('trail--found');
    const prints = [...el.trail.querySelectorAll('.trail__print')];
    for (const print of prints) print.classList.remove('is-on');
    showResultShell();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      prints.forEach((print, i) => {
        print.style.transitionDelay = i * 60 + 'ms';
        print.classList.toggle('is-on', Number(print.dataset.at) <= run);
      });
      el.trail.classList.toggle('trail--found', jackpot);
    }));
  }

  // Skipped, or out after too many wrong guesses.
  async function showNoScore(title, line, gone, reveal) {
    el.resultCard.hidden = !gone;
    el.resultJackpot.hidden = true;
    el.resultAnswer.textContent = title;
    el.resultLine.textContent = line;
    el.resultDetail.hidden = true;
    renderTables(null);
    showResultShell();

    // Fill in the answers when they arrive, unless the player has already moved on.
    const question = currentQuestion();
    const data = await reveal;
    if (question === currentQuestion() && !$('view-result').hidden) renderTables(data);
  }

  function nextQuestion() {
    const nextOpen = state.questions.findIndex((q, i) => i > state.index && !q.done);
    if (nextOpen === -1) {
      if (state.mode === 'daily') showLeaderboard();
      else showRoundEnd();
      return;
    }
    state.index = nextOpen;
    showQuestion();
  }

  // ───────────────────────── Wiring ─────────────────────────

  el.home.addEventListener('click', () => { if (db && state.pool.length) showStart(); });
  el.dailyForm.addEventListener('submit', startDaily);
  el.leaderboardLink.addEventListener('click', showLeaderboard);
  for (const button of [el.roundStart, el.boardRound, el.roundAgain]) button.addEventListener('click', startRound);
  el.roundHome.addEventListener('click', showStart);
  el.boardRefresh.addEventListener('click', showLeaderboard);
  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.addEventListener('change', () => applyTheme(radio.value));
  }

  el.form.addEventListener('submit', submitGuess);
  el.input.addEventListener('input', () => el.input.removeAttribute('aria-invalid'));
  el.skip.addEventListener('click', () => giveUp('Skipped', 'No points for this one.', false));
  el.flag.addEventListener('click', flagGuess);
  el.reveal.addEventListener('click', () => giveUp('It got away', 'No points for this one.', true));
  el.next.addEventListener('click', nextQuestion);
  el.errorRetry.addEventListener('click', init);

  init();
})();
