-- Talent Lab: public builds with thumbs-up votes.
-- Run this once in your Supabase project: SQL Editor -> New query -> paste -> Run.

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

-- Anyone can read and publish builds. Nobody can edit or delete them from the site
-- (you can still delete spam in the Supabase Table Editor).
drop policy if exists "read builds" on public.builds;
create policy "read builds" on public.builds for select using (true);
drop policy if exists "publish builds" on public.builds;
create policy "publish builds" on public.builds for insert with check (votes = 0);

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
