// 2부 노래·인물 퀴즈 — 개인전 모바일 게임쇼 서버
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const HOST_KEY = process.env.HOST_KEY || ''; // 설정하면 /host?key=값 으로만 진행 가능

const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
const S = Object.assign({ seconds: 10, correctPoints: 5, pointsPerSecond: 0.5, hintAtSecond: 5, tileGrid: 3, tileEverySec: 2 }, data.settings || {});
const QUESTIONS = data.questions;
const LETTERS = ['A', 'B', 'C', 'D'];

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000, maxHttpBufferSize: 4e6 });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
app.get('/play', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/health', (req, res) => res.send('ok'));
// 저장소의 media 폴더에 넣어 둔 음원·사진 (진행 화면만 받을 수 있음 → 참가자가 정답 파일을 미리 못 봄)
const MEDIA_DIR = path.join(__dirname, 'media');
const MEDIA_TOKEN = require('crypto').randomBytes(16).toString('hex');
const MEDIA_RE = /^[\w\-가-힣]+\.(mp3|m4a|wav|ogg|aac|jpe?g|png|webp|gif)$/i;
// 저장소에 올린 .zip 파일(맨 위 폴더나 media 폴더)을 서버가 시작할 때 media 폴더로 풀어 둠
(function unzipMedia() {
  try {
    const AdmZip = require('adm-zip');
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const zips = [];
    for (const dir of [__dirname, MEDIA_DIR]) {
      for (const f of fs.readdirSync(dir)) if (/\.zip$/i.test(f)) zips.push(path.join(dir, f));
    }
    for (const z of zips) {
      let n = 0;
      for (const e of new AdmZip(z).getEntries()) {
        if (e.isDirectory) continue;
        const name = path.basename(e.entryName.replace(/\\/g, '/'));
        if (!MEDIA_RE.test(name)) continue;
        fs.writeFileSync(path.join(MEDIA_DIR, name), e.getData()); n++;
      }
      console.log(`압축 풀기: ${path.basename(z)} → media 폴더에 ${n}개`);
    }
  } catch (e) { console.log('압축 풀기 실패:', e.message); }
})();
app.get('/media-list', (req, res) => {
  if (req.query.t !== MEDIA_TOKEN) return res.status(403).json([]);
  try { res.json(fs.readdirSync(MEDIA_DIR).filter(f => MEDIA_RE.test(f))); } catch (e) { res.json([]); }
});
app.get('/pm/:file', (req, res) => {
  const f = req.params.file;
  if (req.query.t !== MEDIA_TOKEN || !MEDIA_RE.test(f)) return res.status(404).end();
  res.set('Cache-Control', 'no-store').sendFile(path.join(MEDIA_DIR, f), (err) => { if (err && !res.headersSent) res.status(404).end(); });
});
app.get('/qr', async (req, res) => {
  const url = String(req.query.url || '').slice(0, 300);
  if (!/^https?:\/\//.test(url)) return res.status(400).send('bad url');
  const png = await QRCode.toBuffer(url, { width: 600, margin: 1 });
  res.type('png').send(png);
});

// ---------------- 인물 사진 (진행 노트북이 올려 보냄, 메모리에만 보관) ----------------
const images = new Map(); // 'q02' -> { buf, type }
app.get('/img/:key', (req, res) => {
  // 문제 진행 중이거나 정답 공개 때, 현재 문제의 사진만 보여 줌 (미리 엿보기 방지)
  const q = QUESTIONS[game.qIndex];
  const img = images.get(req.params.key);
  if (!img || !q || q.media !== req.params.key || !['question', 'reveal'].includes(game.phase)) return res.status(404).end();
  res.set('Cache-Control', 'no-store').type(img.type).send(img.buf);
});

// ---------------- 게임 상태 ----------------
const game = {
  phase: 'lobby', // lobby | ready | question | reveal | ranking | final
  qIndex: -1,
  qStartedAt: 0,
  timer: null,
  tileOrder: [], // 사진 칸이 열리는 순서 (문제마다 새로 섞음)
  players: new Map(), // id -> player
  lastRound: null,
};

function newId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
function round1(x) { return Math.round(x * 10) / 10; }

function scoreFor(elapsedSec) {
  const left = Math.max(0, S.seconds - elapsedSec);
  return round1(S.correctPoints + S.pointsPerSecond * left);
}

function ranked() {
  const list = [...game.players.values()];
  list.sort((a, b) => (b.score - a.score) || (a.time - b.time) || a.joinedAt - b.joinedAt);
  let rank = 0, prev = null;
  list.forEach((p, i) => {
    const key = p.score + '|' + p.time;
    if (key !== prev) rank = i + 1;
    p.rank = rank; prev = key;
  });
  return list;
}

function currentQ() { return QUESTIONS[game.qIndex]; }

function remainingMs() {
  if (game.phase !== 'question') return 0;
  return Math.max(0, S.seconds * 1000 - (Date.now() - game.qStartedAt));
}

function answeredCount() {
  let n = 0;
  for (const p of game.players.values()) if (p.answers[game.qIndex]) n++;
  return n;
}

// ---------------- 전송 ----------------
function hostView() {
  const q = currentQ();
  const list = ranked();
  return {
    phase: game.phase,
    qIndex: game.qIndex,
    total: QUESTIONS.length,
    settings: S,
    question: q || null,
    tileOrder: game.tileOrder,
    remainingMs: remainingMs(),
    answered: game.phase === 'question' || game.phase === 'reveal' ? answeredCount() : 0,
    playerCount: game.players.size,
    onlineCount: [...game.players.values()].filter(p => p.online).length,
    players: list.map(p => ({ id: p.id, name: p.name, score: p.score, rank: p.rank, online: p.online, prevRank: p.prevRank })),
    lastRound: game.phase === 'reveal' || game.phase === 'ranking' ? game.lastRound : null,
    hostKeyRequired: !!HOST_KEY,
  };
}

function playerView(p) {
  const q = currentQ();
  const mine = p.answers[game.qIndex] || null;
  const v = {
    phase: game.phase,
    qIndex: game.qIndex,
    total: QUESTIONS.length,
    name: p.name,
    score: p.score,
    rank: p.rank || null,
    playerCount: game.players.size,
    myChoice: mine ? mine.choice : null,
  };
  if (q && (game.phase === 'ready' || game.phase === 'question' || game.phase === 'reveal')) {
    v.type = q.type;
  }
  if (q && (game.phase === 'question' || game.phase === 'reveal')) {
    v.options = q.options;
    v.remainingMs = remainingMs();
    v.seconds = S.seconds;
    v.hintAt = S.hintAtSecond;
    v.hint = q.hint || '';
    v.media = q.media;
    v.hasImage = q.type === 'person' && images.has(q.media);
    v.tileOrder = game.tileOrder;
    v.tileGrid = S.tileGrid;
    v.tileEvery = S.tileEverySec;
  }
  if (q && game.phase === 'reveal') {
    v.answer = q.answer;
    v.answerText = q.options[LETTERS.indexOf(q.answer)];
    v.gained = mine ? mine.points : 0;
    v.correct = !!(mine && mine.correct);
    v.elapsed = mine ? mine.elapsed : null;
  }
  return v;
}

function broadcast() {
  ranked();
  io.to('host').emit('state', hostView());
  for (const p of game.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('state', playerView(p));
  }
}

// ---------------- 진행 ----------------
function clearTimer() { if (game.timer) { clearTimeout(game.timer); game.timer = null; } }

function goReady(i) {
  clearTimer();
  // 이미 진행한 문제로 다시 돌아가면 그 문제의 점수·답변을 되돌림
  for (const p of game.players.values()) {
    const c = p.counted[i];
    if (c) { p.score = round1(p.score - c.points); p.time = round1(p.time - c.time); delete p.counted[i]; }
    delete p.answers[i];
  }
  game.qIndex = i;
  game.phase = 'ready';
  game.lastRound = null;
  broadcast();
}

function makeTileOrder() {
  const n = S.tileGrid * S.tileGrid;
  const center = Math.floor(n / 2);
  const rest = [...Array(n).keys()].filter(i => i !== center);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  // 얼굴이 있는 가운데 칸은 너무 일찍 열리지 않게 뒤쪽에 둠
  rest.splice(rest.length - 2 + Math.floor(Math.random() * 3), 0, center);
  return rest;
}

function startQuestion() {
  clearTimer();
  game.tileOrder = makeTileOrder();
  game.phase = 'question';
  game.qStartedAt = Date.now();
  game.timer = setTimeout(endQuestion, S.seconds * 1000 + 150);
  broadcast();
}

function endQuestion() {
  if (game.phase !== 'question') return;
  clearTimer();
  const q = currentQ();
  const counts = [0, 0, 0, 0];
  const fastest = [];
  // 순위 변동 계산용으로 이전 순위 저장
  ranked().forEach(p => { p.prevRank = p.rank; });
  for (const p of game.players.values()) {
    const a = p.answers[game.qIndex];
    const t = a ? a.elapsed : S.seconds;
    const pts = a && a.correct ? a.points : 0;
    if (a) counts[LETTERS.indexOf(a.choice)]++;
    if (a && a.correct) fastest.push({ name: p.name, elapsed: a.elapsed, points: a.points });
    p.time = round1(p.time + t);
    p.score = round1(p.score + pts);
    p.counted[game.qIndex] = { points: pts, time: t };
  }
  fastest.sort((a, b) => a.elapsed - b.elapsed);
  const correctCount = fastest.length;
  game.lastRound = { counts, correctCount, fastest: fastest.slice(0, 5), answer: q.answer };
  game.phase = 'reveal';
  broadcast();
}

function next() {
  switch (game.phase) {
    case 'lobby': if (QUESTIONS.length) goReady(0); break;
    case 'ready': startQuestion(); break;
    case 'question': endQuestion(); break;
    case 'reveal': game.phase = 'ranking'; broadcast(); break;
    case 'ranking':
      if (game.qIndex + 1 < QUESTIONS.length) goReady(game.qIndex + 1);
      else { game.phase = 'final'; broadcast(); }
      break;
    default: break;
  }
}

function resetGame(keepPlayers) {
  clearTimer();
  game.phase = 'lobby';
  game.qIndex = -1;
  game.lastRound = null;
  if (!keepPlayers) {
    for (const p of game.players.values()) if (p.socketId) io.to(p.socketId).emit('kicked');
    game.players.clear();
  } else {
    for (const p of game.players.values()) { p.score = 0; p.time = 0; p.answers = {}; p.counted = {}; p.prevRank = null; }
  }
  broadcast();
}

// ---------------- 소켓 ----------------
io.on('connection', (socket) => {
  let role = null;
  let playerId = null;

  socket.on('host:hello', (msg, ack) => {
    if (HOST_KEY && (!msg || msg.key !== HOST_KEY)) { ack && ack({ ok: false }); return; }
    role = 'host';
    socket.join('host');
    ack && ack({ ok: true, mediaToken: MEDIA_TOKEN, questions: QUESTIONS.map(q => ({ type: q.type, media: q.media, title: q.title })) });
    socket.emit('state', hostView());
  });

  const hostOnly = (fn) => (...args) => { if (role === 'host') fn(...args); };
  socket.on('host:next', hostOnly(() => next()));
  socket.on('host:goto', hostOnly((i) => { i = Number(i); if (i >= 0 && i < QUESTIONS.length) goReady(i); }));
  socket.on('host:reset', hostOnly((opt) => resetGame(!!(opt && opt.keepPlayers))));
  socket.on('host:final', hostOnly(() => { clearTimer(); game.phase = 'final'; broadcast(); }));
  socket.on('host:image', hostOnly((msg, ack) => {
    try {
      const key = String(msg && msg.key || '');
      const m = String(msg && msg.dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
      if (!/^q\d{2,3}$/.test(key) || !m) { ack && ack({ ok: false }); return; }
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 3e6) { ack && ack({ ok: false }); return; }
      images.set(key, { buf, type: m[1] });
      ack && ack({ ok: true });
      if (game.phase === 'question' || game.phase === 'reveal') broadcast();
    } catch (e) { ack && ack({ ok: false }); }
  }));
  socket.on('host:kick', hostOnly((id) => {
    const p = game.players.get(id);
    if (p) { if (p.socketId) io.to(p.socketId).emit('kicked'); game.players.delete(id); broadcast(); }
  }));

  socket.on('join', (msg, ack) => {
    const name = String((msg && msg.name) || '').trim().slice(0, 12);
    const wantId = msg && msg.id;
    let p = wantId && game.players.get(wantId);
    if (!p) {
      if (!name) { ack && ack({ ok: false, error: '이름을 입력해 주세요' }); return; }
      p = { id: newId(), name, score: 0, time: 0, answers: {}, counted: {}, joinedAt: Date.now(), online: true, socketId: null, prevRank: null };
      game.players.set(p.id, p);
    } else if (name) {
      p.name = name;
    }
    p.socketId = socket.id;
    p.online = true;
    playerId = p.id;
    role = 'player';
    ack && ack({ ok: true, id: p.id, name: p.name });
    broadcast();
  });

  socket.on('answer', (msg, ack) => {
    if (role !== 'player') return;
    const p = game.players.get(playerId);
    if (!p || game.phase !== 'question') { ack && ack({ ok: false }); return; }
    if (!msg || Number(msg.qIndex) !== game.qIndex) { ack && ack({ ok: false }); return; }
    if (p.answers[game.qIndex]) { ack && ack({ ok: false, already: true }); return; }
    const choice = String(msg.choice || '');
    if (!LETTERS.includes(choice)) { ack && ack({ ok: false }); return; }
    const elapsed = Math.min(S.seconds, (Date.now() - game.qStartedAt) / 1000);
    const correct = choice === currentQ().answer;
    p.answers[game.qIndex] = { choice, elapsed: round1(elapsed), correct, points: correct ? scoreFor(elapsed) : 0 };
    ack && ack({ ok: true });
    socket.emit('state', playerView(p));
    io.to('host').emit('state', hostView());
  });

  socket.on('disconnect', () => {
    if (role === 'player') {
      const p = game.players.get(playerId);
      if (p && p.socketId === socket.id) { p.online = false; p.socketId = null; io.to('host').emit('state', hostView()); }
    }
  });
});

server.listen(PORT, () => console.log('2부 퀴즈 서버 실행: http://localhost:' + PORT + '  (진행 화면: /host)'));
