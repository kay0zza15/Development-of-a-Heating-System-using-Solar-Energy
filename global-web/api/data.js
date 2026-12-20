import { randomUUID, timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

const reply = (data, status = 200) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store' }
});

function authorized(request, secret) {
  if (!secret || secret.length < 32) return false;
  const actual = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function requiredState([row]) {
  if (!row) throw new Error('Heater state missing');
  return row;
}

const validTemperature = value => value === null ||
  (Number.isFinite(value) && value >= -100 && value <= 200);

// Bootstrap only from a successfully authenticated device POST.
// Fixed, additive migration; public GET requests never modify the schema.
let solarStorageReady = false;
let nextSolarStorageCheck = 0;
async function ensureSolarStorage() {
  if (solarStorageReady || Date.now() < nextSolarStorageCheck) return;
  nextSolarStorageCheck = Date.now() + 60000;
  try {
    const migration = neon(process.env.DATABASE_URL, {
      fetchOptions: { signal: AbortSignal.timeout(1800) }
    });
    const [row] = await migration`SELECT to_regclass('public.heater_solar') IS NOT NULL AS present`;
    if (!row?.present) {
      await migration.transaction([
        migration`
          CREATE TABLE IF NOT EXISTS public.heater_solar (
            recorded_at timestamptz PRIMARY KEY,
            raw double precision NOT NULL CHECK (raw BETWEEN 0 AND 4095),
            voltage_mv double precision NOT NULL CHECK (voltage_mv BETWEEN 0 AND 5000),
            measurement_valid boolean NOT NULL
          )
        `,
        migration`ALTER TABLE public.heater_solar ENABLE ROW LEVEL SECURITY`,
        migration`REVOKE ALL ON public.heater_solar FROM public`
      ]);
    }
    solarStorageReady = true;
  } catch {
    // A missing CREATE privilege or transient error must not stop heater controls.
    console.error('Automatic solar storage initialization failed; see solar-migration.sql');
  }
}


let roomStorageReady = false;
let nextRoomStorageCheck = 0;
async function ensureRoomStorage() {
  if (roomStorageReady || Date.now() < nextRoomStorageCheck) return roomStorageReady;
  nextRoomStorageCheck = Date.now() + 60000;
  try {
    const migration = neon(process.env.DATABASE_URL, {
      fetchOptions: { signal: AbortSignal.timeout(1800) }
    });
    const [row] = await migration`SELECT
      (SELECT count(*) = 2 FROM information_schema.columns
       WHERE table_schema = 'public'
       AND table_name IN ('heater_state', 'heater_history') AND column_name = 'room_temp')
      AND COALESCE(strpos(pg_get_functiondef(to_regprocedure('public.record_heater_history()')), 'new.room_temp') > 0, false) AS present`;
    if (!row?.present) {
      await migration.transaction([
        migration`ALTER TABLE public.heater_state ADD COLUMN IF NOT EXISTS room_temp double precision`,
        migration`ALTER TABLE public.heater_history ADD COLUMN IF NOT EXISTS room_temp double precision`,
        migration`create or replace function public.record_heater_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $room_history$
begin
  insert into public.heater_history (recorded_at, input_temp, output_temp, room_temp)
  values (
    date_bin(interval '30 seconds', new.updated_at, timestamptz '2000-01-01 00:00:00+00'),
    new.input_temp,
    new.output_temp,
    new.room_temp
  )
  on conflict (recorded_at) do nothing;

  delete from public.heater_history
  where recorded_at < new.updated_at - interval '90 days';

  return new;
end;
$room_history$;`
      ]);
    }
    roomStorageReady = true;
  } catch {
    console.error('Room storage initialization failed; see room-migration.sql');
  }
  return roomStorageReady;
}


let pressureStorageReady = false;
let nextPressureStorageCheck = 0;
async function ensurePressureStorage() {
  if (pressureStorageReady || Date.now() < nextPressureStorageCheck) return pressureStorageReady;
  nextPressureStorageCheck = Date.now() + 60000;
  try {
    const migration = neon(process.env.DATABASE_URL, {
      fetchOptions: { signal: AbortSignal.timeout(1800) }
    });
    const [row] = await migration`SELECT
      (SELECT count(*) = 2 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('heater_state', 'heater_history')
         AND column_name = 'pressure_hpa')
      AND COALESCE(strpos(pg_get_functiondef(to_regprocedure('public.record_heater_history()')), 'new.pressure_hpa') > 0, false) AS present`;
    if (!row?.present) {
      await migration.transaction([
        migration`ALTER TABLE public.heater_state ADD COLUMN IF NOT EXISTS pressure_hpa jsonb`,
        migration`ALTER TABLE public.heater_history ADD COLUMN IF NOT EXISTS pressure_hpa jsonb`,
        migration`create or replace function public.record_heater_history()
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
$room_history$;`
      ]);
    }
    pressureStorageReady = true;
  } catch {
    console.error('Pressure storage initialization failed; see pressure-migration.sql');
  }
  return pressureStorageReady;
}
const validPressure = value => value === null || (Number.isFinite(value) && value >= 300 && value <= 1100);

export default {
  async fetch(request) {
    const method = request.method;
    if (method !== 'GET' && method !== 'POST') return reply({ error: 'Method' }, 405);
    const device = method === 'POST' && authorized(request, process.env.HEATER_DEVICE_TOKEN);
    let body;
    if (method === 'POST') {
      try {
        body = await request.json();
        if (!body || typeof body !== 'object') return reply({ error: 'Invalid data' }, 400);
      } catch {
        return reply({ error: 'Invalid JSON' }, 400);
      }
    }

    try {
      const sql = neon(process.env.DATABASE_URL, {
        fetchOptions: { signal: AbortSignal.timeout(4000) }
      });
      if (method === 'GET') {
        const params = new URL(request.url).searchParams;
        const history = params.get('history');
        if (history === 'days') {
          return reply(await sql`
            SELECT DISTINCT (recorded_at AT TIME ZONE 'Asia/Ulaanbaatar')::date::text AS day
            FROM public.heater_history AS h
            WHERE recorded_at >= now() - interval '90 days'
              AND (recorded_at AT TIME ZONE 'Asia/Ulaanbaatar')::time >= time '08:00'
              AND (recorded_at AT TIME ZONE 'Asia/Ulaanbaatar')::time < time '18:00'
              AND (input_temp IS NOT NULL OR output_temp IS NOT NULL OR (to_jsonb(h)->>'room_temp') IS NOT NULL)
            ORDER BY day DESC
          `);
        }
        if (history === '1' || history === '10min') {
          const day = params.get('date');
          if (day !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000') ||
              !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)) {
            return reply({ error: 'Invalid date' }, 400);
          }
          const step = history === '1' ? '1 minute' : '10 minutes';
          return reply(await sql`
            WITH bounds AS (
              SELECT (COALESCE(${day}::date, (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date) + time '08:00')
                       AT TIME ZONE 'Asia/Ulaanbaatar' AS start_at,
                     ${step}::interval AS step
            ), averages AS (
              SELECT date_bin(step, recorded_at, start_at) AS bucket,
                     avg(input_temp) AS input_temp, avg(output_temp) AS output_temp,
                     avg((to_jsonb(h)->>'room_temp')::double precision) AS room_temp,
                     avg((to_jsonb(h)->'pressure_hpa'->>'input')::double precision) AS input_pressure_hpa,
                     avg((to_jsonb(h)->'pressure_hpa'->>'output')::double precision) AS output_pressure_hpa,
                     avg((to_jsonb(h)->'pressure_hpa'->>'room')::double precision) AS room_pressure_hpa
              FROM public.heater_history AS h, bounds
              WHERE recorded_at >= start_at AND recorded_at < start_at + interval '10 hours'
                AND recorded_at <= now()
              GROUP BY 1
            )
            SELECT bucket AS recorded_at, input_temp, output_temp, room_temp,
                   input_pressure_hpa, output_pressure_hpa, room_pressure_hpa, weather.observed_at, weather.temperature AS outdoor_temp
            FROM bounds
            CROSS JOIN LATERAL generate_series(start_at, start_at + interval '10 hours' - step, step) AS slots(bucket)
            LEFT JOIN averages USING (bucket)
            LEFT JOIN LATERAL (
              SELECT observed_at, temperature FROM public.heater_weather
              WHERE step = interval '10 minutes' AND bucket <= now()
                AND observed_at <= bucket AND observed_at > bucket - interval '2 hours'
              ORDER BY observed_at DESC LIMIT 1
            ) weather ON true
            ORDER BY bucket ASC
          `);
        }
        return reply(requiredState(await sql`
          SELECT id, input_temp, output_temp, (to_jsonb(s)->>'room_temp')::double precision AS room_temp,
                 (to_jsonb(s)->'pressure_hpa'->>'input')::double precision AS input_pressure_hpa,
                 (to_jsonb(s)->'pressure_hpa'->>'output')::double precision AS output_pressure_hpa,
                 (to_jsonb(s)->'pressure_hpa'->>'room')::double precision AS room_pressure_hpa,
                 to_jsonb(s)->'pressure_hpa'->>'control_mode' AS control_mode,
                 to_jsonb(s)->'pressure_hpa'->>'control_reason' AS control_reason,
                 COALESCE((to_jsonb(s)->'pressure_hpa'->>'fallback_active')::boolean, false) AS fallback_active,
                 to_jsonb(s)->'pressure_hpa'->'i2c' AS i2c,
                 running, speed, updated_at, ack, command
          FROM public.heater_state AS s WHERE id = 1
        `));
      }
      if (device) {
        const { input_temp, output_temp, room_temp = null, running, speed, ack } = body;
        if (!validTemperature(input_temp) || !validTemperature(output_temp) || !validTemperature(room_temp) ||
            typeof running !== 'boolean' || !Number.isInteger(speed) || speed < 0 || speed > 255 ||
            !(ack === null || (typeof ack === 'string' &&
              /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(ack)))) {
          return reply({ error: 'Invalid telemetry' }, 400);
        }
        const pressures = { input: body.input_pressure_hpa ?? null, output: body.output_pressure_hpa ?? null, room: body.room_pressure_hpa ?? null };
        if (!Object.values(pressures).every(validPressure)) return reply({ error: 'Invalid pressure telemetry' }, 400);
        const mode = ['auto', 'manual'].includes(body.control_mode) ? body.control_mode : null;
        const reason = ['waiting_heat', 'low_heat', 'optimizing', 'heating', 'sensor_fault', 'manual', 'manual_sensor_fault', 'manual_cold'].includes(body.control_reason) ? body.control_reason : null;
        let i2c = null;
        if (body.i2c) {
          const {fw, in77, out76, room77, room76, roomAddr, pins} = body.i2c;
          if (Number.isSafeInteger(fw) && fw >= 3 && [0,118,119].includes(roomAddr) &&
              Number.isInteger(pins) && pins >= 0 && pins <= 15 &&
              [in77,out76,room77,room76].every(n => Number.isInteger(n) && n >= -4 && n <= 255)) {
            i2c = {fw,in77,out76,room77,room76,roomAddr,pins};
            if (fw >= 4) {
              const {uptime,reset,rssi,watchdog,netRestarts,airTries,roomTries,airClear,roomClear} = body.i2c;
              if ([uptime,reset,netRestarts,airTries,roomTries,airClear,roomClear].every(n =>
                  Number.isInteger(n) && n >= 0 && n <= 4294967295) &&
                  Number.isInteger(rssi) && rssi >= -128 && rssi <= 127 && typeof watchdog === 'boolean') {
                Object.assign(i2c,{uptime,reset,rssi,watchdog,netRestarts,airTries,roomTries,airClear,roomClear});
              }
            }
          }
        }
        const sensorMetadata = { ...pressures, i2c, control_mode: mode, control_reason: reason, fallback_active: mode === 'auto' && body.fallback_active === true };
        const hasSolar = ['solar_raw', 'solar_voltage_mv', 'solar_measurement_valid'].some(key => key in body);
        const { solar_raw: raw, solar_voltage_mv: mv, solar_measurement_valid: valid } = body;
        if (hasSolar && (!Number.isFinite(raw) || raw < 0 || raw > 4095 ||
            !Number.isFinite(mv) || mv < 0 || mv > 5000 || typeof valid !== 'boolean')) {
          return reply({ error: 'Invalid solar telemetry' }, 400);
        }
        const roomReady = await ensureRoomStorage();
        const pressureReady = roomReady && await ensurePressureStorage();
        const row = requiredState(pressureReady ? await sql`
          UPDATE public.heater_state
          SET input_temp = ${input_temp}, output_temp = ${output_temp}, room_temp = ${room_temp},
              pressure_hpa = ${JSON.stringify(sensorMetadata)}::jsonb,
              running = ${running}, speed = ${speed},
              ack = COALESCE(${ack}::uuid, ack), updated_at = now()
          WHERE id = 1
          RETURNING ack, command
        ` : roomReady ? await sql`
          UPDATE public.heater_state
          SET input_temp = ${input_temp}, output_temp = ${output_temp}, room_temp = ${room_temp},
              running = ${running}, speed = ${speed},
              ack = COALESCE(${ack}::uuid, ack), updated_at = now()
          WHERE id = 1
          RETURNING ack, command
        ` : await sql`
          UPDATE public.heater_state
          SET input_temp = ${input_temp}, output_temp = ${output_temp},
              running = ${running}, speed = ${speed},
              ack = COALESCE(${ack}::uuid, ack), updated_at = now()
          WHERE id = 1
          RETURNING ack, command
        `);
        const command = row.command;
        const pendingCommand = command && command.id !== row.ack && command.expires_at > Date.now();
        // Do not delay a pending motor command with schema initialization.
        if (!pendingCommand) await ensureSolarStorage();
        let solarSaved = null;
        if (hasSolar) {
          try {
            await sql`
              INSERT INTO public.heater_solar (recorded_at, raw, voltage_mv, measurement_valid)
              VALUES (date_bin(interval '10 seconds', now(), timestamptz '2000-01-01 00:00:00+00'),
                      ${raw}, ${mv}, ${valid && raw >= 1 && raw < 4090 && mv >= 150 && mv < 3100})
              ON CONFLICT (recorded_at) DO NOTHING
            `;
            solarSaved = true;
            solarStorageReady = true;
          } catch (error) {
            if (error?.code === '42P01') solarStorageReady = false;
            solarSaved = false;
            console.error('Solar sample storage failed');
          }
        }
        return reply(command && command.id !== row.ack && command.expires_at > Date.now()
          ? { id: command.id, action: command.action, speed: command.speed, solar_saved: solarSaved, room_saved: roomReady && room_temp !== null, pressure_saved: pressureReady && Object.values(pressures).some(v => v !== null) }
          : { solar_saved: solarSaved, room_saved: roomReady && room_temp !== null, pressure_saved: pressureReady && Object.values(pressures).some(v => v !== null) });
      }

      if (!('action' in body)) return reply({ error: 'Device authorization required' }, 401);
      const { action, speed } = body;
      if (!['start', 'stop', 'speed', 'auto', 'manual'].includes(action) || ![64, 85, 128, 170, 191, 255].includes(speed)) {
        return reply({ error: 'Invalid command' }, 400);
      }
      const command = { id: randomUUID(), action, speed, expires_at: Date.now() + 20000 };
      const rows = await sql`
        UPDATE public.heater_state
        SET command = ${JSON.stringify(command)}::jsonb
        WHERE id = 1 AND updated_at >= now() - interval '20 seconds'
        RETURNING id
      `;
      if (!rows.length) return reply({ error: 'Device offline' }, 409);
      return reply(command, 202);
    } catch {
      console.error('Heater database request failed');
      return reply({ error: 'Service unavailable' }, 503);
    }
  }
};
