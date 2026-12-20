create table sms_phones (
  athlete uuid primary key references athletes(id) on delete cascade,
  phone text not null unique check(phone ~ '^\+[1-9][0-9]{7,14}$')
);

create table sms_challenges (
  athlete uuid primary key references athletes(id) on delete cascade,
  id uuid not null,
  phone text not null check(phone ~ '^\+[1-9][0-9]{7,14}$'),
  digest text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0
);

create table sms_receipts (
  sid text primary key,
  athlete uuid not null references athletes(id) on delete cascade
);
