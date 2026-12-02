import { neon } from '@neondatabase/serverless';

const observationsUrl = 'https://aviationweather.gov/api/data/metar?ids=ZMUB&format=json&hours=24';

export default {
  async fetch(request) {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    try {
      const response = await fetch(observationsUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'SolarHeaterDashboard/1.0' },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok || response.status === 204) throw new Error('Weather data unavailable');
      const reports = await response.json();
      const observations = reports
        .filter(row => row.icaoId === 'ZMUB' && Number.isFinite(row.temp) && Number.isFinite(row.obsTime))
        .map(row => ({ time: row.obsTime * 1000, temperature: row.temp }))
        .sort((a, b) => b.time - a.time);
      if (!observations.length) throw new Error('No observations');
      try {
        const sql = neon(process.env.DATABASE_URL, { fetchOptions: { signal: AbortSignal.timeout(3000) } });
        await sql`
          WITH expired AS (
            DELETE FROM public.heater_weather WHERE observed_at < now() - interval '90 days'
          )
          INSERT INTO public.heater_weather(observed_at, temperature)
          SELECT to_timestamp(time / 1000.0), temperature
          FROM jsonb_to_recordset(${JSON.stringify(observations)}::jsonb)
            AS reports(time bigint, temperature double precision)
          ON CONFLICT (observed_at) DO NOTHING
        `;
      } catch {
        console.error('Weather archive write failed');
      }
      return Response.json(observations, { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } });
    } catch {
      return Response.json({ error: 'Weather unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
  }
};
