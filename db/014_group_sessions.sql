alter table group_workouts add column workout jsonb;
alter table occurrences add column group_workout uuid,
  add foreign key(club,group_workout) references group_workouts(club,id) on delete set null (group_workout),
  add unique(group_workout,athlete);
