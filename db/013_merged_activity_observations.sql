alter table activity_reviews add column archived_observations jsonb not null default '[]';

with archived as (
  delete from observations o using activity_reviews r
  where r.imported=o.workout and r.decision='merge' returning o.*
), grouped as (
  select workout,jsonb_agg(to_jsonb(archived)) observations from archived group by workout
)
update activity_reviews r set archived_observations=g.observations
from grouped g where g.workout=r.imported and r.decision='merge';
