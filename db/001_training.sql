create extension if not exists pgcrypto;
create type member_role as enum ('owner','commissioner','member');
create type member_status as enum ('active','removed');
create type sharing as enum ('private','club');
create type workout_status as enum ('active','completed','discarded');
create type occurrence_status as enum ('scheduled','skipped');
create table athletes (
  id uuid primary key default gen_random_uuid(), email text unique not null,
  name text not null, initials text not null default '', units text not null default 'imperial',
  timezone text not null default 'America/Los_Angeles', days int[] not null default '{}',
  sharing sharing not null default 'private', onboarded boolean not null default false,
  created_at timestamptz not null default now()
);
create table email_codes (email text primary key, digest text not null, expires_at timestamptz not null, tries int not null default 0);
create table auth_limits (bucket text not null, time_window bigint not null, hits int not null default 1, primary key(bucket,time_window));
create table logins (digest text primary key, athlete uuid not null references athletes(id) on delete cascade, expires_at timestamptz not null);
create table clubs (
  id uuid primary key default gen_random_uuid(), name text not null,
  timezone text not null default 'America/Los_Angeles', created_at timestamptz not null default now()
);
create table memberships (
  club uuid references clubs(id) on delete cascade, athlete uuid references athletes(id) on delete cascade,
  role member_role not null default 'member', status member_status not null default 'active',
  created_at timestamptz not null default now(), primary key(club,athlete)
);
create unique index one_owner on memberships(club) where role='owner' and status='active';
create table invites (
  id uuid primary key default gen_random_uuid(), club uuid not null references clubs(id) on delete cascade,
  inviter uuid not null, digest text unique not null, recipient text,
  expires_at timestamptz not null, revoked_at timestamptz, accepted_by uuid references athletes(id),
  created_at timestamptz not null default now(), foreign key(club,inviter) references memberships(club,athlete)
);
create table templates (
  id uuid primary key default gen_random_uuid(), club uuid not null references clubs(id) on delete cascade,
  athlete uuid not null, name text not null, exercises jsonb not null, visibility sharing not null default 'private',
  version int not null default 1, created_at timestamptz not null default now(),
  foreign key(club,athlete) references memberships(club,athlete), unique(club,id)
);
create table favorites (
  club uuid not null, athlete uuid not null, template uuid not null,
  primary key(athlete,template), foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,template) references templates(club,id) on delete cascade
);
create table plans (
  id uuid primary key default gen_random_uuid(), club uuid not null references clubs(id) on delete cascade,
  author uuid not null, title text not null, created_at timestamptz not null default now(),
  foreign key(club,author) references memberships(club,athlete), unique(club,id)
);
create table plan_versions (
  id uuid primary key default gen_random_uuid(), club uuid not null, plan uuid not null,
  version int not null, starts_on date not null, weeks int not null, weekdays int[] not null,
  lighter_weeks int[] not null default '{}', exercises jsonb not null, created_at timestamptz not null default now(),
  unique(plan,version), unique(club,id), foreign key(club,plan) references plans(club,id)
);
create table enrollments (
  club uuid not null, athlete uuid not null, plan_version uuid not null,
  created_at timestamptz not null default now(), primary key(athlete,plan_version),
  foreign key(club,athlete) references memberships(club,athlete), foreign key(club,plan_version) references plan_versions(club,id)
);
create table occurrences (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null, plan_version uuid,
  title text not null, original_due date not null, due date not null, prescription jsonb not null,
  overridden boolean not null default false, status occurrence_status not null default 'scheduled',
  version int not null default 1,
  unique(club,athlete,id), unique(athlete,plan_version,original_due),
  foreign key(club,athlete) references memberships(club,athlete), foreign key(club,plan_version) references plan_versions(club,id)
);
create index occurrence_calendar on occurrences(club,due,athlete);
create table workouts (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null, occurrence uuid,
  title text not null, status workout_status not null default 'active', performed_at timestamptz not null,
  local_date date not null, timezone text not null, started_at timestamptz not null default now(),
  finished_at timestamptz, visibility sharing not null default 'private', version int not null default 1,
  draft jsonb not null, note text not null default '', volume_g numeric(25,5) not null default 0,
  distance_mm bigint not null default 0,
  unique(club,athlete,id), foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,athlete,occurrence) references occurrences(club,athlete,id)
);
create unique index one_running on workouts(athlete) where status='active';
create unique index one_occurrence_workout on workouts(occurrence) where status<>'discarded';
create index workout_history on workouts(club,athlete,performed_at);
create table observations (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null, workout uuid,
  metric text not null, protocol text not null, attempt text not null, value numeric(25,8) not null check(value>0),
  performed_at timestamptz not null, visibility sharing not null, source text not null,
  unique(workout,metric,protocol,attempt), foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,athlete,workout) references workouts(club,athlete,id) on delete cascade
);
create index observations_scope on observations(club,metric,protocol,performed_at);
create table goals (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null,
  title text not null, metric text not null, protocol text not null, baseline numeric(25,8) not null,
  target numeric(25,8) not null check(target<>baseline), baseline_on date not null default current_date,
  horizon text not null, deadline date, visibility sharing not null,
  version int not null default 1, archived boolean not null default false, created_at timestamptz not null default now(),
  foreign key(club,athlete) references memberships(club,athlete)
);
create table goal_versions (
  goal uuid references goals(id) on delete cascade, version int not null, snapshot jsonb not null,
  created_at timestamptz not null default now(), primary key(goal,version)
);
create table feed_events (
  workout uuid primary key, club uuid not null, athlete uuid not null,
  created_at timestamptz not null default now(),
  foreign key(club,athlete,workout) references workouts(club,athlete,id) on delete cascade,
  unique(club,workout)
);
create index feed_cursor on feed_events(club,created_at desc,workout desc);
create table reactions (
  club uuid not null, workout uuid not null, athlete uuid not null, emoji text not null,
  primary key(workout,athlete,emoji), foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,workout) references feed_events(club,workout) on delete cascade
);
create table comments (
  id uuid primary key default gen_random_uuid(), club uuid not null, workout uuid not null,
  athlete uuid not null, body text not null, created_at timestamptz not null default now(),
  foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,workout) references feed_events(club,workout) on delete cascade
);
create table operation_receipts (
  athlete uuid references athletes(id) on delete cascade, operation uuid not null, club uuid not null,
  kind text not null, result jsonb not null, created_at timestamptz not null default now(),
  primary key(athlete,operation), foreign key(club,athlete) references memberships(club,athlete)
);
create table outbox (
  id bigint generated always as identity primary key, club uuid not null references clubs(id) on delete cascade,
  source uuid not null, kind text not null, created_at timestamptz not null default now(), dedupe_key text not null unique
);
-- No direct end-user connections. Protect all tables against accidental grants.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname='public' loop
    execute format('alter table %I enable row level security',t.tablename);
  end loop;
end $$;
