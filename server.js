const express = require('express');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 3000;

// Вместимость автомобилей в ячейках: A < B < C (параметры задаёт разработчик)
const A = 4, B = 8, C = 12;
const CAPACITY = { 'фургон': A, 'грузовик': B, 'фура': C };

const DESTINATIONS = ['Москва', 'Казань', 'Самара', 'Екатеринбург', 'Новосибирск'];

// Журнал изменений базы данных в терминале
const log = (action, details) => {
  const time = new Date().toLocaleTimeString('ru-RU');
  console.log(`[${time}] ${action}: ${details}`);
};

// ---------- база данных ----------
const db = new Database(path.join(__dirname, 'data.db'));
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS vehicles (
    id   TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('фургон', 'грузовик', 'фура'))
  );
  CREATE TABLE IF NOT EXISTS trips (
    id          TEXT PRIMARY KEY,
    destination TEXT NOT NULL,
    vehicle_id  TEXT NOT NULL REFERENCES vehicles(id)
  );
  CREATE TABLE IF NOT EXISTS cargo (
    id      TEXT PRIMARY KEY,
    name    TEXT NOT NULL,
    size    INTEGER NOT NULL CHECK (size >= 1),
    trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE
  );
`);

// Исходный перечень автомобилей
if (db.prepare('SELECT COUNT(*) AS n FROM vehicles').get().n === 0) {
  const seed = db.prepare('INSERT INTO vehicles (id, name, type) VALUES (?, ?, ?)');
  [
    ['V-01', 'Буран', 'фургон'],
    ['V-02', 'Кузя', 'грузовик'],
    ['V-03', 'Титан', 'фура'],
    ['V-04', 'Ласточка', 'фургон'],
  ].forEach(v => seed.run(...v));
  log('АВТОМОБИЛИ ДОБАВЛЕНЫ', 'начальный перечень из 4 шт.');
}

// ---------- вспомогательные функции ----------
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const newId = prefix => `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

function getTrip(id) {
  const t = db.prepare(`
    SELECT t.id, t.destination, t.vehicle_id, v.type AS vehicle_type
    FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
    WHERE t.id = ?`).get(id);
  if (!t) throw new HttpError(404, 'Рейс не найден');
  return t;
}

function getCargo(id) {
  const c = db.prepare('SELECT * FROM cargo WHERE id = ?').get(id);
  if (!c) throw new HttpError(404, 'Груз не найден');
  return c;
}

const usedCells = tripId =>
  db.prepare('SELECT COALESCE(SUM(size), 0) AS s FROM cargo WHERE trip_id = ?').get(tripId).s;

// Проверка грузоподъёмности: вместится ли `extra` дополнительных ячеек
function assertFits(tripId, capacity, extra) {
  const total = usedCells(tripId) + extra;
  if (total > capacity) {
    throw new HttpError(409, `Автомобиль переполнен: понадобится ${total} яч., а вмещается ${capacity}`);
  }
}

function parseTripBody(body = {}) {
  if (!DESTINATIONS.includes(body.destination)) {
    throw new HttpError(400, 'Выберите пункт назначения из списка');
  }
  const v = db.prepare('SELECT type FROM vehicles WHERE id = ?').get(body.vehicle_id);
  if (!v) throw new HttpError(400, 'Выберите автомобиль из списка');
  return { destination: body.destination, vehicle_id: body.vehicle_id, capacity: CAPACITY[v.type] };
}

function parseCargoBody(body = {}) {
  const name = String(body.name ?? '').trim();
  const size = Number(body.size);
  if (!name) throw new HttpError(400, 'Укажите наименование груза');
  if (!Number.isInteger(size) || size < 1) {
    throw new HttpError(400, 'Размер груза — целое число ячеек, не меньше 1');
  }
  return { name, size };
}

const route = fn => (req, res) => {
  try {
    fn(req, res);
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
};

// ---------- приложение ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Справочники: пункты назначения и автомобили
app.get('/api/meta', route((req, res) => {
  const vehicles = db.prepare('SELECT id, name, type FROM vehicles ORDER BY id').all()
    .map(v => ({ ...v, capacity: CAPACITY[v.type] }));
  res.json({ destinations: DESTINATIONS, vehicles });
}));

// Рейсы вместе с грузом
app.get('/api/trips', route((req, res) => {
  const trips = db.prepare(`
    SELECT t.id, t.destination, t.vehicle_id, v.name AS vehicle_name, v.type AS vehicle_type
    FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
    ORDER BY t.rowid`).all();
  const cargoOf = db.prepare('SELECT id, name, size FROM cargo WHERE trip_id = ? ORDER BY rowid');

  res.json(trips.map(t => {
    const cargo = cargoOf.all(t.id);
    return {
      ...t,
      capacity: CAPACITY[t.vehicle_type],
      used: cargo.reduce((sum, c) => sum + c.size, 0),
      cargo,
    };
  }));
}));

app.post('/api/trips', route((req, res) => {
  const t = parseTripBody(req.body);
  const id = newId('TR');
  db.prepare('INSERT INTO trips (id, destination, vehicle_id) VALUES (?, ?, ?)')
    .run(id, t.destination, t.vehicle_id);
  log('РЕЙС СОЗДАН', `${id}, ${t.destination}, автомобиль ${t.vehicle_id}`);
  res.status(201).json({ id });
}));

app.put('/api/trips/:id', route((req, res) => {
  getTrip(req.params.id);
  const t = parseTripBody(req.body);
  assertFits(req.params.id, t.capacity, 0); // текущий груз должен влезть в новый автомобиль
  db.prepare('UPDATE trips SET destination = ?, vehicle_id = ? WHERE id = ?')
    .run(t.destination, t.vehicle_id, req.params.id);
  log('РЕЙС ИЗМЕНЁН', `${req.params.id}, ${t.destination}, автомобиль ${t.vehicle_id}`);
  res.json({ ok: true });
}));

app.delete('/api/trips/:id', route((req, res) => {
  const t = getTrip(req.params.id);
  const count = db.prepare('SELECT COUNT(*) AS n FROM cargo WHERE trip_id = ?').get(t.id).n;
  db.prepare('DELETE FROM trips WHERE id = ?').run(t.id); // груз удалится каскадно
  log('РЕЙС УДАЛЁН', `${t.id}, вместе с грузом позиций: ${count}`);
  res.json({ ok: true });
}));

// Груз
app.post('/api/trips/:id/cargo', route((req, res) => {
  const trip = getTrip(req.params.id);
  const c = parseCargoBody(req.body);
  assertFits(trip.id, CAPACITY[trip.vehicle_type], c.size);
  const cargoId = newId('CG');
  db.prepare('INSERT INTO cargo (id, name, size, trip_id) VALUES (?, ?, ?, ?)')
    .run(cargoId, c.name, c.size, trip.id);
  log('ГРУЗ ДОБАВЛЕН', `${cargoId} «${c.name}», ${c.size} яч., рейс ${trip.id}`);
  res.status(201).json({ ok: true });
}));

app.put('/api/cargo/:id', route((req, res) => {
  const cur = getCargo(req.params.id);
  const c = parseCargoBody(req.body);
  const trip = getTrip(cur.trip_id);
  assertFits(trip.id, CAPACITY[trip.vehicle_type], c.size - cur.size);
  db.prepare('UPDATE cargo SET name = ?, size = ? WHERE id = ?').run(c.name, c.size, cur.id);
  log('ГРУЗ ИЗМЕНЁН', `${cur.id} «${c.name}», ${c.size} яч., рейс ${trip.id}`);
  res.json({ ok: true });
}));

app.delete('/api/cargo/:id', route((req, res) => {
  const c = getCargo(req.params.id);
  db.prepare('DELETE FROM cargo WHERE id = ?').run(c.id);
  log('ГРУЗ УДАЛЁН', `${c.id} «${c.name}», ${c.size} яч.`);
  res.json({ ok: true });
}));

// Перенос груза на другой рейс: только при совпадении пункта назначения и если хватает места
app.post('/api/cargo/:id/transfer', route((req, res) => {
  const cur = getCargo(req.params.id);
  const from = getTrip(cur.trip_id);
  const to = getTrip(String(req.body?.trip_id ?? ''));

  if (to.id === from.id) throw new HttpError(400, 'Груз уже на этом рейсе');
  if (to.destination !== from.destination) {
    throw new HttpError(409,
      `Перенос невозможен: у рейса пункт назначения «${to.destination}», а у груза — «${from.destination}»`);
  }
  assertFits(to.id, CAPACITY[to.vehicle_type], cur.size);
  db.prepare('UPDATE cargo SET trip_id = ? WHERE id = ?').run(to.id, cur.id);
  log('ГРУЗ ПЕРЕНЕСЁН', `${cur.id} «${cur.name}», ${cur.size} яч.: ${from.id} → ${to.id}`);
  res.json({ ok: true });
}));

app.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});
