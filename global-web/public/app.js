const byId = id => document.getElementById(id);
const speedButtons = [...document.querySelectorAll('[data-speed]')];
const buttons = [...speedButtons, byId('start'), byId('stop'), byId('mode-auto'), byId('mode-manual')];
const canvas = byId('chart');
let latest;
let serverReachable = false;
const MINUTE_MS = 60_000;
const HISTORY_WINDOW_MS = 1440 * MINUTE_MS;
let history = [];
let sending = false;
let pending;

async function api(query = '', body) {
  const response = await fetch('/api/data' + query, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

const temperature = value => Number.isFinite(value) ? value.toFixed(1) : '—';

function renderHealth(d, online, updated) {
  const box = byId('health-values');
  if (!box) return;
  box.replaceChildren();
  byId('health-age').textContent = online ? 'Онлайн' : updated ?
    'Сүүлд · ' + new Date(updated).toLocaleString('mn-MN',{timeZone:'Asia/Ulaanbaatar'}) : 'Офлайн';
  if (!Number.isInteger(d?.uptime)) {
    box.textContent = 'v4 хувилбарын эхний тайланг хүлээж байна.';
    return;
  }
  const reasons = ['Тодорхойгүй','Тэжээл залгасан','Гаднын дохио','Программаар дахин асаасан','Программын алдаа',
    'Тасалдлын watchdog','Даалгаврын watchdog','Watchdog','Унтлагын горимоос гарсан','Хүчдэл буурсан',
    'SDIO','USB','JTAG','eFuse','Тэжээлийн доголдол','CPU гацсан'];
  const t = d.uptime;
  const uptime = Math.floor(t/86400)+' өдөр '+Math.floor(t%86400/3600)+' цаг '+Math.floor(t%3600/60)+' мин '+t%60+' с';
  const rows = [
    ['Ажилласан хугацаа', uptime],
    ['Асаж эхэлсэн шалтгаан', reasons[d.reset] || 'Код '+d.reset],
    ['Wi-Fi дохио', d.rssi < 0 ? d.rssi+' dBm' : '—'],
    ['Гацалтын хамгаалалт',d.watchdog ? 'Идэвхтэй · 45 с' : 'Идэвхгүй'],
    ['Сүлжээг дахин эхлүүлсэн',d.netRestarts+' удаа'],
    ['I²C шугам сэргэв / оролдлого', 'Оролт, гаралт '+d.airClear+'/'+d.airTries+' · Өрөө '+d.roomClear+'/'+d.roomTries]
  ];
  for (const [label,value] of rows) {
    const panel=document.createElement('div'),title=document.createElement('div'),v=document.createElement('strong');
    title.className='card-note';
    title.textContent=label;
    v.textContent=value;
    v.style.fontSize='.9rem';
    panel.append(title,v);
    box.append(panel);
  }
}

function renderI2C(d, online, readings) {
  const box = byId('i2c-rows');
  if (!box) return;
  const summary = byId('i2c-summary');
  byId('i2c-fw').textContent = d ? 'ESP32 · v' + d.fw : '';
  box.replaceChildren();
  if (!online || !d) {
    summary.textContent = online ? 'Оношилгоонд v3 буюу түүнээс шинэ код хэрэгтэй.' : 'Шинэ хэмжилт хүлээж байна.';
    return;
  }
  const hex = n => '0x' + n.toString(16).padStart(2,'0').toUpperCase();
  const errors = {'-1':'Хариу алга', '-2':'Хугацаа хэтэрсэн', '-3':'Шугамын алдаа', '-4':'Чипийн ID уншигдсангүй'};
  const line = (pin, bit) => pin + ' ' + (d.pins & (1 << bit) ? 'HIGH' : 'LOW');
  const roomAddr = d.roomAddr || (d.room77 >= 0 ? 119 : d.room76 >= 0 ? 118 : 0);
  const roomId = roomAddr === 119 ? d.room77 : d.room76;
  const list = [
    ['Оролт','BMP180',119,d.in77,85,'input'],
    ['Гаралт','BMP280',118,d.out76,88,'output'],
    ['Өрөө','BMP280',roomAddr,roomId,88,'room']
  ];
  let good = 0;
  for (const [name,model,address,id,expected,key] of list) {
    const temp = Number.isFinite(readings[key + '_temp']);
    const pressure = Number.isFinite(readings[key + '_pressure_hpa']);
    const ok = id === expected && temp && pressure;
    if (ok) good++;
    const panel = document.createElement('div');
    panel.style.cssText = 'background:var(--panel2);padding:12px;border-radius:10px;font-size:.84rem';
    const title = document.createElement('b'), status = document.createElement('p'), pins = document.createElement('small');
    title.textContent = name+' · '+model+' · '+(address ? hex(address) : '0x77 / 0x76');
    status.style.cssText = 'margin:6px 0;color:var('+(ok?'--green':'--orange')+')';
    status.textContent = !address ? '0x77 '+errors[d.room77]+' · 0x76 '+errors[d.room76] :
      id === -2 && d.fw >= 4 ? 'Шугам завгүй эсвэл хугацаа хэтэрсэн' : id < 0 ? errors[id] : id !== expected ? 'ID '+hex(id)+' · '+hex(expected)+' байх ёстой' :
      'ID '+hex(id)+' · '+(!temp ? 'Хэм ирээгүй' : !pressure ? 'Даралт ирээгүй' : 'Хэвийн');
    pins.style.color = 'var(--muted)';
    pins.textContent = key === 'room' ? 'SDA '+line(32,2)+' · SCL '+line(27,3) : 'SDA '+line(21,0)+' · SCL '+line(22,1);
    panel.append(title,status,pins);
    box.append(panel);
  }
  summary.textContent = good + '/3 хэвийн' + (d.in77 < 0 && d.out76 < 0 ?
    ' · Оролт, гаралт хоёулаа уншигдсангүй. Нийтлэг тэжээл, GND болон GPIO 21/22-ыг шалгана уу.' : '');
}

function render() {
  const age = latest?.updated_at ? Date.now() - Date.parse(latest.updated_at) : Infinity;
  const online = serverReachable && age < 20000;
  const disconnected = serverReachable && latest?.updated_at && !online;
  renderHealth(latest?.i2c, online, latest?.updated_at);
  renderI2C(latest?.i2c, online, latest);
  const connection = byId('device-connection');
  connection.dataset.state = online ? 'online' : (!serverReachable || disconnected) ? 'offline' : 'waiting';
  byId('device-connection-label').textContent = online ? 'ESP32 онлайн' : !serverReachable ? 'Сервер офлайн' : disconnected ? 'ESP32 офлайн' : 'Хэмжилт хүлээж байна';
  const wifi = byId('wifi-status');
  wifi.hidden = !disconnected;
  wifi.textContent = disconnected ? 'Wi-Fi салсан байж болзошгүй · ESP32-оос 20 секунд хэмжилт ирээгүй.' : '';
  const running = latest?.running;
  const selectedSpeed = running === false ? 0 : latest?.speed;
  const percent = online && Number.isFinite(selectedSpeed) ? Math.round(selectedSpeed / 255 * 100) : null;
  byId('motor-speed-display').textContent = percent === null ? '—' : String(percent);
  byId('motor-speed-fill').style.width = (percent ?? 0) + '%';
  byId('input-temp').textContent = temperature(latest?.input_temp);
  byId('output-temp').textContent = temperature(latest?.output_temp);
  byId('room-temp').textContent = temperature(latest?.room_temp);
  for (const key of ['input', 'output', 'room']) byId(key + '-pressure').textContent = online ? temperature(latest?.[key + '_pressure_hpa']) : '—';
  byId('difference').textContent = temperature(
    Number.isFinite(latest?.input_temp) && Number.isFinite(latest?.output_temp)
      ? latest.output_temp - latest.input_temp : NaN
  );
  byId('updated').textContent = latest?.updated_at
    ? 'Сүүлд ирсэн хэмжилт · ' + new Date(latest.updated_at).toLocaleString('mn-MN', {timeZone:'Asia/Ulaanbaatar'})
    : 'Хэмжилт хүлээж байна';
  byId('status').textContent = online ? (running ? 'Ажиллаж байна' : 'Зогссон') : (disconnected ? 'ESP32 офлайн' : 'Төлөв хүлээж байна');
  byId('dot').classList.toggle('running', online && running);
  for (const button of buttons) {
    button.disabled = !online || sending || (Boolean(pending) && button.id !== 'stop');
  }
  const mode = latest?.control_mode;
  const automatic = mode === 'auto';
  const supportsAuto = mode === 'auto' || mode === 'manual';
  const reasons = { waiting_heat: 'Дулаан хангалттай болохыг хүлээж байна', low_heat: 'Ашигтай дулаан багассан — сэнс зогссон', optimizing: 'Хурд бүрийн дулаан дамжуулалтыг харьцуулж байна', heating: 'Гаралт–өрөөний температурын зөрүүгээр хурд тохируулсан', sensor_fault: 'Мэдрэгч эсвэл PWM-ийн алдаа — AUTO зогссон', manual: 'Гар удирдлага', manual_sensor_fault: 'Мэдрэгч эсвэл PWM-ийн алдаа — сэнс зогссон', manual_cold: 'Гаралтын агаар өрөөнөөс дулаан биш — сэнс зогссон' };
  byId('auto-reason').textContent = !online ? 'ESP32-ийн шинэ хэмжилт хүлээж байна' : !supportsAuto ? 'AUTO firmware суулгах шаардлагатай' : (reasons[latest.control_reason] || 'Горимын мэдээлэл хүлээж байна');
  const fallback = byId('fallback-status');
  fallback.hidden = !(latest?.fallback_active === true && latest?.control_mode === 'auto');
  fallback.textContent = online ? 'Холболт 60 секунд тасарсан тул AUTO горимд шилжсэн.' : 'Сүүлд мэдээлсэн төлөв: холболт тасарч AUTO горимд шилжсэн.';
  byId('auto-delta').textContent = 'Гаралт − Өрөө: ' + temperature(Number.isFinite(latest?.output_temp) && Number.isFinite(latest?.room_temp) ? latest.output_temp - latest.room_temp : NaN) + ' °C';
  for (const key of ['auto', 'manual']) {
    const button = byId('mode-' + key);
    button.disabled = button.disabled || !supportsAuto || mode === key;
    button.classList.toggle('selected', mode === key);
    button.setAttribute('aria-pressed', String(mode === key));
  }
  if (automatic) {
    for (const button of [...speedButtons, byId('start')]) button.disabled = true;
  }
  for (const button of speedButtons) {
    const selected = Number(button.dataset.speed) === selectedSpeed;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
}

function drawChart() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const values = history.flatMap(row => [row.input_temp, row.output_temp, row.room_temp, row.outdoor_temp]).filter(Number.isFinite);
  if (!history.length) return;

  const low = values.length ? Math.floor(Math.min(...values) - 1) : 0;
  const high = values.length ? Math.ceil(Math.max(...values) + 1) : 40;
  const right = width - 14;
  const left = 58;
  const top = 12;
  const bottom = height - 28;
  const start = graphStart || Date.parse(history[0].recorded_at);
  const end = graphEnd || start + HISTORY_WINDOW_MS;
  const span = end - start;
  const x = time => left + Math.max(0, Math.min(1, (time - start) / span)) * (right - left);
  const y = value => bottom - (value - low) * (bottom - top) / (high - low);
  ctx.font = '12px system-ui';
  ctx.strokeStyle = '#2b3b50';
  ctx.fillStyle = '#9bb0c7';
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4;
    const lineY = y(value);
    ctx.fillText(value.toFixed(1) + '°C', 0, lineY + 4);
    ctx.beginPath();
    ctx.moveTo(left, lineY);
    ctx.lineTo(right, lineY);
    ctx.stroke();
  }
  const timeLabel = time => span > 86400000 ? new Date(time).toLocaleDateString('mn-MN', {timeZone:'Asia/Ulaanbaatar',month:'2-digit',day:'2-digit'}) : new Date(time).toLocaleTimeString('mn-MN', {
    timeZone: 'Asia/Ulaanbaatar', hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
  });
  ctx.fillText(timeLabel(start), left, height - 6);
  ctx.textAlign = 'center';
  const divisions = width < 600 ? 5 : 10;
  for (let i = 1; i < divisions; i++) {
    const time = start + span * i / divisions;
    ctx.beginPath();
    ctx.moveTo(x(time), top);
    ctx.lineTo(x(time), bottom);
    ctx.stroke();
    ctx.fillText(timeLabel(time), x(time), height - 6);
  }
  ctx.textAlign = 'right';
  ctx.fillText(timeLabel(end), right, height - 6);
  ctx.lineWidth = 2;
  for (const [key, color] of [['input_temp', '#43d9e8'], ['output_temp', '#ffb547'], ['room_temp', '#e88cc8'], ['outdoor_temp', '#87df91']]) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    let lastTime = 0;
    let lastValue;
    for (const row of history) {
      const value = row[key];
      const time = Date.parse(row.recorded_at);
      if (!Number.isFinite(value) || time < start) {
        lastTime = 0;
        continue;
      }
      ctx.beginPath();
      if (lastTime && time - lastTime <= (span > 86400000 ? 20 * MINUTE_MS : MINUTE_MS)) {
        ctx.moveTo(x(lastTime), y(lastValue));
        ctx.lineTo(x(time), y(value));
        ctx.stroke();
      } else {
        ctx.arc(x(time), y(value), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      lastTime = time;
      lastValue = value;
    }
  }
}

const historyDialog = byId('history-dialog');
let tableRequest = 0;
let graphRequest = 0;
let graphEnd = 0;
let graphStart = 0;
const chartDays = byId('chart-days');
chartDays.addEventListener('change', () => { history = []; drawChart(); refreshHistory(); });
const dayPicker = byId('history-day');
const dayQuery = () => dayPicker.value ? '&date=' + encodeURIComponent(dayPicker.value) : '';

async function loadDays() {
  try {
    const days = await api('?history=days');
    const selected = dayPicker.value;
    dayPicker.replaceChildren(new Option('Өнөөдөр', ''));
    for (const {day} of days) dayPicker.add(new Option(day, day));
    if (days.some(row => row.day === selected)) dayPicker.value = selected;
  } catch {
    // Keep the current selection if the date list is temporarily unavailable.
  }
}

dayPicker.addEventListener('change', () => {
  history = [];
  drawChart();
  refreshHistory();
});
const intervalLabel = new Intl.DateTimeFormat('mn-MN', {
  timeZone: 'Asia/Ulaanbaatar', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

let outdoorReports = [];
const MAX_WEATHER_AGE = 2 * 60 * MINUTE_MS;

function observationAt(time, now) {
  if (time > now) return undefined;
  return outdoorReports.find(report => report.time <= time && time - report.time < MAX_WEATHER_AGE);
}

function paintOutdoorCells() {
  const now = Date.now();
  for (const cell of byId('history-rows').querySelectorAll('[data-weather-time]')) {
    const report = observationAt(Number(cell.dataset.weatherTime), now);
    cell.textContent = report ? temperature(report.temperature) + ' (' + intervalLabel.format(report.time) + ')' : (cell.dataset.archived || '—');
  }
}

async function refreshOutdoor() {
  let failed = false;
  try {
    const response = await fetch('/api/weather', { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Weather unavailable');
    outdoorReports = await response.json();
  } catch {
    failed = true;
  }
  const now = Date.now();
  const report = observationAt(now, now);
  byId('outdoor-temp').textContent = temperature(report?.temperature);
  byId('outdoor-time').textContent = report
    ? (failed ? 'Хадгалсан ажиглалт · ' : 'Ажигласан цаг · ') + intervalLabel.format(report.time)
    : 'Шинэ ажиглалт алга';
  paintOutdoorCells();
}

async function refreshTable() {
  const request = ++tableRequest;
  try {
    const [rows, solar] = await Promise.all([
      api('?history=10min' + dayQuery()),
      fetch('/api/solar?window=heater' + dayQuery(), {signal:AbortSignal.timeout(5000)})
        .then(r=>r.ok?r.json():null).catch(()=>null)
    ]);
    const solarByTime = new Map((solar?.history || []).map(r=>[Date.parse(r.recorded_at),r]));
    if (request !== tableRequest || !historyDialog.open) return;
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.insertCell().textContent = intervalLabel.format(new Date(row.recorded_at));
      tr.insertCell().textContent = temperature(row.input_temp);
      tr.insertCell().textContent = temperature(row.output_temp);
      tr.insertCell().textContent = temperature(
        Number.isFinite(row.input_temp) && Number.isFinite(row.output_temp)
          ? row.output_temp - row.input_temp : NaN
      );
      tr.insertCell().textContent = temperature(row.room_temp);
      const outdoor = tr.insertCell();
      outdoor.dataset.weatherTime = Date.parse(row.recorded_at);
      if (Number.isFinite(row.outdoor_temp)) {
        outdoor.dataset.archived = temperature(row.outdoor_temp) + ' (' + intervalLabel.format(Date.parse(row.observed_at)) + ')';
      }
      const sun = solarByTime.get(Date.parse(row.recorded_at));
      tr.insertCell().textContent = Number.isFinite(sun?.voltage_mv) ? sun.voltage_mv.toFixed(2) : '—';
      tr.insertCell().textContent = Number.isFinite(sun?.current_ma) ? sun.current_ma.toFixed(2) : '—';
      tr.insertCell().textContent = sun?.samples ? sun.valid_samples + '/' + sun.samples : '—';
      for (const key of ['input', 'output', 'room']) tr.insertCell().textContent = temperature(row[key + '_pressure_hpa']);
      fragment.append(tr);
    }
    byId('history-rows').replaceChildren(fragment);
    paintOutdoorCells();
    byId('history-message').textContent = '';
  } catch {
    if (request === tableRequest && historyDialog.open) {
      byId('history-message').textContent = 'Хүснэгтийг шинэчилж чадсангүй.';
    }
  }
}

byId('open-history').addEventListener('click', () => {
  byId('history-rows').replaceChildren();
  byId('history-message').textContent = 'Хэмжилтүүдийг уншиж байна…';
  byId('table-day').textContent = dayPicker.value || 'Өнөөдөр';
  historyDialog.showModal();
  refreshTable();
});

async function refreshHistory() {
  const request = ++graphRequest;
  try {
    const count = Number(chartDays.value) || 1;
    const today = new Date(Date.now() + 8*3600000).toISOString().slice(0,10);
    const end = dayPicker.value && dayPicker.value !== today
      ? Date.parse(dayPicker.value+'T00:00:00+08:00') + 86400000
      : Math.floor(Date.now()/60000)*60000;
    const start = end - count*86400000;
    const localDay = t => new Date(t+8*3600000).toISOString().slice(0,10);
    const dates = [];
    for (let t=start; t<end; t+=86400000) dates.push(localDay(t));
    if (!dates.includes(localDay(end-1))) dates.push(localDay(end-1));
    const batches = [];
    for (let i=0; i<dates.length; i+=4) {
      batches.push(...await Promise.all(dates.slice(i,i+4).map(date =>
        api('?history='+(count===1?'1':'10min')+'&date='+date))));
    }
    if (request !== graphRequest) return;
    graphStart = start;
    graphEnd = end;
    history = batches.flat().filter(row => {
      const t=Date.parse(row.recorded_at);
      return t>=start && t<=end;
    });
    drawChart();
    byId('chart-status').textContent = history.some(row =>
      [row.input_temp,row.output_temp,row.room_temp,row.outdoor_temp].some(Number.isFinite))
      ? '' : 'Графикт харуулах хэмжилт хүлээж байна.';
  } catch {
    if (request === graphRequest) byId('chart-status').textContent = 'Графикийг шинэчилж чадсангүй.';
  }
}

async function poll() {
  const previousPending = pending;
  try {
    latest = await api();
    serverReachable = true;
    byId('session').textContent = '';
    const command = latest.command;
    if (!sending && pending && pending === previousPending && pending.id === latest.ack) {
      pending = null;
      byId('notice').textContent = 'ESP32 командыг хэрэгжүүллээ.';
    } else if (!sending && pending && pending === previousPending && pending.id !== command?.id) {
      pending = null;
      byId('notice').textContent = 'Өөр команд илгээгдсэн байна.';
    } else if (!sending && pending && pending === previousPending && Date.now() >= pending.expires_at) {
      pending = null;
      byId('notice').textContent = 'ESP32-оос баталгаажуулалт ирсэнгүй.';
    }
    if (!sending && !pending && command && command.id !== latest.ack &&
        command.expires_at > Date.now()) {
      pending = command;
      byId('notice').textContent = 'ESP32-ийн баталгаажуулалт хүлээж байна…';
    }
  } catch {
    serverReachable = false;
    byId('session').textContent = 'Сервертэй холбогдож чадсангүй. Дахин оролдож байна…';
  }
  render();
  setTimeout(poll, 5000);
}

async function sendCommand(action, speed) {
  sending = true;
  render();
  try {
    pending = await api('', { action, speed });
    byId('notice').textContent = 'ESP32-ийн баталгаажуулалт хүлээж байна…';
  } catch {
    byId('notice').textContent = 'Командын хариу ирсэнгүй. Төлөвийг шинэчилж байна…';
  } finally {
    sending = false;
    render();
  }
}

for (const button of speedButtons) {
  button.addEventListener('click', () => {
    const speed = Number(button.dataset.speed);
    if (speed === 0) sendCommand('stop', 255);
    else sendCommand('start', speed);
  });
}
byId('mode-auto').addEventListener('click', () => sendCommand('auto', 128));
byId('mode-manual').addEventListener('click', () => sendCommand('manual', 128));
byId('start').addEventListener('click', () => sendCommand('start', latest.speed || 128));
byId('stop').addEventListener('click', () => sendCommand('stop', 255));
new ResizeObserver(drawChart).observe(canvas);
refreshOutdoor();
setInterval(refreshOutdoor, 5 * MINUTE_MS);
loadDays();
setInterval(loadDays, 10 * MINUTE_MS);
poll();
refreshHistory();
setInterval(() => {
  refreshHistory();
  if (historyDialog.open) refreshTable();
}, MINUTE_MS);
