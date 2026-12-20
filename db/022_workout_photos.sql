alter table progress_photos add column workout uuid;
alter table progress_photos add foreign key (club,athlete,workout)
  references workouts(club,athlete,id) on delete cascade;
create index progress_photos_workout on progress_photos(workout) where workout is not null;
