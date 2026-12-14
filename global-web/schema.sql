begin;

create table if not exists public.heater_state (
  id integer primary key check (id = 1),
  input_temp double precision,
  output_temp double precision,
  running boolean not null default false,
  speed integer not null default 170 check (speed between 0 and 255),
  updated_at timestamptz,
  ack uuid,
  command jsonb
);

alter table public.heater_state enable row level security;
revoke all on public.heater_state from public;
insert into public.heater_state (id) values (1) on conflict do nothing;

create table if not exists public.heater_history (
  recorded_at timestamptz primary key,
  input_temp double precision,
  output_temp double precision
);

alter table public.heater_history enable row level security;
revoke all on public.heater_history from public;

create table if not exists public.heater_weather (
  observed_at timestamptz primary key,
  temperature double precision not null
);
alter table public.heater_weather enable row level security;
revoke all on public.heater_weather from public;

ALTER TABLE public.heater_state ADD COLUMN IF NOT EXISTS room_temp double precision;
ALTER TABLE public.heater_history ADD COLUMN IF NOT EXISTS room_temp double precision;

ALTER TABLE public.heater_state ADD COLUMN IF NOT EXISTS pressure_hpa jsonb;
ALTER TABLE public.heater_history ADD COLUMN IF NOT EXISTS pressure_hpa jsonb;

create or replace function public.record_heater_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $room_history$
begin
  insert into public.heater_history (recorded_at, input_temp, output_temp, room_temp, pressure_hpa)
  values (
    date_bin(interval '30 seconds', new.updated_at, timestamptz '2000-01-01 00:00:00+00'),
    new.input_temp,
    new.output_temp,
    new.room_temp,
    new.pressure_hpa
  )
  on conflict (recorded_at) do nothing;

  delete from public.heater_history
  where recorded_at < new.updated_at - interval '90 days';

  return new;
end;
$room_history$;

revoke execute on function public.record_heater_history() from public;

drop trigger if exists save_heater_history on public.heater_state;
create trigger save_heater_history
after update of updated_at on public.heater_state
for each row when (new.updated_at is not null)
execute function public.record_heater_history();

create table if not exists public.heater_solar (
  recorded_at timestamptz primary key,
  raw double precision not null check (raw between 0 and 4095),
  voltage_mv double precision not null check (voltage_mv between 0 and 5000),
  measurement_valid boolean not null
);
alter table public.heater_solar enable row level security;
revoke all on public.heater_solar from public;

commit;
