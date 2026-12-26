-- Accept "Risso dolphin" and "Risso" for "Risso's dolphin", where that is not already another answer.
do $$
declare r record; k text;
begin
  for r in select id, question_id, display_name as n from public.zoo_answers where display_name ~ '''s? ' order by id loop
    foreach k in array array[public.zoo_key(regexp_replace(r.n, '''s? ', ' ')), public.zoo_key(regexp_replace(r.n, '''s? .*$', ''))] loop
      if not exists (select 1 from public.zoo_answers a where a.question_id = r.question_id and k = any(a.match_keys)) then
        update public.zoo_answers set match_keys = match_keys || k where id = r.id;
      end if;
    end loop;
  end loop;
end $$;
