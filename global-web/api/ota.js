import {createHash,verify,timingSafeEqual} from 'node:crypto';
import {neon} from '@neondatabase/serverless';

const pub={key:Buffer.from('MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEF32ful3Zh1NXfXvV2X9UVeS0+T2YF1xR3pi1teT9MbsigmWU6Vq3izD/vZsuoUtCsijYxUyRouJszhD/vAkf4Q==','base64'),type:'spki',format:'der'};
const headers={'Cache-Control':'private, no-store, no-transform'};
const json=(obj,status=200)=>Response.json(obj,{status,headers});
const number=n=>Number.isInteger(n)&&n>0&&n<=2147483647;
function device(req){
  const token=process.env.HEATER_DEVICE_TOKEN;
  if(!token || token.length<32)return false;
  const a=Buffer.from('Bearer '+token), b=Buffer.from(req.headers.get('authorization')||'');
  return a.length===b.length&&timingSafeEqual(a,b);
}
function check(body){
  const {version,size,iv,sha,enc,signature,image}=body;
  if(!number(version)||!number(size)||size<1024||size>0x140000||
    ![iv,sha,enc,signature,image].every(v=>typeof v==='string')||
    !/^[a-f0-9]{32}$/.test(iv)||![sha,enc].every(v=>/^[a-f0-9]{64}$/.test(v))||
    signature.length>108||image.length!==4*Math.ceil(size/3))return null;
  const msg=['SolarHeater-v1',version,size,iv,sha,enc].join(':');
  if(!verify('sha256',Buffer.from(msg),pub,Buffer.from(signature,'base64')))return null;
  const bytes=Buffer.from(image,'base64');
  if(bytes.length!==size||createHash('sha256').update(bytes).digest('hex')!==enc)return null;
  return {version,size,iv,sha,enc,signature};
}
export default {
  async fetch(req){
    const url=new URL(req.url),auth=device(req),download=url.searchParams.get('image');
    if(!['GET','POST'].includes(req.method))return json({error:'method'},405);
    if(download&&!auth)return json({error:'device only'},401);
    let body,meta;
    if(req.method==='POST'){
      if(!req.headers.get('content-type')?.startsWith('application/json')||
        Number(req.headers.get('content-length'))>1800000)return json({error:'format'},400);
      try{
        body=await req.json();
        if(auth){
          if(!number(body.version)||!(body.seen===0||number(body.seen))||
            !['ready','failed','invalid','rollback'].includes(body.state))throw Error();
        }else{
          meta=check(body);
          if(!meta)throw Error();
        }
      }catch{return json({error:'invalid package'},400)}
    }
    try{
      const sql=neon(process.env.DATABASE_URL,{fetchOptions:{signal:AbortSignal.timeout(5500)}});
      if(req.method==='POST'){
        const [exists]=await sql`SELECT to_regclass('public.heater_ota') IS NOT NULL AS ok`;
        if(!exists.ok)await sql.transaction([
          sql`CREATE TABLE IF NOT EXISTS public.heater_ota (
            id integer primary key check(id=1), current_version integer default 0,
            seen integer default 0, state text, checked timestamptz,
            target integer default 0, meta jsonb, image text)`,
          sql`REVOKE ALL ON public.heater_ota FROM PUBLIC`,
          sql`ALTER TABLE public.heater_ota ENABLE ROW LEVEL SECURITY`,
          sql`INSERT INTO public.heater_ota(id) VALUES(1) ON CONFLICT DO NOTHING`
        ]);
        if(auth){
          const [row]=await sql`UPDATE public.heater_ota SET current_version=${body.version},
            seen=${body.seen}, state=${body.state}, checked=now() WHERE id=1 RETURNING meta`;
          return json(row.meta||{});
        }
        const rows=await sql`UPDATE public.heater_ota SET target=${meta.version},
          meta=${JSON.stringify(meta)}::jsonb,image=${body.image}
          WHERE id=1 AND greatest(current_version,seen,target)<${meta.version} RETURNING target`;
        return rows.length?json({version:meta.version},201):json({error:'old version'},409);
      }
      if(download){
        if(!number(Number(download)))return json({},400);
        const [row]=await sql`SELECT image FROM public.heater_ota WHERE id=1 AND target=${Number(download)}`;
        if(!row?.image)return json({},404);
        const bytes=Buffer.from(row.image,'base64');
        return new Response(bytes,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Length':String(bytes.length)}});
      }
      const [status]=await sql`SELECT current_version, target, checked, state FROM public.heater_ota WHERE id=1`;
      return json(status||{});
    }catch(e){
      if(e.code==='42P01'&&req.method==='GET'&&!download)return json({});
      return json({error:'service unavailable'},503);
    }
  }
};
