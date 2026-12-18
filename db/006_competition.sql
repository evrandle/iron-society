alter table observations drop constraint observations_value_check;
alter table observations add check (value > 0 or metric = 'sit-and-reach');
alter table observations add column local_date date, add column timezone text;

alter table occurrences add column committed_at timestamptz, add column superseded_at timestamptz;
update occurrences o set committed_at=least(v.created_at, o.original_due::timestamp at time zone c.timezone)
  from plan_versions v, clubs c where o.plan_version=v.id and c.id=o.club;
update occurrences set committed_at=now() where committed_at is null;
alter table occurrences alter column committed_at set default now(), alter column committed_at set not null;
update occurrences set superseded_at=committed_at where status='superseded';
create index occurrence_commitment on occurrences(club,original_due,athlete);

create table seasons (
  id uuid primary key default gen_random_uuid(), club uuid not null references clubs(id),
  name text not null, starts_on date not null, ends_on date not null,
  state text not null default 'draft' check(state in ('draft','open','locked','review','final')),
  rules jsonb not null, review_at timestamptz, revision int not null default 0,
  unique(club,id)
);
create table season_entries (
  club uuid not null, season uuid not null, athlete uuid not null,
  exhibition boolean not null, withdrawn boolean not null default false,
  weeks date[] not null, goals jsonb not null, baselines jsonb not null,
  primary key(season,athlete), unique(club,season,athlete),
  foreign key(club,season) references seasons(club,id) on delete cascade,
  foreign key(club,athlete) references memberships(club,athlete)
);
create table season_exemptions (
  club uuid not null, season uuid not null, athlete uuid not null, occurrence uuid not null,
  primary key(season,occurrence),
  foreign key(club,season,athlete) references season_entries(club,season,athlete) on delete cascade,
  foreign key(club,athlete,occurrence) references occurrences(club,athlete,id) on delete cascade
);
create table season_events (
  club uuid not null, season uuid not null, athlete uuid not null, event text not null,
  score numeric(8,5) not null check(score between 0 and 100),
  primary key(season,athlete,event),
  foreign key(club,season,athlete) references season_entries(club,season,athlete) on delete cascade
);
create table season_snapshots (
  club uuid not null, season uuid not null, revision int not null,
  created_at timestamptz not null, author uuid not null, reason text not null, standings jsonb not null,
  primary key(season,revision),
  foreign key(club,season) references seasons(club,id) on delete cascade,
  foreign key(club,author) references memberships(club,athlete)
);
alter table seasons enable row level security;
alter table season_entries enable row level security;
alter table season_exemptions enable row level security;
alter table season_events enable row level security;
alter table season_snapshots enable row level security;
