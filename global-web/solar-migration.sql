begin;
create table if not exists public.heater_solar (
  recorded_at timestamptz primary key,
  raw double precision not null check (raw between 0 and 4095),
  voltage_mv double precision not null check (voltage_mv between 0 and 5000),
  measurement_valid boolean not null
);
alter table public.heater_solar enable row level security;
revoke all on public.heater_solar from public;
commit;
-- No automatic deletion: retain experimental samples until explicitly archived.
