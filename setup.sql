-- Pigeon database setup. Paste all of this into Supabase > SQL Editor and press Run.
-- Safe to run again: it keeps all existing accounts and messages.
-- This version lets ANYONE sign up (see "WHO MAY JOIN" at the bottom).

create table if not exists public.allowed_emails (email text primary key);
create table if not exists public.docs (
  path text primary key, col text not null, id text not null, body jsonb not null, ver bigint not null);
create sequence if not exists public.docs_ver;
create index if not exists docs_col on public.docs (col);
create index if not exists docs_cid on public.docs (col, (body->>'cid'));
create table if not exists public.claims (path text primary key, holder text not null, exp timestamptz not null);

alter table public.allowed_emails enable row level security;
alter table public.docs enable row level security;
alter table public.claims enable row level security;
revoke all on public.allowed_emails, public.docs, public.claims from anon, authenticated;
grant select on public.docs to authenticated;

-- ---------- who is allowed ----------
create or replace function public.pigeon_invited(e text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.allowed_emails a
    where lower(trim(a.email)) in ('*', lower(e), '@' || split_part(lower(e), '@', 2)));
$$;
create or replace function public.pigeon_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.pigeon_invited(u.email), false) from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null
    -- only emailed codes count, so nobody can pre-register a friend's address with a password
    and not jsonb_path_exists(coalesce(auth.jwt(), '{}'), '$.amr[*] ? (@.method == "password")');
$$;
create or replace function public.pigeon_member(cid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.docs d
    where d.path = 'chats/' || cid and d.body->'members' ? auth.uid()::text);
$$;
-- People who are not invited cannot create an account, so no email is sent to them.
create or replace function public.pigeon_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.pigeon_invited(new.email) then raise exception 'not invited'; end if;
  return new;
end $$;
drop trigger if exists pigeon_new_user on auth.users;
create trigger pigeon_new_user before insert on auth.users for each row execute function public.pigeon_new_user();

-- ---------- reading ----------
drop policy if exists "pigeon read" on public.docs;
create policy "pigeon read" on public.docs for select to authenticated using (
  (select public.pigeon_ok()) and case
    when col = 'people' then true
    when col = 'chats' then body->'members' ? (select auth.uid())::text
    when path = 'data/users/' || (select auth.uid())::text || '/keys' then true
    when col like 'logs/%' then public.pigeon_member(body->>'cid')
    else false end);
create or replace function public.pigeon_list(c text, chat text default null)
returns table (id text, body jsonb, ver bigint)
language sql stable security invoker set search_path = '' as $$
  select d.id, d.body, d.ver from public.docs d
  where d.col = c and (chat is null or d.body->>'cid' = chat)
  order by (d.body->>'u')::numeric desc nulls last limit case when chat is null then 1000 else 30 end;
$$;

-- ---------- writing: every change goes through these checks ----------
create or replace function public.pigeon_merge(a jsonb, b jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb;
begin
  for k, v in select * from jsonb_each(b) loop
    if jsonb_typeof(v) = 'object' and jsonb_typeof(a->k) = 'object' then
      a := a || jsonb_build_object(k, public.pigeon_merge(a->k, v));
    else a := a || jsonb_build_object(k, v); end if;
  end loop;
  return a;
end $$;

create or replace function public.pigeon_write(p text, op text, d jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid text := auth.uid()::text; s text[]; o jsonb; n jsonb; ok boolean := false; m text; r public.docs;
begin
  if uid is null or not coalesce(public.pigeon_ok(), false) then raise exception 'denied'; end if;
  if p is null or length(p) > 300 or p !~ '^[A-Za-z0-9_~.-]+(/[A-Za-z0-9_~.-]+)*$' or op not in ('set', 'update')
     or d is null or jsonb_typeof(d) <> 'object' then raise exception 'denied'; end if;
  s := string_to_array(p, '/');
  perform pg_advisory_xact_lock(hashtextextended(p, 0));
  select body into o from public.docs where path = p;
  if op = 'update' and o is null then raise exception 'denied'; end if;
  n := case when op = 'update' then public.pigeon_merge(o, d) else d end;
  if octet_length(n::text) > 400000 then raise exception 'denied'; end if;

  if s[1] = 'people' then ok := cardinality(s) = 2 and s[2] = uid;
  elsif s[1] = 'data' then ok := p = 'data/users/' || uid || '/keys';
  elsif s[1] = 'logs' then
    ok := cardinality(s) = 4 and s[2] = uid and s[3] = 'c' and public.pigeon_member(n->>'cid')
      and (o is null or o->>'cid' = n->>'cid');
  elsif s[1] = 'chats' and cardinality(s) = 2 and jsonb_typeof(n->'members') = 'array'
        and jsonb_array_length(n->'members') <= 30 then
    ok := true;
    for m in select jsonb_array_elements_text(n->'members') loop   -- only real people
      if not exists (select 1 from public.docs where path = 'people/' || m) then ok := false; end if;
    end loop;
    if o is null then
      ok := ok and n->'members' ? uid and n->>'by' = uid and coalesce(n->>'kind', '') in ('dm', 'group');
    else
      ok := ok and op = 'update' and o->'members' ? uid                                   -- members only
        and (o->>'kind' <> 'dm' or o->'members' = n->'members')
        and not exists (select 1 from jsonb_array_elements_text(o->'members') x where x <> uid and not n->'members' ? x)
        and o->'kind' = n->'kind' and o->'by' = n->'by' and o->'made' = n->'made'
        and not exists (select 1 from jsonb_each(o->'keys') k where o->'members' ? k.key and n->'keys'->k.key is distinct from k.value)
        and (o->'last' is not distinct from n->'last' or n->'last'->>'by' = uid)
        and coalesce(o->'cnt', '{}') - uid = coalesce(n->'cnt', '{}') - uid              -- only your own counters
        and coalesce(o->'rd', '{}') - uid = coalesce(n->'rd', '{}') - uid;
    end if;
  end if;
  if not coalesce(ok, false) then raise exception 'denied'; end if;

  insert into public.docs as t (path, col, id, body, ver)
  values (p, array_to_string(s[1:cardinality(s) - 1], '/'), s[cardinality(s)], n, nextval('public.docs_ver'))
  on conflict (path) do update set body = excluded.body, ver = excluded.ver returning t.* into r;
  return jsonb_build_object('path', r.path, 'col', r.col, 'id', r.id, 'body', r.body, 'ver', r.ver);
end $$;

create or replace function public.pigeon_claim(p text, who text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare k text := case when p like 'data/%' then auth.uid()::text || p else p end;
begin
  if not coalesce(public.pigeon_ok(), false) or length(p) > 300 or length(who) > 60 then raise exception 'denied'; end if;
  delete from public.claims where exp < now();
  insert into public.claims values (k, who, now() + interval '8 seconds') on conflict do nothing;
  return exists (select 1 from public.claims where path = k and holder = who);
end $$;

revoke execute on function public.pigeon_invited(text), public.pigeon_ok(), public.pigeon_member(text), public.pigeon_new_user(),
  public.pigeon_list(text, text), public.pigeon_merge(jsonb, jsonb), public.pigeon_write(text, text, jsonb), public.pigeon_claim(text, text)
  from public, anon, authenticated;
grant execute on function public.pigeon_ok(), public.pigeon_member(text), public.pigeon_list(text, text),
  public.pigeon_write(text, text, jsonb), public.pigeon_claim(text, text) to authenticated;
grant execute on function public.pigeon_invited(text), public.pigeon_new_user() to supabase_auth_admin;

-- ---------- photos (already encrypted by the app) ----------
insert into storage.buckets (id, name, public, file_size_limit) values ('photos', 'photos', false, 400000)
on conflict (id) do update set public = false, file_size_limit = 400000;
drop policy if exists "pigeon photo read" on storage.objects;
create policy "pigeon photo read" on storage.objects for select to authenticated using (
  bucket_id = 'photos' and (select public.pigeon_ok()) and public.pigeon_member(split_part(name, '/', 1)));
drop policy if exists "pigeon photo add" on storage.objects;
create policy "pigeon photo add" on storage.objects for insert to authenticated with check (
  bucket_id = 'photos' and (select public.pigeon_ok()) and public.pigeon_member(split_part(name, '/', 1))
  and split_part(name, '/', 2) = (select auth.uid())::text);
drop policy if exists "pigeon photo delete" on storage.objects;
create policy "pigeon photo delete" on storage.objects for delete to authenticated using (
  bucket_id = 'photos' and (select public.pigeon_ok()) and split_part(name, '/', 2) = (select auth.uid())::text);

-- ---------- live updates, online and typing status ----------
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'docs')
  then alter publication supabase_realtime add table public.docs; end if;
end $$;
drop policy if exists "pigeon presence read" on realtime.messages;
create policy "pigeon presence read" on realtime.messages for select to authenticated using (
  extension = 'presence' and (select realtime.topic()) = 'pigeon-online' and (select public.pigeon_ok()));
drop policy if exists "pigeon presence send" on realtime.messages;
create policy "pigeon presence send" on realtime.messages for insert to authenticated with check (
  extension = 'presence' and (select realtime.topic()) = 'pigeon-online' and (select public.pigeon_ok()));

-- ---------- WHO MAY JOIN ----------
-- '*' lets anyone with an email address sign up.
insert into public.allowed_emails values ('*') on conflict do nothing;

-- To go back to invite-only, run these two lines with your own list of emails:
--   delete from public.allowed_emails where email = '*';
--   insert into public.allowed_emails values ('you@gmail.com'), ('friend@gmail.com') on conflict do nothing;

-- Shows the result: you should see * in the list.
select email as who_may_join from public.allowed_emails;
