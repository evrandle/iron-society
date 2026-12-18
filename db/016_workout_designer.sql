alter table occurrences add column flexible boolean not null default false;

insert into templates(id,club,athlete,name,exercises,visibility,input_units,created_at)
select v.id,v.club,p.author,left(coalesce(v.session_title,p.title),82)||' · v'||v.version,
  v.exercises,'club',v.input_units,v.created_at
from plan_versions v join plans p on (p.club,p.id)=(v.club,v.plan);
