create table training_connections (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null,
  provider text not null check(provider in ('strava','apple-health')), external_owner text,
  scopes text[] not null default '{}', credentials text, expires_at timestamptz,
  device_digest text unique, status text not null default 'active' check(status in ('active','disconnected','revoked')),
  last_sync timestamptz, next_sync timestamptz, error text,
  foreign key(club,athlete) references memberships(club,athlete), unique(club,athlete,id),
  unique(club,athlete,provider)
);
create unique index training_connections_owner on training_connections(provider,external_owner) where status='active';
create table connection_states (
  digest text primary key, club uuid not null, athlete uuid not null, purpose text not null check(purpose in ('strava','apple-health')),
  expires_at timestamptz not null, foreign key(club,athlete) references memberships(club,athlete)
);
create table connected_activities (
  connection uuid not null, club uuid not null, athlete uuid not null, external_id text not null,
  workout uuid, sport text not null, started_at timestamptz not null, seconds int not null, meters numeric(14,3) not null,
  state text not null default 'present' check(state in ('present','removed','dismissed')),
  primary key(connection,external_id),
  foreign key(club,athlete,connection) references training_connections(club,athlete,id) on delete cascade,
  foreign key(club,athlete,workout) references workouts(club,athlete,id) on delete set null (workout),
  unique(workout)
);
create table connection_events (
  event_key text primary key, owner_id text not null, object_id text not null,
  object_type text not null, aspect text not null, observed_at timestamptz not null,
  processed_at timestamptz
);
create index connection_events_pending on connection_events(owner_id,observed_at) where processed_at is null;
create table activity_reviews (
  club uuid not null, athlete uuid not null, imported uuid not null, candidate uuid not null,
  decision text not null check(decision in ('merge','separate')),
  primary key(imported,candidate),
  foreign key(club,athlete,imported) references workouts(club,athlete,id) on delete cascade,
  foreign key(club,athlete,candidate) references workouts(club,athlete,id) on delete cascade
);
create unique index one_merged_activity on activity_reviews(imported) where decision='merge';
alter table workouts add column private_provider text check(private_provider in ('strava','apple-health'));
alter table workouts add constraint connected_workouts_private check(private_provider is null or visibility='private');
alter table connection_states enable row level security;
alter table training_connections enable row level security;
alter table connected_activities enable row level security;
alter table connection_events enable row level security;
alter table activity_reviews enable row level security;
