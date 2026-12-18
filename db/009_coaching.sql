create table coaching_preferences (
  club uuid not null, athlete uuid not null, tone text not null default 'straight' check(tone in ('straight','sportswriter','friendly roast')),
  opt_out boolean not null default false, external boolean not null default false,
  primary key(club,athlete), foreign key(club,athlete) references memberships(club,athlete)
);
create table coaching_reports (
  club uuid not null references clubs(id) on delete cascade, week date not null,
  fingerprint text not null, sources uuid[] not null, style text, delivered_at timestamptz not null,
  primary key(club,week)
);
create table coaching_feedback (
  club uuid not null, week date not null, athlete uuid not null, helpful boolean not null,
  primary key(club,week,athlete),
  foreign key(club,week) references coaching_reports(club,week) on delete cascade,
  foreign key(club,athlete) references memberships(club,athlete)
);
create table coaching_proposals (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null,
  preview jsonb not null, approved jsonb, created_at timestamptz not null,
  foreign key(club,athlete) references memberships(club,athlete)
);
create index coaching_proposals_owner on coaching_proposals(club,athlete,created_at desc);
alter table coaching_preferences enable row level security;
alter table coaching_reports enable row level security;
alter table coaching_feedback enable row level security;
alter table coaching_proposals enable row level security;
