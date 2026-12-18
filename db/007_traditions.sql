create table club_events (
  id uuid primary key default gen_random_uuid(), club uuid not null, author uuid not null,
  name text not null, kind text not null check(kind in ('challenge','matchups','combine')),
  starts date not null, ends date not null check(ends >= starts),
  rules jsonb not null, created_at timestamptz not null default now(),
  unique(club,id), foreign key(club,author) references memberships(club,athlete)
);
create index club_events_calendar on club_events(club,starts desc,id);
create table club_event_entries (
  club uuid not null, event uuid not null, athlete uuid not null, division text not null default 'open',
  primary key(event,athlete), unique(club,event,athlete),
  foreign key(club,event) references club_events(club,id) on delete cascade,
  foreign key(club,athlete) references memberships(club,athlete)
);
create table club_event_attempts (
  id uuid primary key, club uuid not null, event uuid not null, athlete uuid not null, judge uuid not null,
  discipline text not null, value numeric(25,8) not null, stamp timestamptz not null,
  state text not null default 'pending' check(state in ('pending','confirmed','disputed','accepted','rejected')),
  decision text, resolved_by uuid,
  foreign key(club,event,athlete) references club_event_entries(club,event,athlete) on delete cascade,
  foreign key(club,judge) references memberships(club,athlete),
  foreign key(club,resolved_by) references memberships(club,athlete)
);
create index club_attempt_scope on club_event_attempts(club,event,athlete,discipline);
create table club_awards (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null, author uuid not null,
  name text not null, kind text not null check(kind in ('trophy','belt')),
  awarded_at timestamptz not null,
  foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,author) references memberships(club,athlete)
);
create index club_awards_timeline on club_awards(club,awarded_at desc,id);
alter table club_events enable row level security;
alter table club_event_entries enable row level security;
alter table club_event_attempts enable row level security;
alter table club_awards enable row level security;
