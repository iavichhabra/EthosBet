-- Drop existing tables and triggers cleanly, then recreate
drop trigger if exists players_updated_at on players;
drop trigger if exists withdrawals_updated_at on withdrawals;
drop function if exists update_updated_at();

drop table if exists withdrawals;
drop table if exists bets;
drop table if exists deposits;
drop table if exists players;

-- Players
create table players (
  id                  uuid primary key default gen_random_uuid(),
  wallet              text unique not null,
  ethos_profile_id    integer,
  ethos_username      text,
  ethos_display       text,
  ethos_avatar        text,
  ethos_score         integer,
  xp_balance          integer not null default 0,
  -- Snapshot of user's Ethos xpTotal at last deposit check.
  -- deposit_amount = live_xpTotal - ethos_xp_snapshot
  ethos_xp_snapshot   integer not null default 0,
  created_at          timestamptz default now(),
  updated_at          timestamptz default now()
);

-- Deposits
create table deposits (
  id              uuid primary key default gen_random_uuid(),
  player_id       uuid references players(id) on delete cascade,
  wallet          text not null,
  amount          integer not null,
  tip_activity_id text unique not null,
  created_at      timestamptz default now()
);

-- Bets
create table bets (
  id          uuid primary key default gen_random_uuid(),
  player_id   uuid references players(id) on delete cascade,
  wallet      text not null,
  game_type   text not null,
  bet_amount  integer not null,
  result      text not null,
  payout      integer not null default 0,
  multiplier  text,
  segment     text,
  created_at  timestamptz default now()
);

-- Withdrawals
create table withdrawals (
  id           uuid primary key default gen_random_uuid(),
  player_id    uuid references players(id) on delete cascade,
  wallet       text not null,
  ethos_handle text,
  amount       integer not null,
  status       text not null default 'pending',
  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);

-- Auto-update updated_at
create or replace function update_updated_at()
returns trigger as $$
begin new.updated_at = now(); return new; end;
$$ language plpgsql;

create trigger players_updated_at
  before update on players
  for each row execute function update_updated_at();

create trigger withdrawals_updated_at
  before update on withdrawals
  for each row execute function update_updated_at();

-- Disable RLS
alter table players     disable row level security;
alter table deposits    disable row level security;
alter table bets        disable row level security;
alter table withdrawals disable row level security;
