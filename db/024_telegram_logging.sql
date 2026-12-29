create table telegram_links (
  athlete uuid primary key references athletes(id) on delete cascade,
  chat_id bigint unique not null check(chat_id>0),
  clarification jsonb
);

create table telegram_link_codes (
  athlete uuid primary key references athletes(id) on delete cascade,
  digest text not null unique,
  expires_at timestamptz not null
);

create table telegram_receipts (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);
create index telegram_receipts_age on telegram_receipts(received_at);

create table telegram_recap_deliveries (
  workout uuid primary key references workouts(id) on delete cascade
);
