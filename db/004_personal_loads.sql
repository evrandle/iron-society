alter table enrollments add column load_overrides_g jsonb not null default '{}';

update enrollments e
set load_overrides_g = coalesce((
  select jsonb_object_agg(
    btrim(regexp_replace(lower(x->>'name'), '[^a-z0-9]+', '-', 'g'), '-'),
    (x->>'load')::numeric * case when o.prescription->>'units' = 'metric' then 1000 else 453.59237 end
    order by o.original_due
  )
  from occurrences o cross join lateral jsonb_array_elements(o.prescription->'exercises') x
  where o.club=e.club and o.athlete=e.athlete and o.plan_version=e.plan_version
    and x->>'source'='Manual override' and x->>'kind'='strength'
    and jsonb_typeof(x->'load')='number'
), '{}');
