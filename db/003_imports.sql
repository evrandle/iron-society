create table training_imports (
  club uuid not null, athlete uuid not null, fingerprint text not null, workout uuid not null,
  imported_at timestamptz not null default now(), primary key(club,athlete,fingerprint),
  foreign key(club,athlete,workout) references workouts(club,athlete,id) on delete cascade
);
alter table training_imports enable row level security;
