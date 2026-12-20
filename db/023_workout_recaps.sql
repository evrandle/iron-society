alter table workouts
  add column recap jsonb,
  add column recap_dependencies jsonb not null default '[]',
  add column recap_job uuid,
  add column recap_requested_at timestamptz;
