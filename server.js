const path = require('path');
const fs = require('fs');
const express = require('express');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const CONFIG_VERSION = 2;

// ---- 기본 데이터 (오전/오후 코스 담당자 배정) ----
const DEFAULT_GROUPS = [
  ...[1, 2, 3, 4].map(n => ({ id: 'g' + n, name: n + '조', team: '믿음팀' })),
  ...[5, 6, 7, 8].map(n => ({ id: 'g' + n, name: n + '조', team: '소망팀' })),
  ...[9, 10, 11, 12].map(n => ({ id: 'g' + n, name: n + '조', team: '사랑팀' })),
];
const AM_ROUNDS = 6;
const AM_PAIRS = ['조재혁/김하은', '이준규/김예은', '허민경/이재혁'];
const PM_ROUNDS = 4;
const PM_PAIRS = ['손영현/김영광', '손해연/이수연', '김덕훈/김예진', '김유진/박성원'];

function buildDefaultCourses() {
  const list = [];
  for (let r = 1; r <= AM_ROUNDS; r++) {
    AM_PAIRS.forEach(p => list.push({ name: `오전 ${r}차 (${p})`, group: '오전' }));
  }
  for (let r = 1; r <= PM_ROUNDS; r++) {
    PM_PAIRS.forEach(p => list.push({ name: `오후 ${r}차 (${p})`, group: '오후' }));
  }
  return list;
}

function defaultDb() {
  return {
    config: { groups: DEFAULT_GROUPS, courses: buildDefaultCourses(), version: CONFIG_VERSION },
    scores: [],
  };
}

// ---- 아주 단순한 파일 기반 저장소 ----
// 요청마다 동기(sync) 방식으로 읽고 쓰기 때문에, 동시에 여러 명이 저장해도
// 이벤트루프 특성상 중간에 다른 요청이 끼어들 틈이 없어 데이터 유실이 없습니다.
function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(defaultDb(), null, 2), 'utf8');
  }
}
function readDb() {
  ensureDb();
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    const fresh = defaultDb();
    fs.writeFileSync(DB_FILE, JSON.stringify(fresh, null, 2), 'utf8');
    return fresh;
  }
}
function writeDb(db) {
  // 임시 파일에 먼저 쓰고 교체(rename)해서, 쓰는 도중 서버가 죽어도
  // db.json이 반쯤 쓰인 상태로 깨지지 않도록 합니다.
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

// ---- 실시간 동기화용 SSE(Server-Sent Events) ----
const sseClients = new Set();
function broadcast(type) {
  const payload = `data: ${JSON.stringify({ type, ts: Date.now() })}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/state', (req, res) => {
  const db = readDb();
  res.json({ config: db.config, scores: db.scores });
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('\n');
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

app.post('/api/courses', (req, res) => {
  const name = String(req.body && req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name is required' });
  const db = readDb();
  if (!db.config.courses.some(c => c.name === name)) {
    db.config.courses.push({ name, group: '기타' });
    writeDb(db);
    broadcast('config');
  }
  res.json({ config: db.config });
});

app.post('/api/scores', (req, res) => {
  const { courseName, points } = req.body || {};
  if (!courseName || !points || typeof points !== 'object') {
    return res.status(400).json({ error: 'courseName and points are required' });
  }
  const db = readDb();
  const entry = {
    id: 's' + Date.now() + Math.random().toString(36).slice(2, 6),
    courseName,
    round: '',
    note: '',
    points,
    ts: Date.now(),
  };
  db.scores.push(entry);
  writeDb(db);
  broadcast('scores');
  res.json({ entry, scores: db.scores });
});

app.delete('/api/scores/:id', (req, res) => {
  const db = readDb();
  db.scores = db.scores.filter(e => e.id !== req.params.id);
  writeDb(db);
  broadcast('scores');
  res.json({ scores: db.scores });
});

app.post('/api/scores/reset', (req, res) => {
  const db = readDb();
  db.scores = [];
  writeDb(db);
  broadcast('scores');
  res.json({ scores: db.scores });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`코스 점수판 서버 실행 중: http://localhost:${PORT}`);
});
