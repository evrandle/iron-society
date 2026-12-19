alter table templates alter column athlete drop not null;
alter table templates add column library_key text,
  add constraint library_template_owner check (
    (library_key is null and athlete is not null) or
    (library_key is not null and athlete is null and visibility='club')
  ),
  add unique (club,library_key);

create function seed_workout_library(target_club uuid) returns void language sql as $$
  insert into templates(club,library_key,name,exercises,visibility)
  select target_club,library.key,library.name,(
    select jsonb_agg(jsonb_build_object(
      'kind','strength','name',lift->>0,'sets',lift->1,'reps',lift->2,'repsMax',lift->3,
      'rest',lift->4,'effort',lift->5
    ) || case when lift->6 is null then '{}'::jsonb else jsonb_build_object('instructions',lift->>6) end order by position)
    from jsonb_array_elements(library.lifts) with ordinality as rows(lift,position)
  ),'club'
  from (values
    ('push','Push · Chest, Shoulders & Triceps','[["Bench press",4,5,8,180,8],["Strict overhead press",3,6,8,150,8],["Incline dumbbell press",3,8,12,120,8],["Dumbbell lateral raise",3,12,15,75,8],["Cable triceps pushdown",3,10,15,75,8]]'::jsonb),
    ('pull','Pull · Back, Rear Delts & Biceps','[["Strict pull-ups",4,5,8,150,8],["Barbell row",4,6,10,150,8],["Seated cable row",3,10,12,120,8],["Cable face pull",3,12,15,75,8],["Hammer curl",3,10,12,75,8]]'),
    ('legs','Legs · Balanced Strength','[["Back squat",4,5,8,180,8],["Romanian deadlift",3,6,10,150,8],["Leg press",3,10,12,120,8],["Seated leg curl",3,10,15,90,8],["Standing calf raise",3,12,15,75,8]]'),
    ('upper-a','Upper A · Bench & Row','[["Bench press",4,4,6,180,8],["Barbell row",4,6,8,150,8],["Lat pulldown",3,8,12,120,8],["Dumbbell shoulder press",3,8,12,120,8],["Dumbbell curl",2,10,15,75,8]]'),
    ('upper-b','Upper B · Pull-up & Incline Press','[["Strict pull-ups",4,5,8,180,8],["Incline dumbbell press",4,6,10,150,8],["Chest-supported dumbbell row",3,8,12,120,8],["Dumbbell lateral raise",3,12,15,75,8],["Overhead cable triceps extension",3,10,15,75,8]]'),
    ('lower-a','Lower A · Squat & Single-Leg','[["Back squat",4,4,6,180,8],["Bulgarian split squat",3,8,10,120,8,"Reps per leg; rest after both sides."],["Seated leg curl",3,10,15,90,8],["Standing calf raise",4,10,15,90,8],["Cable crunch",3,10,15,75,8]]'),
    ('lower-b','Lower B · Deadlift & Glutes','[["Deadlift",4,3,5,180,7],["Barbell hip thrust",3,8,12,150,8],["Leg press",3,10,12,120,8],["Lying leg curl",3,10,15,90,8],["Seated calf raise",3,12,15,75,8]]'),
    ('chest-triceps','Chest & Triceps','[["Bench press",4,5,8,180,8],["Incline dumbbell press",4,8,12,120,8],["Cable chest fly",3,10,15,90,8],["Cable triceps pushdown",3,10,15,75,8],["Overhead cable triceps extension",3,10,15,75,8]]'),
    ('back-biceps','Back & Biceps','[["Barbell row",4,6,8,180,8],["Lat pulldown",4,8,12,120,8],["Chest-supported dumbbell row",3,10,12,120,8],["Dumbbell curl",3,10,12,75,8],["Hammer curl",3,10,15,75,8]]'),
    ('shoulders-arms','Shoulders & Arms','[["Strict overhead press",4,5,8,180,8],["Dumbbell lateral raise",3,12,15,90,8],["Cable face pull",3,12,15,90,8],["Dumbbell curl",3,10,15,90,8],["Overhead cable triceps extension",3,10,15,90,8],["Hammer curl",2,10,15,75,8]]'),
    ('quad-focus','Lower · Quad Focus','[["Front squat",4,5,8,180,8],["Leg press",3,8,12,150,8],["Bulgarian split squat",3,8,10,120,8,"Reps per leg; rest after both sides."],["Leg extension",3,12,15,90,8],["Standing calf raise",3,12,15,75,8]]'),
    ('posterior-chain','Lower · Glutes & Hamstrings','[["Romanian deadlift",4,6,8,180,8],["Barbell hip thrust",4,8,10,150,8],["Dumbbell reverse lunge",3,8,10,120,8,"Reps per leg; rest after both sides."],["Seated leg curl",3,10,15,90,8],["Back extension",2,10,15,75,7]]')
  ) as library(key,name,lifts)
  on conflict(club,library_key) do nothing;
$$;

create function seed_new_club_workout_library() returns trigger language plpgsql as $$
begin
  perform seed_workout_library(new.id);
  return new;
end;
$$;

create trigger seed_club_workout_library after insert on clubs
for each row execute function seed_new_club_workout_library();

select seed_workout_library(id) from clubs;
