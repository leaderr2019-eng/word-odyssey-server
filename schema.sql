create table if not exists public.wo_players (
 id text primary key, token_hash text not null, name text not null, avatar text not null,
 score integer not null default 0, weekly integer not null default 0, week text not null,
 revision integer not null default 0, save jsonb
);
alter table public.wo_players enable row level security;
revoke all on public.wo_players from anon, authenticated;
