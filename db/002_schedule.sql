alter type occurrence_status add value 'superseded';
alter table plan_versions add column input_units text not null default 'imperial' check(input_units in ('imperial','metric'));
alter table templates add column input_units text not null default 'imperial' check(input_units in ('imperial','metric'));
alter table plan_versions add column session_title text;
create table plan_votes (
  club uuid not null, athlete uuid not null, plan_version uuid not null, support boolean not null,
  created_at timestamptz not null default now(), primary key(athlete,plan_version),
  foreign key(club,athlete) references memberships(club,athlete),
  foreign key(club,plan_version) references plan_versions(club,id)
);
create table group_workouts (
  id uuid primary key default gen_random_uuid(), club uuid not null, host uuid not null,
  title text not null, due date not null, created_at timestamptz not null default now(),
  foreign key(club,host) references memberships(club,athlete), unique(club,id)
);
create index group_workout_calendar on group_workouts(club,due);
create table group_rsvps (
  group_workout uuid not null, club uuid not null, athlete uuid not null, attending boolean not null,
  primary key(group_workout,athlete), foreign key(club,group_workout) references group_workouts(club,id),
  foreign key(club,athlete) references memberships(club,athlete)
);
alter table plan_votes enable row level security;
alter table group_workouts enable row level security;
alter table group_rsvps enable row level security;
