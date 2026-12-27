-- Live Edge Board (operators only for now).
-- live_odds_cache: one shared copy of each paid odds pull, read and written by the live-odds edge
-- function with the service role. RLS on with no policy means nobody else can touch it.
create table if not exists public.live_odds_cache (
  key text primary key,
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.live_odds_cache enable row level security;
revoke all on public.live_odds_cache from anon, authenticated;

-- live_picks: every bet the engine fires, written before the result is known. One row per side per
-- game per book, because repeats would fake the sample size.
create table if not exists public.live_picks (
  key text primary key,
  created_at timestamptz not null default now(),
  sport text not null,
  gid text not null,
  game text not null,
  clock text,
  book text not null,
  label text not null,
  market text not null,
  prop boolean not null default false,
  side text not null,
  player text,
  point numeric,
  price integer not null,
  p numeric not null,
  ev numeric not null,
  tier smallint not null,
  units numeric not null,
  later_p numeric,
  result text check (result in ('W', 'L', 'P'))
);
create index if not exists live_picks_open_idx on public.live_picks (created_at) where result is null;
alter table public.live_picks enable row level security;
revoke all on public.live_picks from anon, authenticated;
grant select, insert, update on public.live_picks to authenticated;
drop policy if exists "operators read live picks" on public.live_picks;
drop policy if exists "operators log live picks" on public.live_picks;
drop policy if exists "operators grade live picks" on public.live_picks;
create policy "operators read live picks" on public.live_picks for select to authenticated using ((select public.is_admin()));
create policy "operators log live picks" on public.live_picks for insert to authenticated with check ((select public.is_admin()));
create policy "operators grade live picks" on public.live_picks for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
