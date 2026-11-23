import { randomUUID, timingSafeEqual } from 'node:crypto';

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

async function database(path, update) {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
  const response = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
    method: update ? 'PATCH' : 'GET',
    headers: {
      apikey: SUPABASE_SECRET_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: update ? JSON.stringify(update) : undefined,
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok) throw new Error('Database HTTP ' + response.status);
  return response.json();
}

async function state(update) {
  const [row] = await database("heater_state?id=eq.1", update);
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
      if (method === 'GET') {
        if (new URL(request.url).searchParams.get('history') === '1') {
          const since = encodeURIComponent(new Date(Date.now() - 3600000).toISOString());
          return reply(await database('heater_history?recorded_at=gte.' + since +
            '&order=recorded_at.asc&limit=121'));
        }
        return reply(await state());
      }
      if (device) {
        const { input_temp, output_temp, running, speed, ack } = body;
        if (!validTemperature(input_temp) || !validTemperature(output_temp) ||
            typeof running !== 'boolean' || !Number.isInteger(speed) || speed < 0 || speed > 255 ||
            !(ack === null || (typeof ack === 'string' &&
              /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(ack)))) {
          return reply({ error: 'Invalid telemetry' }, 400);
        }
        const row = await state({
          input_temp, output_temp, running, speed,
          ...(ack && { ack }),
          updated_at: new Date().toISOString()
        });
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
      const onlineSince = encodeURIComponent(new Date(Date.now() - 20000).toISOString());
      const rows = await database('heater_state?id=eq.1&updated_at=gte.' + onlineSince, { command });
      if (!rows.length) return reply({ error: 'Device offline' }, 409);
      return reply(command, 202);
    } catch (error) {
      console.error(error.message);
      return reply({ error: 'Service unavailable' }, 503);
    }
  }
};
