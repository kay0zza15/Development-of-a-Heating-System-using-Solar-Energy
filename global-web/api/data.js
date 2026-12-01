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

export default {
  async fetch(request) {
    const method = request.method;
    if (method !== 'GET' && method !== 'POST') return reply({ error: 'Method' }, 405);
    const device = method === 'POST' && authorized(request, process.env.HEATER_DEVICE_TOKEN);
    if (!device && !authorized(request, process.env.HEATER_OPERATOR_TOKEN)) {
      return reply({ error: 'Unauthorized' }, 401);
    }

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
        const history = new URL(request.url).searchParams.get('history');
        if (history === '10min') {
          return reply(await sql`
            WITH bounds AS (
              SELECT date_bin(interval '10 minutes', now(), timestamptz '2000-01-01 UTC') AS latest
            ), averages AS (
              SELECT date_bin(interval '10 minutes', recorded_at, timestamptz '2000-01-01 UTC') AS bucket,
                     avg(input_temp) AS input_temp, avg(output_temp) AS output_temp
              FROM public.heater_history, bounds
              WHERE recorded_at >= latest - interval '710 minutes' AND recorded_at <= now()
              GROUP BY 1
            )
            SELECT bucket AS recorded_at, input_temp, output_temp
            FROM bounds
            CROSS JOIN LATERAL generate_series(latest - interval '710 minutes', latest, interval '10 minutes') AS slots(bucket)
            LEFT JOIN averages USING (bucket)
            ORDER BY bucket DESC
          `);
        }
        if (history === '1') {
          return reply(await sql`
            SELECT date_trunc('minute', recorded_at) AS recorded_at,
                   avg(input_temp) AS input_temp, avg(output_temp) AS output_temp
            FROM public.heater_history
            WHERE recorded_at >= date_trunc('minute', now()) - interval '719 minutes'
            GROUP BY 1
            ORDER BY recorded_at ASC
          `);
        }
        return reply(requiredState(await sql`
          SELECT id, input_temp, output_temp, running, speed, updated_at, ack, command
          FROM public.heater_state WHERE id = 1
        `));
      }
      if (device) {
        const { input_temp, output_temp, running, speed, ack } = body;
        if (!validTemperature(input_temp) || !validTemperature(output_temp) ||
            typeof running !== 'boolean' || !Number.isInteger(speed) || speed < 0 || speed > 255 ||
            !(ack === null || (typeof ack === 'string' &&
              /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(ack)))) {
          return reply({ error: 'Invalid telemetry' }, 400);
        }
        const row = requiredState(await sql`
          UPDATE public.heater_state
          SET input_temp = ${input_temp}, output_temp = ${output_temp},
              running = ${running}, speed = ${speed},
              ack = COALESCE(${ack}::uuid, ack), updated_at = now()
          WHERE id = 1
          RETURNING ack, command
        `);
        const command = row.command;
        return reply(command && command.id !== row.ack && command.expires_at > Date.now()
          ? { id: command.id, action: command.action, speed: command.speed }
          : {});
      }

      const { action, speed } = body;
      if (!['start', 'stop', 'speed'].includes(action) || ![85, 170, 255].includes(speed)) {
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
