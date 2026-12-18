update connected_activities a set external_id=c.external_owner||':'||a.external_id
from training_connections c where a.connection=c.id and c.provider='strava' and c.external_owner is not null;
