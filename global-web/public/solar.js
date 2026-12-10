(() => {
  const $ = id => document.getElementById(id);
  const day = $('solar-day');
  const canvas = $('solar-chart');
  const fmt = new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Ulaanbaatar', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  const dateFmt = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Ulaanbaatar',year:'numeric',month:'2-digit',day:'2-digit'});
  const parts = Object.fromEntries(dateFmt.formatToParts(new Date()).map(p=>[p.type,p.value]));
  day.value = parts.year+'-'+parts.month+'-'+parts.day;
  let rows = [], generation = 0;
  const show = n => Number.isFinite(n) ? n.toFixed(2) : '—';
  const label = t => fmt.format(new Date(t));
  function chart() {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if (!w || !h) return;
    const d=window.devicePixelRatio || 1;
    canvas.width=w*d;canvas.height=h*d;
    const c=canvas.getContext('2d');c.scale(d,d);
    const vals=rows.map(r=>r.voltage_mv).filter(Number.isFinite);
    const high=Math.max(100,Math.ceil(Math.max(0,...vals)/100)*100);
    const l=48,r=w-12,t=15,b=h-30;
    const x=i=>l+i*(r-l)/Math.max(1,rows.length);
    const y=v=>b-v/high*(b-t);
    c.font='11px system-ui';c.fillStyle='#9bb0c7';c.strokeStyle='#25425f';
    for(let j=0;j<=4;j++){const v=high*j/4;c.fillText(v.toFixed(0),2,y(v)+4);c.beginPath();c.moveTo(l,y(v));c.lineTo(r,y(v));c.stroke();}
    c.fillText('мВ',2,10);
    c.textAlign='center';
    for(let i=0;i<=36;i+=w<450?12:6)c.fillText(i===36?'16:00':rows[i]?label(rows[i].recorded_at):'',x(i),h-8);
    c.strokeStyle='#ffb547';c.fillStyle='#ffb547';c.lineWidth=2;
    let prev=null;
    rows.forEach((row,i)=>{
      const v=row.voltage_mv;
      if(!Number.isFinite(v)){prev=null;return;}
      if(prev!==null){c.beginPath();c.moveTo(x(prev),y(rows[prev].voltage_mv));c.lineTo(x(i),y(v));c.stroke();}
      c.beginPath();c.arc(x(i),y(v),2.5,0,Math.PI*2);c.fill();prev=i;
    });
  }
  function render(data){
    const latest=data.latest;
    const fresh=latest && Date.now()-Date.parse(latest.recorded_at)<30000;
    $('solar-voltage').textContent=latest?.measurement_valid && fresh?show(latest.voltage_mv):'—';
    $('solar-current').textContent=latest?.measurement_valid && fresh?show(latest.voltage_mv/4.7):'—';
    $('solar-raw').textContent=fresh?show(latest.raw):'—';
    $('solar-status').textContent=!latest?'Хэмжилт хүлээж байна':!fresh?'Шинэ хэмжилт ирээгүй · '+label(latest.recorded_at):(!latest.measurement_valid?'ADC-ийн найдвартай мужаас гадуур · ':'Сүүлийн хэмжилт · ')+label(latest.recorded_at);
    rows=data.history;
    const frag=document.createDocumentFragment();
    for(const row of rows){
      const tr=document.createElement('tr');
      for(const value of [label(row.recorded_at),show(row.voltage_mv),show(row.current_ma),row.samples,row.valid_samples])tr.insertCell().textContent=value;
      frag.append(tr);
    }
    $('solar-rows').replaceChildren(frag);
    $('solar-export').disabled=!rows.some(r=>r.samples>0);
    $('solar-history-status').textContent='Нийт: '+rows.reduce((s,r)=>s+r.samples,0)+' · Хүчинтэй: '+rows.reduce((s,r)=>s+r.valid_samples,0);
    chart();
  }
  async function refresh(){
    const g=++generation;
    try{
      const response=await fetch('/api/solar?date='+encodeURIComponent(day.value),{signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error('Solar API');
      const data=await response.json();
      if(g===generation)render(data);
    }catch{
      if(g!==generation)return;
      $('solar-history-status').textContent='Нарны хэмжилтийн өгөгдөл уншиж чадсангүй.';
      $('solar-status').textContent='Серверийн холболт алдагдсан';
      for(const id of ['solar-voltage','solar-current','solar-raw'])$(id).textContent='—';
    }
  }
  day.addEventListener('change',()=>{rows=[];$('solar-rows').replaceChildren();$('solar-export').disabled=true;chart();refresh();});
  $('solar-export').addEventListener('click',()=>{
    const csv=['start_utc,start_local,voltage_mv,current_ma,samples,valid_samples',...rows.filter(r=>r.samples>0).map(r=>[r.recorded_at,day.value+' '+label(r.recorded_at),r.voltage_mv??'',r.current_ma??'',r.samples,r.valid_samples].join(','))].join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='solar-'+day.value+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  new ResizeObserver(chart).observe(canvas);
  refresh();setInterval(refresh,10000);
})();
