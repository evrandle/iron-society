alter table club_event_entries add column team text;
create table challenge_disputes (
  club uuid not null, event uuid not null, athlete uuid not null,
  reason text not null, filed_at timestamptz not null, decision text, outcome boolean, decided_by uuid,
  primary key(event,athlete),
  foreign key(club,event,athlete) references club_event_entries(club,event,athlete) on delete cascade,
  foreign key(club,decided_by) references memberships(club,athlete)
);
create index challenge_disputes_club on challenge_disputes(club,event);
alter table challenge_disputes enable row level security;
create table progress_photos (
  id uuid primary key default gen_random_uuid(), club uuid not null, athlete uuid not null,
  caption text not null, pixels bytea not null, visibility sharing not null default 'private',
  taken_on date not null, created_at timestamptz not null default now(),
  foreign key(club,athlete) references memberships(club,athlete)
);
create index progress_photos_recent on progress_photos(club,athlete,created_at desc);
alter table progress_photos enable row level security;
