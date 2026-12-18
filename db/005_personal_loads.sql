alter table enrollments add column if not exists load_overrides_g jsonb not null default '{}';

update enrollments e
set load_overrides_g = coalesce((
  select jsonb_object_agg(
    lift.key || case when lift.ordinal > 1 then ':' || lift.ordinal::text else '' end,
    (lift.exercise->>'load')::numeric * case when o.prescription->>'units' = 'metric' then 1000 else 453.59237 end
    order by o.original_due
  )
  from occurrences o cross join lateral (
    select exercise,key,row_number() over (partition by key order by position) ordinal
    from jsonb_array_elements(o.prescription->'exercises') with ordinality as x(exercise,position)
    cross join lateral (select btrim(regexp_replace(lower(exercise->>'name'), '[^a-z0-9]+', '-', 'g'), '-') key) slug
    where exercise->>'kind'='strength'
  ) lift
  where o.club=e.club and o.athlete=e.athlete and o.plan_version=e.plan_version
    and lift.exercise->>'source'='Manual override'
    and jsonb_typeof(lift.exercise->'load')='number'
), '{}');
