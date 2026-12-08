-- Talent Lab: public builds with thumbs-up votes.
-- Run this in your Supabase project: SQL Editor -> New query -> paste -> Run.
-- Safe to run again after updates: it only adds what is missing.

create extension if not exists pgcrypto;

create table if not exists public.builds (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  class       text not null check (char_length(class) between 1 and 20),
  title       text not null check (char_length(title) between 3 and 80),
  author      text not null default 'Anonymous' check (char_length(author) between 1 and 40),
  tag         text not null default 'Other' check (tag in ('Leveling', 'PvE', 'PvP', 'Other')),
  notes       text not null default '' check (char_length(notes) <= 2000),
  build       text not null default '' check (char_length(build) <= 200),
  split       text not null default '' check (char_length(split) <= 20),
  level       int  not null default 60 check (level between 10 and 60),
  edits       text not null default '' check (char_length(edits) <= 40000),
  edit_count  int  not null default 0 check (edit_count between 0 and 2000),
  votes       int  not null default 0
);
create index if not exists builds_class_votes on public.builds (class, votes desc);
create index if not exists builds_created on public.builds (created_at desc);

create table if not exists public.build_votes (
  build_id   uuid not null references public.builds (id) on delete cascade,
  voter      uuid not null,
  created_at timestamptz not null default now(),
  primary key (build_id, voter)
);

alter table public.builds enable row level security;
alter table public.build_votes enable row level security;

-- Anyone can read builds. Publishing, updating and deleting go through the functions below,
-- which check a secret owner token that only the publisher's browser has.
drop policy if exists "read builds" on public.builds;
create policy "read builds" on public.builds for select using (true);
drop policy if exists "publish builds" on public.builds;

alter table public.builds add column if not exists updated_at timestamptz;

create table if not exists public.build_owners (
  build_id   uuid primary key references public.builds (id) on delete cascade,
  token_hash text not null
);
alter table public.build_owners enable row level security;  -- no policies: unreadable from the site

create or replace function public.publish_build(p jsonb, token uuid)
returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare new_id uuid;
begin
  insert into builds (class, title, author, tag, notes, build, split, level, edits, edit_count)
  values (p->>'class', p->>'title', coalesce(nullif(p->>'author', ''), 'Anonymous'), coalesce(p->>'tag', 'Other'),
          coalesce(p->>'notes', ''), coalesce(p->>'build', ''), coalesce(p->>'split', ''),
          coalesce((p->>'level')::int, 60), coalesce(p->>'edits', ''), coalesce((p->>'edit_count')::int, 0))
  returning id into new_id;
  insert into build_owners (build_id, token_hash) values (new_id, encode(digest(token::text, 'sha256'), 'hex'));
  return new_id;
end;
$$;

create or replace function public.update_build(b uuid, token uuid, p jsonb)
returns boolean
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not exists (select 1 from build_owners where build_id = b and token_hash = encode(digest(token::text, 'sha256'), 'hex')) then
    raise exception 'You can only update builds you published from this browser';
  end if;
  update builds set
    title = p->>'title', author = coalesce(nullif(p->>'author', ''), 'Anonymous'), tag = coalesce(p->>'tag', 'Other'),
    notes = coalesce(p->>'notes', ''), build = coalesce(p->>'build', ''), split = coalesce(p->>'split', ''),
    level = coalesce((p->>'level')::int, 60), edits = coalesce(p->>'edits', ''), edit_count = coalesce((p->>'edit_count')::int, 0),
    updated_at = now()
  where id = b;
  return true;
end;
$$;

create or replace function public.delete_build(b uuid, token uuid)
returns boolean
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  delete from builds where id = b
    and exists (select 1 from build_owners where build_id = b and token_hash = encode(digest(token::text, 'sha256'), 'hex'));
  return found;
end;
$$;

revoke all on function public.publish_build(jsonb, uuid) from public;
revoke all on function public.update_build(uuid, uuid, jsonb) from public;
revoke all on function public.delete_build(uuid, uuid) from public;
grant execute on function public.publish_build(jsonb, uuid) to anon, authenticated;
grant execute on function public.update_build(uuid, uuid, jsonb) to anon, authenticated;
grant execute on function public.delete_build(uuid, uuid) to anon, authenticated;

-- No policies on build_votes: votes only go through this function.
create or replace function public.vote(b uuid, v uuid, up boolean)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare n int;
begin
  if up then
    insert into build_votes (build_id, voter) values (b, v) on conflict do nothing;
  else
    delete from build_votes where build_id = b and voter = v;
  end if;
  update builds set votes = (select count(*) from build_votes where build_id = b)
   where id = b
   returning votes into n;
  return coalesce(n, 0);
end;
$$;

revoke all on function public.vote(uuid, uuid, boolean) from public;
grant execute on function public.vote(uuid, uuid, boolean) to anon, authenticated;

-- Short share links (Copy link): the build + edits are stored here and the link only carries the id.
-- The id is a hash of the content, so sharing the same thing twice reuses the same row.
create table if not exists public.shares (
  id          text primary key check (char_length(id) between 6 and 16),
  created_at  timestamptz not null default now(),
  class       text not null check (char_length(class) between 1 and 20),
  build       text not null default '' check (char_length(build) <= 200),
  edits       text not null default '' check (char_length(edits) <= 40000)
);
alter table public.shares enable row level security;
drop policy if exists "read shares" on public.shares;
create policy "read shares" on public.shares for select using (true);

create or replace function public.create_share(c text, b text, e text)
returns text
language plpgsql security definer
set search_path = public, extensions
as $$
declare sid text;
begin
  sid := translate(substr(encode(digest(c || '|' || coalesce(b, '') || '|' || coalesce(e, ''), 'sha256'), 'base64'), 1, 10), '+/', '-_');
  insert into shares (id, class, build, edits) values (sid, c, coalesce(b, ''), coalesce(e, ''))
  on conflict (id) do nothing;
  return sid;
end;
$$;
revoke all on function public.create_share(text, text, text) from public;
grant execute on function public.create_share(text, text, text) to anon, authenticated;

-- Live share links: one link per class per browser that always shows the latest version.
-- Only the browser holding the secret token can update it.
create table if not exists public.share_owners (
  share_id   text primary key references public.shares (id) on delete cascade,
  token_hash text not null
);
alter table public.share_owners enable row level security;  -- no policies: unreadable from the site
alter table public.shares add column if not exists updated_at timestamptz;

create or replace function public.create_live_share(c text, b text, e text, token uuid)
returns text
language plpgsql security definer
set search_path = public, extensions
as $$
declare sid text;
begin
  loop
    sid := translate(substr(encode(gen_random_bytes(9), 'base64'), 1, 10), '+/', '-_');
    exit when not exists (select 1 from shares where id = sid);
  end loop;
  insert into shares (id, class, build, edits) values (sid, c, coalesce(b, ''), coalesce(e, ''));
  insert into share_owners (share_id, token_hash) values (sid, encode(digest(token::text, 'sha256'), 'hex'));
  return sid;
end;
$$;

create or replace function public.update_share(sid text, token uuid, b text, e text)
returns boolean
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  update shares set build = coalesce(b, ''), edits = coalesce(e, ''), updated_at = now()
   where id = sid
     and exists (select 1 from share_owners where share_id = sid and token_hash = encode(digest(token::text, 'sha256'), 'hex'));
  return found;
end;
$$;

revoke all on function public.create_live_share(text, text, text, uuid) from public;
revoke all on function public.update_share(text, uuid, text, text) from public;
grant execute on function public.create_live_share(text, text, text, uuid) to anon, authenticated;
grant execute on function public.update_share(text, uuid, text, text) to anon, authenticated;

-- Make the API see the new functions right away
notify pgrst, 'reload schema';
