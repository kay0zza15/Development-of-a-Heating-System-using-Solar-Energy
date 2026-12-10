import { neon } from '@neondatabase/serverless';
const reply = (data, status=200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
export default {
  async fetch(request) {
    if (request.method !== 'GET') return reply({error:'Method'},405);
    const params = new URL(request.url).searchParams;
    const day = params.get('date');
    const heaterWindow = params.get('window') === 'heater';
    const start = heaterWindow ? '12:30' : '10:00';
    const duration = heaterWindow ? '4 hours 30 minutes' : '6 hours';
    if (day !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day || day.startsWith('0000'))) return reply({error:'Invalid date'},400);
    try {
      const sql = neon(process.env.DATABASE_URL, {fetchOptions:{signal:AbortSignal.timeout(4000)}});
      const [latest, history] = await sql.transaction([
        sql`SELECT recorded_at, raw, voltage_mv, measurement_valid FROM public.heater_solar ORDER BY recorded_at DESC LIMIT 1`,
        sql`
          WITH bounds AS (
            SELECT (COALESCE(${day}::date, (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date) + ${start}::time) AT TIME ZONE 'Asia/Ulaanbaatar' AS start_at
          ), averages AS (
            SELECT date_bin(interval '10 minutes', recorded_at, start_at) AS bucket,
                   avg(voltage_mv) FILTER (WHERE measurement_valid) AS voltage_mv,
                   count(*)::integer AS samples,
                   count(*) FILTER (WHERE measurement_valid)::integer AS valid_samples
            FROM public.heater_solar, bounds
            WHERE recorded_at >= start_at AND recorded_at < start_at + ${duration}::interval
            GROUP BY 1
          )
          SELECT bucket AS recorded_at, voltage_mv, voltage_mv / 4.7 AS current_ma,
                 COALESCE(samples,0) AS samples, COALESCE(valid_samples,0) AS valid_samples
          FROM bounds
          CROSS JOIN LATERAL generate_series(start_at, start_at + ${duration}::interval - interval '10 minutes', interval '10 minutes') AS slots(bucket)
          LEFT JOIN averages USING(bucket)
          ORDER BY bucket
        `
      ]);
      return reply({latest: latest[0] || null, history});
    } catch {
      console.error('Solar history database request failed');
      return reply({error:'Solar storage unavailable'},503);
    }
  }
};
