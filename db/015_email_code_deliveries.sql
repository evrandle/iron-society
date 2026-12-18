create table email_code_deliveries (
  id uuid primary key,
  email text not null references email_codes(email) on delete cascade,
  digest text not null,
  expires_at timestamptz not null
);
create index email_code_deliveries_email on email_code_deliveries(email);
alter table email_code_deliveries enable row level security;
