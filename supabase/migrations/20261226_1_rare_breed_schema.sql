-- Rare Breed: tables and functions. Everything is prefixed zoo_ because the
-- database is shared with Squad Depth, Relic Hunt and Coil.

create table public.zoo_questions (
  id bigint generated always as identity primary key,
  slug text not null unique,
  prompt text not null,
  is_active boolean not null default true
);
create table public.zoo_answers (
  id bigint generated always as identity primary key,
  question_id bigint not null references public.zoo_questions(id) on delete cascade,
  display_name text not null,
  match_keys text[] not null,
  pick_count integer not null default 0 check (pick_count >= 0)
);
create index zoo_answers_question_idx on public.zoo_answers (question_id);
create table public.zoo_daily (
  challenge_date date primary key,
  question_ids bigint[] not null
);
create table public.zoo_players (
  challenge_date date not null references public.zoo_daily(challenge_date) on delete cascade,
  username_key text not null,
  username text not null,
  token text not null,
  score integer not null default 0,
  finished_at timestamptz,
  primary key (challenge_date, username_key)
);
create table public.zoo_player_answers (
  challenge_date date not null,
  username_key text not null,
  question_id bigint not null references public.zoo_questions(id) on delete cascade,
  wrong integer not null default 0,
  done boolean not null default false,
  score integer not null default 0,
  primary key (challenge_date, username_key, question_id),
  foreign key (challenge_date, username_key) references public.zoo_players on delete cascade
);
create index zoo_player_answers_question_idx on public.zoo_player_answers (question_id);

-- The browser may read the questions and nothing else; the rest goes through functions.
alter table public.zoo_questions enable row level security;
alter table public.zoo_answers enable row level security;
alter table public.zoo_daily enable row level security;
alter table public.zoo_players enable row level security;
alter table public.zoo_player_answers enable row level security;
revoke all on public.zoo_questions, public.zoo_answers, public.zoo_daily,
  public.zoo_players, public.zoo_player_answers from anon, authenticated;
grant select on public.zoo_questions to anon, authenticated;
create policy "Anyone can read active animal questions" on public.zoo_questions
  for select to anon, authenticated using (is_active);

-- "Pallas's Cat" -> "pallasscat"; gray and grey count as the same.
create function public.zoo_key(p_text text) returns text
language sql stable set search_path to '' as $$
  select replace(regexp_replace(lower(extensions.unaccent(coalesce(p_text, ''))), '[^a-z0-9]', '', 'g'), 'gray', 'grey');
$$;

create function public.zoo_today() returns date
language sql stable set search_path to '' as $$
  select (now() at time zone 'Europe/Copenhagen')::date;
$$;

create function public.zoo_ensure_daily() returns bigint[]
language plpgsql security definer set search_path to '' as $$
declare v_today date := public.zoo_today(); v_ids bigint[];
begin
  select d.question_ids into v_ids from public.zoo_daily d where d.challenge_date = v_today;
  if found then return v_ids; end if;
  insert into public.zoo_daily (challenge_date, question_ids)
  select v_today, coalesce(array_agg(p.id), '{}') from (
    select q.id from public.zoo_questions q
     where q.is_active and q.id not in (
       select unnest(d.question_ids) from public.zoo_daily d where d.challenge_date >= v_today - 4)
     order by random() limit 5) p
  on conflict (challenge_date) do nothing;
  select d.question_ids into v_ids from public.zoo_daily d where d.challenge_date = v_today;
  return v_ids;
end $$;

-- Scores a guess against how often it was picked before. Returns the lists only after a correct answer.
create function public.zoo_score(p_question_id bigint, p_guess text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  c_unicorn_max_pct constant numeric := 1.0;
  c_unicorn_min_sample constant integer := 25;
  v_key text := public.zoo_key(left(coalesce(p_guess, ''), 80));
  v_id bigint; v_name text; v_prev integer; v_total bigint; v_top integer;
  v_count integer; v_above integer; v_pct numeric; v_score integer; v_unicorn boolean;
  v_rarest jsonb; v_most jsonb;
begin
  if not exists (select 1 from public.zoo_questions q where q.id = p_question_id and q.is_active) then
    return jsonb_build_object('status', 'error', 'message', 'Question not found.'); end if;
  if v_key = '' then
    return jsonb_build_object('status', 'error', 'message', 'Type an answer first.'); end if;

  -- Exact name first, then the same word without a plural s.
  update public.zoo_answers a set pick_count = a.pick_count + 1
   where a.id = (select b.id from public.zoo_answers b
                  where b.question_id = p_question_id
                    and b.match_keys && array[v_key, regexp_replace(v_key, 's$', '')]
                  order by (v_key = any(b.match_keys)) desc, b.id limit 1)
  returning a.id, a.display_name, a.pick_count - 1 into v_id, v_name, v_prev;
  if not found then return jsonb_build_object('status', 'incorrect'); end if;

  select sum(a.pick_count) - 1, max(a.pick_count - (a.id = v_id)::int), count(*),
         count(*) filter (where a.pick_count - (a.id = v_id)::int > v_prev)
    into v_total, v_top, v_count, v_above
    from public.zoo_answers a where a.question_id = p_question_id;

  v_pct := case when v_total > 0 then 100.0 * v_prev / v_total else 0 end;
  v_score := case when v_top > 0 then greatest(1, round(100.0 * (1 - v_prev::numeric / v_top))) else 100 end;
  v_unicorn := v_total >= c_unicorn_min_sample and v_pct < c_unicorn_max_pct;
  if v_unicorn then v_score := 100; end if;

  with t as (
    select a.display_name as n, a.pick_count - (a.id = v_id)::int as c
      from public.zoo_answers a where a.question_id = p_question_id
  ), r as (
    select n, case when v_total > 0 then round(100.0 * c / v_total, 1) else 0 end as pct,
           row_number() over (order by c, n) as lo, row_number() over (order by c desc, n) as hi from t
  )
  select jsonb_agg(jsonb_build_object('answer', n, 'pick_pct', pct) order by lo) filter (where lo <= 3),
         jsonb_agg(jsonb_build_object('answer', n, 'pick_pct', pct) order by hi) filter (where hi <= 3)
    into v_rarest, v_most from r;

  return jsonb_build_object('status', 'correct', 'answer', v_name, 'pick_pct', round(v_pct, 1),
    'score', v_score, 'is_unicorn', v_unicorn, 'pick_count', v_prev, 'popularity_rank', v_above + 1,
    'answer_count', v_count, 'rarest', v_rarest, 'most_picked', v_most);
end $$;

-- The three rarest and three most-picked answers, for someone who could not answer.
create function public.zoo_lists(p_question_id bigint) returns jsonb
language sql stable security definer set search_path to '' as $$
  with t as (
    select a.display_name as n, a.pick_count as c, sum(a.pick_count) over () as total,
           row_number() over (order by a.pick_count, a.display_name) as lo,
           row_number() over (order by a.pick_count desc, a.display_name) as hi
      from public.zoo_answers a where a.question_id = p_question_id
  ), p as (select n, lo, hi, case when total > 0 then round(100.0 * c / total, 1) else 0 end as pct from t)
  select jsonb_build_object(
    'rarest', jsonb_agg(jsonb_build_object('answer', n, 'pick_pct', pct) order by lo) filter (where lo <= 3),
    'most_picked', jsonb_agg(jsonb_build_object('answer', n, 'pick_pct', pct) order by hi) filter (where hi <= 3)) from p;
$$;

create function public.zoo_daily_challenge() returns jsonb
language sql security definer set search_path to '' as $$
  select jsonb_build_object('date', public.zoo_today(), 'question_ids', to_jsonb(public.zoo_ensure_daily()));
$$;

create function public.zoo_guess(p_question_id bigint, p_guess text) returns jsonb
language plpgsql security definer set search_path to '' as $$
begin
  if p_question_id = any (public.zoo_ensure_daily()) then
    return jsonb_build_object('status', 'error', 'message', 'This question is part of today''s daily challenge.'); end if;
  return public.zoo_score(p_question_id, p_guess);
end $$;

-- Free play only: the page asks for this once the player is out of guesses or skips.
create function public.zoo_reveal(p_question_id bigint) returns jsonb
language plpgsql security definer set search_path to '' as $$
begin
  if p_question_id = any (public.zoo_ensure_daily()) then
    return jsonb_build_object('status', 'error', 'message', 'This question is part of today''s daily challenge.'); end if;
  return public.zoo_lists(p_question_id);
end $$;

create function public.zoo_start_daily(p_username text, p_token text) returns jsonb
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
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'prompt', q.prompt, 'done', a.done, 'wrong', a.wrong) order by u.ord)
                    from unnest(v_ids) with ordinality u (id, ord)
                    join public.zoo_questions q on q.id = u.id
                    join public.zoo_player_answers a
                      on a.challenge_date = v_today and a.username_key = v_key and a.question_id = u.id));
end $$;

-- A null guess skips the question.
create function public.zoo_daily_guess(p_username text, p_token text, p_question_id bigint, p_guess text) returns jsonb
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
  else
    v_result := public.zoo_score(p_question_id, p_guess);
    if v_result->>'status' = 'correct' then
      v_row.done := true; v_row.score := (v_result->>'score')::integer;
    elsif v_result->>'status' = 'incorrect' then
      v_row.wrong := v_row.wrong + 1; v_row.done := v_row.wrong >= c_max_wrong;
      v_result := v_result || jsonb_build_object('out', v_row.done);
    else return v_result; end if;
  end if;

  update public.zoo_player_answers a set wrong = v_row.wrong, done = v_row.done, score = v_row.score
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

-- Read-only, so the Trysil app can show today's scores with a plain GET.
create function public.zoo_leaderboard() returns jsonb
language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('date', public.zoo_today(), 'entries', coalesce((
    select jsonb_agg(jsonb_build_object('rank', t.rnk, 'username', t.username, 'score', t.score) order by t.rnk, t.finished_at)
      from (select p.username, p.score, p.finished_at, rank() over (order by p.score desc) as rnk
              from public.zoo_players p
             where p.challenge_date = public.zoo_today() and p.finished_at is not null
             order by p.score desc, p.finished_at limit 100) t), '[]'::jsonb));
$$;

revoke all on function public.zoo_key(text), public.zoo_today(), public.zoo_ensure_daily(),
  public.zoo_score(bigint, text), public.zoo_lists(bigint), public.zoo_reveal(bigint), public.zoo_daily_challenge(), public.zoo_guess(bigint, text),
  public.zoo_start_daily(text, text), public.zoo_daily_guess(text, text, bigint, text),
  public.zoo_leaderboard() from public, anon, authenticated;
grant execute on function public.zoo_reveal(bigint), public.zoo_daily_challenge(), public.zoo_guess(bigint, text),
  public.zoo_start_daily(text, text), public.zoo_daily_guess(text, text, bigint, text),
  public.zoo_leaderboard() to anon, authenticated;
