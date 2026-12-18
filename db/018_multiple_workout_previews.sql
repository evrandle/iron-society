drop index one_running;
create unique index one_running on workouts(athlete) where status='active' and started_at is not null;
alter table workouts add column log_date date;
