-- "That should count": saves a rejected guess for review and gives the try back, once per question.
create table public.zoo_suggestions (
  question_id bigint not null references public.zoo_questions(id) on delete cascade,
  guess_key text not null,
  guess text not null,
  times integer not null default 1,
  status text not null default 'new' check (status in ('new', 'added', 'rejected')),
  created_at timestamptz not null default now(),
  primary key (question_id, guess_key)
);
alter table public.zoo_suggestions enable row level security;
revoke all on public.zoo_suggestions from anon, authenticated;

alter table public.zoo_player_answers
  add column flagged boolean not null default false,
  add column last_wrong text;

-- Internal. The row limit stops anyone filling the database with junk.
create function public.zoo_suggest(p_question_id bigint, p_guess text) returns boolean
language plpgsql security definer set search_path to '' as $$
declare v_guess text := btrim(left(coalesce(p_guess, ''), 80)); v_key text := public.zoo_key(v_guess);
begin
  if v_key = '' or not exists (select 1 from public.zoo_questions q where q.id = p_question_id and q.is_active) then
    return false; end if;
  update public.zoo_suggestions s set times = s.times + 1 where s.question_id = p_question_id and s.guess_key = v_key;
  if not found and (select count(*) from public.zoo_suggestions) < 2000 then
    insert into public.zoo_suggestions (question_id, guess_key, guess) values (p_question_id, v_key, v_guess)
    on conflict (question_id, guess_key) do update set times = public.zoo_suggestions.times + 1;
  end if;
  return true;
end $$;

-- Team rounds: the page keeps count of the tries.
create function public.zoo_flag(p_question_id bigint, p_guess text) returns jsonb
language sql security definer set search_path to '' as $$
  select jsonb_build_object('status', case when public.zoo_suggest(p_question_id, p_guess) then 'ok' else 'error' end);
$$;

-- Daily: the database keeps count, and uses the guess it saw itself.
create function public.zoo_daily_flag(p_username text, p_token text, p_question_id bigint) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v_today date := public.zoo_today();
  v_key text := lower(btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g')));
  v_row public.zoo_player_answers%rowtype;
begin
  if not exists (select 1 from public.zoo_players p
                  where p.challenge_date = v_today and p.username_key = v_key and p.token = p_token) then
    return jsonb_build_object('status', 'error', 'message', 'Start today''s challenge from the start screen first.'); end if;
  select * into v_row from public.zoo_player_answers a
   where a.challenge_date = v_today and a.username_key = v_key and a.question_id = p_question_id for update;
  if not found or v_row.done or v_row.flagged or v_row.wrong = 0 or v_row.last_wrong is null then
    return jsonb_build_object('status', 'error', 'message', 'You can only use this once per question.'); end if;
  perform public.zoo_suggest(p_question_id, v_row.last_wrong);
  update public.zoo_player_answers a set flagged = true, wrong = a.wrong - 1
   where a.challenge_date = v_today and a.username_key = v_key and a.question_id = p_question_id;
  return jsonb_build_object('status', 'ok', 'wrong', v_row.wrong - 1);
end $$;

create or replace function public.zoo_start_daily(p_username text, p_token text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  v_today date := public.zoo_today();
  v_ids bigint[] := public.zoo_ensure_daily();
  v_name text := btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g'));
  v_key text := lower(v_name);
  v_player public.zoo_players%rowtype;
begin
  if char_length(v_name) not between 2 and 20 then
    return jsonb_build_object('status', 'error', 'message', 'Pick a name between 2 and 20 characters.'); end if;
  if p_token is null or char_length(p_token) not between 16 and 64 then
    return jsonb_build_object('status', 'error', 'message', 'Could not identify this device. Reload and try again.'); end if;
  if coalesce(cardinality(v_ids), 0) = 0 then
    return jsonb_build_object('status', 'error', 'message', 'There are no questions for today yet.'); end if;

  insert into public.zoo_players (challenge_date, username_key, username, token)
  values (v_today, v_key, v_name, p_token) on conflict do nothing;
  select * into v_player from public.zoo_players p where p.challenge_date = v_today and p.username_key = v_key;
  if v_player.token <> p_token then
    return jsonb_build_object('status', 'error', 'message', 'That name is already taken today. Pick another one.'); end if;

  insert into public.zoo_player_answers (challenge_date, username_key, question_id)
  select v_today, v_key, unnest(v_ids) on conflict do nothing;

  return jsonb_build_object('status', 'ok', 'username', v_player.username, 'score', v_player.score,
    'finished', v_player.finished_at is not null,
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'prompt', q.prompt, 'done', a.done, 'wrong', a.wrong,
                                                      'flagged', a.flagged, 'last_wrong', a.last_wrong) order by u.ord)
                    from unnest(v_ids) with ordinality u (id, ord)
                    join public.zoo_questions q on q.id = u.id
                    join public.zoo_player_answers a
                      on a.challenge_date = v_today and a.username_key = v_key and a.question_id = u.id));
end $$;

-- A null guess skips the question, or closes it after a second miss.
create or replace function public.zoo_daily_guess(p_username text, p_token text, p_question_id bigint, p_guess text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  c_max_wrong constant integer := 2;
  v_today date := public.zoo_today();
  v_key text := lower(btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g')));
  v_row public.zoo_player_answers%rowtype; v_result jsonb; v_total integer;
begin
  if not exists (select 1 from public.zoo_players p
                  where p.challenge_date = v_today and p.username_key = v_key and p.token = p_token) then
    return jsonb_build_object('status', 'error', 'message', 'Start today''s challenge from the start screen first.'); end if;
  select * into v_row from public.zoo_player_answers a
   where a.challenge_date = v_today and a.username_key = v_key and a.question_id = p_question_id for update;
  if not found then
    return jsonb_build_object('status', 'error', 'message', 'That question is not in today''s challenge.'); end if;
  if v_row.done then
    return jsonb_build_object('status', 'error', 'message', 'You have already answered this question today.'); end if;

  if p_guess is null then
    v_result := jsonb_build_object('status', 'skipped'); v_row.done := true;
  elsif v_row.wrong >= c_max_wrong then
    return jsonb_build_object('status', 'error', 'message', 'You are out of guesses on this one.');
  else
    v_result := public.zoo_score(p_question_id, p_guess);
    if v_result->>'status' = 'correct' then
      v_row.done := true; v_row.score := (v_result->>'score')::integer;
    elsif v_result->>'status' = 'incorrect' then
      -- Out of guesses, but the question stays open (answers hidden) while "That should count" is unused.
      v_row.wrong := v_row.wrong + 1; v_row.last_wrong := left(p_guess, 80);
      v_row.done := v_row.wrong >= c_max_wrong and v_row.flagged;
      v_result := v_result || jsonb_build_object('out', v_row.done);
    else return v_result; end if;
  end if;

  update public.zoo_player_answers a set wrong = v_row.wrong, done = v_row.done, score = v_row.score, last_wrong = v_row.last_wrong
   where a.challenge_date = v_today and a.username_key = v_key and a.question_id = p_question_id;
  update public.zoo_players p
     set score = s.total, finished_at = case when s.finished then coalesce(p.finished_at, now()) end
    from (select sum(a.score) as total, bool_and(a.done) as finished from public.zoo_player_answers a
           where a.challenge_date = v_today and a.username_key = v_key) s
   where p.challenge_date = v_today and p.username_key = v_key
  returning p.score into v_total;
  if v_row.done and v_result->>'status' <> 'correct' then
    v_result := v_result || public.zoo_lists(p_question_id); end if;
  return v_result || jsonb_build_object('daily_total', v_total);
end $$;

revoke all on function public.zoo_suggest(bigint, text), public.zoo_flag(bigint, text),
  public.zoo_daily_flag(text, text, bigint) from public, anon, authenticated;
grant execute on function public.zoo_flag(bigint, text), public.zoo_daily_flag(text, text, bigint) to anon, authenticated;
