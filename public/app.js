const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

let meta = { destinations: [], vehicles: [] };
let trips = [];
let destFilter = '';

// ---------- уведомления ----------
function warn(message) {
  const box = $('#alert');
  box.textContent = message;
  box.classList.remove('hidden');
  clearTimeout(warn.timer);
  warn.timer = setTimeout(() => box.classList.add('hidden'), 4500);
}

// ---------- запросы к API ----------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    warn(data.error || 'Не удалось выполнить операцию');
    throw new Error(data.error);
  }
  return data;
}

// ---------- разметка ----------
const destOptions = selected => meta.destinations
  .map(d => `<option ${d === selected ? 'selected' : ''}>${esc(d)}</option>`).join('');

const vehicleOptions = selected => meta.vehicles
  .map(v => `<option value="${v.id}" ${v.id === selected ? 'selected' : ''}>${esc(v.name)} (${v.type}, ${v.capacity} яч.)</option>`)
  .join('');

const transferOptions = current => trips
  .filter(t => t.id !== current.id)
  .map(t => `<option value="${t.id}">${t.id}: ${esc(t.destination)}, ${esc(t.vehicle_name)}</option>`)
  .join('');

function renderTrip(t) {
  const pct = Math.min(100, Math.round((t.used / t.capacity) * 100));
  const others = transferOptions(t);

  const cargo = t.cargo.map(c => `
    <li class="cargo" data-id="${c.id}">
      <input class="cname" value="${esc(c.name)}" aria-label="Наименование груза">
      <input class="csize" type="number" min="1" value="${c.size}" aria-label="Размер в ячейках">
      <button data-act="save-cargo" class="ghost">Сохранить</button>
      <button data-act="del-cargo" class="danger" aria-label="Удалить груз">✕</button>
      ${others ? `
        <div class="transfer">
          <select class="to" aria-label="Рейс для переноса">${others}</select>
          <button data-act="transfer" class="ghost">Перенести</button>
        </div>` : ''}
    </li>`).join('');

  return `
    <article class="trip ${t.used >= t.capacity ? 'full' : ''}" data-id="${t.id}">
      <header class="trip-head">
        <h3><span class="tag">ID</span>${t.id}</h3>
        <button data-act="del-trip" class="danger">Удалить рейс</button>
      </header>

      <form class="row tripEdit">
        <label>Пункт назначения<select name="destination">${destOptions(t.destination)}</select></label>
        <label>Автомобиль<select name="vehicle_id">${vehicleOptions(t.vehicle_id)}</select></label>
        <button type="submit">Сохранить рейс</button>
      </form>

      <div class="gauge" role="meter" aria-valuemin="0" aria-valuemax="${t.capacity}" aria-valuenow="${t.used}">
        <div style="width:${pct}%"></div>
      </div>
      <p class="meter">Занято ${t.used} из ${t.capacity} яч.</p>

      <ul class="cargo-list">
        ${cargo || '<li class="empty">В кузове пока пусто. Погрузите первый груз.</li>'}
      </ul>

      <form class="row addCargo">
        <label>Груз<input name="name" placeholder="Например, консервы" required></label>
        <label>Ячеек<input name="size" type="number" min="1" required></label>
        <button type="submit">Погрузить</button>
      </form>
    </article>`;
}

// ---------- сводка и реплика хозяйки ----------
function stats() {
  const cargoCount = trips.reduce((s, t) => s + t.cargo.length, 0);
  const used = trips.reduce((s, t) => s + t.used, 0);
  const cap = trips.reduce((s, t) => s + t.capacity, 0);
  return {
    trips: trips.length,
    cargoCount,
    used,
    cap,
    pct: cap ? Math.round((used / cap) * 100) : 0,
    full: trips.filter(t => t.used >= t.capacity).length,
  };
}

function renderHeader() {
  const s = stats();
  let phrase;
  if (!s.trips) phrase = 'Рейсов нет, сынок? Так и грузы не уедут!';
  else if (s.full) phrase = 'Опа! Есть переполненный рейс. Перегружать нельзя!';
  else if (s.pct >= 80) phrase = 'Почти всё под завязку. Ещё немного, и поедем!';
  else phrase = 'Груз любит порядок. Всё под присмотром!';
  $('#bubble').textContent = phrase;

  $('#stats').innerHTML = [
    ['Рейсов', s.trips],
    ['Грузов в пути', s.cargoCount],
    ['Занято ячеек', `${s.used} из ${s.cap}`],
    ['Средняя загрузка', `${s.pct}%`],
  ].map(([label, value]) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`).join('');
}

// ---------- выгрузка сводки ----------
function exportCsv() {
  const rows = [['ID рейса', 'Пункт назначения', 'Автомобиль', 'Тип', 'Груз', 'Ячеек', 'Загрузка рейса']];
  trips.forEach(t => {
    const load = `${t.used} из ${t.capacity}`;
    if (!t.cargo.length) {
      rows.push([t.id, t.destination, t.vehicle_name, t.vehicle_type, '', 0, load]);
    }
    t.cargo.forEach(c => rows.push([t.id, t.destination, t.vehicle_name, t.vehicle_type, c.name, c.size, load]));
  });

  const csv = '\ufeff' + rows
    .map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';'))
    .join('\r\n');

  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'svodka-rejsov.csv' });
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- отрисовка ----------
function render() {
  renderHeader();
  if (!trips.length) {
    $('#trips').innerHTML = '<p class="empty">Рейсов пока нет. Отправьте первую машину в путь!</p>';
    return;
  }
  const list = destFilter ? trips.filter(t => t.destination === destFilter) : trips;
  $('#trips').innerHTML = list.length
    ? list.map(renderTrip).join('')
    : '<p class="empty">Рейсов по этому направлению нет.</p>';
}

async function loadTrips() {
  trips = await api('GET', '/api/trips');
  render();
}

// ---------- обработчики ----------
$('#tripForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('POST', '/api/trips', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    await loadTrips();
  } catch { /* предупреждение уже показано */ }
});

$('#filterDest').addEventListener('change', e => {
  destFilter = e.target.value;
  render();
});

$('#exportBtn').addEventListener('click', exportCsv);

$('#trips').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const tripId = form.closest('.trip').dataset.id;
  const data = Object.fromEntries(new FormData(form));
  try {
    if (form.classList.contains('tripEdit')) {
      await api('PUT', `/api/trips/${tripId}`, data);
    } else if (form.classList.contains('addCargo')) {
      await api('POST', `/api/trips/${tripId}/cargo`, data);
    }
    await loadTrips();
  } catch { /* предупреждение уже показано */ }
});

$('#trips').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  try {
    if (act === 'del-trip') {
      if (!confirm('Удалить рейс вместе с грузом?')) return;
      await api('DELETE', `/api/trips/${btn.closest('.trip').dataset.id}`);
    } else {
      const li = btn.closest('.cargo');
      const cid = li.dataset.id;
      if (act === 'del-cargo') {
        await api('DELETE', `/api/cargo/${cid}`);
      } else if (act === 'save-cargo') {
        await api('PUT', `/api/cargo/${cid}`, {
          name: li.querySelector('.cname').value,
          size: li.querySelector('.csize').value,
        });
      } else if (act === 'transfer') {
        await api('POST', `/api/cargo/${cid}/transfer`, { trip_id: li.querySelector('.to').value });
      }
    }
    await loadTrips();
  } catch { /* предупреждение уже показано */ }
});

// Если рядом с сервером лежит portrait.jpg, показываем фото вместо рисунка
const photo = new Image();
photo.alt = 'Портрет';
photo.onload = () => {
  $('#portrait').innerHTML = '';
  $('#portrait').append(photo);
};
photo.src = 'portrait.jpg';

// Каждое наведение на портрет переключает и фото, и палитру; состояние остаётся до следующего наведения
const portrait = document.querySelector('.portrait');
portrait.addEventListener('mouseenter', () => {
  const on = portrait.classList.toggle('show-photo');
  document.body.classList.toggle('atomic', on);
});

// ---------- старт ----------
(async () => {
  meta = await api('GET', '/api/meta');
  $('#tripForm [name=destination]').innerHTML = destOptions();
  $('#tripForm [name=vehicle_id]').innerHTML = vehicleOptions();
  $('#filterDest').innerHTML = '<option value="">Все направления</option>' + destOptions();
  await loadTrips();
})().catch(() => warn('Нет связи с сервером'));
