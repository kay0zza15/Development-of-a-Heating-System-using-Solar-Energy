begin;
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

commit;
