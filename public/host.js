// 2부 퀴즈 — 진행(호스트) 화면
const LET = ['A', 'B', 'C', 'D'];
const TYPE = { song: { icon: '🎵', label: '노래 퀴즈' }, person: { icon: '👤', label: '인물 퀴즈' } };
const $ = (id) => document.getElementById(id);
const screen = $('screen');
const params = new URLSearchParams(location.search);
const socket = io({ transports: ['websocket', 'polling'] });

let QS = [];            // 문제 요약(유형·미디어 이름)
let st = null;          // 서버 상태
let sceneKey = '';
let media = {};         // 'q01' -> { url, kind: 'audio'|'image', name }
let audio = null, audioKey = '';
let img = null, imgKey = '';
let endAt = 0, raf = 0, lastBeep = -1;
let muted = false, actx = null;
let finalStep = 0;
let hostOk = false;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (Math.round(n * 10) / 10).toString();
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 3500); }

// ---------------- 효과음 ----------------
function beep(freq, dur, vol = 0.15, type = 'sine') {
  if (muted || !actx) return;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.value = freq; g.gain.value = vol;
  o.connect(g); g.connect(actx.destination);
  const t = actx.currentTime; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.start(t); o.stop(t + dur);
}
function fanfare() { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => beep(f, 0.25, 0.18, 'triangle'), i * 120)); }
document.addEventListener('pointerdown', () => {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  if (actx && actx.state === 'suspended') actx.resume();
  $('soundTip').classList.add('hidden');
}, { capture: true });

// ---------------- 미디어 (IndexedDB에 저장해 새로고침해도 유지) ----------------
const DB = { db: null };
function idb() {
  if (DB.db) return Promise.resolve(DB.db);
  return new Promise((res, rej) => {
    const r = indexedDB.open('quiz2-media', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => { DB.db = r.result; res(DB.db); };
    r.onerror = () => rej(r.error);
  });
}
async function idbPut(key, val) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
async function idbAll() {
  const db = await idb();
  return new Promise((res) => {
    const out = {}; const tx = db.transaction('files'); const st = tx.objectStore('files');
    const c = st.openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else res(out); };
    c.onerror = () => res(out);
  });
}
async function idbClear() { const db = await idb(); return new Promise((res) => { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').clear(); tx.oncomplete = res; }); }

function keyFromName(name) {
  if (/bgm|배경/i.test(name)) return 'bgm'; // 인물 퀴즈 배경음악 (예: bgm.mp3, 배경음악.mp3)
  const m = name.match(/(\d+)/);
  if (!m) return null;
  // '정답'이 들어간 파일(예: q02_정답.mp3)은 정답 공개 때 트는 음원
  const isReveal = /정답|reveal/i.test(name);
  return 'q' + String(parseInt(m[1], 10)).padStart(2, '0') + (isReveal ? 'r' : '');
}
function setMedia(key, blob, name) {
  if (media[key]) URL.revokeObjectURL(media[key].url);
  const kind = (blob.type || '').startsWith('image') ? 'image' : 'audio';
  media[key] = { url: URL.createObjectURL(blob), kind, name };
  if (audioKey === key) { audio = null; audioKey = ''; }
  if (key === 'bgm') resetBgmFile();
  if (kind === 'audio') measureDuration(key);
  if (imgKey === key) { img = null; imgKey = ''; }
  sentImages.delete(key);
}
async function addFiles(files) {
  let n = 0, skipped = [];
  for (const f of files) {
    const key = keyFromName(f.name);
    if (!key || !/^(audio|image)\//.test(f.type)) { skipped.push(f.name); continue; }
    setMedia(key, f, f.name);
    droppedNow.add(key);
    try { await idbPut(key, { blob: f, name: f.name }); } catch (e) {}
    n++;
  }
  uploadImages(true);
  toast(`${n}개 파일을 불러왔어요` + (skipped.length ? ` · 건너뜀: ${skipped.slice(0, 3).join(', ')}` : ''));
  sceneKey = ''; render();
}
// 서버(저장소 media 폴더)에 있는 음원·사진을 자동으로 불러옴.
// 예전에 노트북에 저장된 파일보다 서버 파일이 우선이고, 이번에 직접 끌어다 놓은 파일만 서버 파일보다 우선해요.
const droppedNow = new Set();
const bundledKeys = new Set();
let bundledLoaded = false;
async function loadBundledMedia(token) {
  if (bundledLoaded || !token) return;
  try {
    const list = await fetch('/media-list?t=' + token).then(r => r.json());
    let n = 0;
    for (const f of list) {
      const key = keyFromName(f);
      if (!key || droppedNow.has(key)) continue;
      const blob = await fetch('/pm/' + encodeURIComponent(f) + '?t=' + token).then(r => { if (!r.ok) throw 0; return r.blob(); });
      setMedia(key, blob, f); bundledKeys.add(key); n++;
    }
    bundledLoaded = true;
    if (n) { sceneKey = ''; render(); uploadImages(true); toast(`서버에서 음원·사진 ${n}개를 불러왔어요`); }
  } catch (e) {}
}
(async () => {
  try { const all = await idbAll(); for (const k in all) if (!bundledKeys.has(k)) setMedia(k, all[k].blob, all[k].name); if (Object.keys(all).length) { sceneKey = ''; render(); uploadImages(); } } catch (e) {}
})();
$('fileIn').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };

// 사진을 폰에서도 보이도록 서버로 보냄 (긴 변 720px JPEG로 줄여서)
const sentImages = new Set();
function shrinkImage(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, 720 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      res(c.toDataURL('image/jpeg', 0.82));
    };
    im.onerror = rej; im.src = url;
  });
}
async function uploadImages(force) {
  if (!socket.connected || !hostOk) return;
  for (const key of Object.keys(media)) {
    const m = media[key];
    if (m.kind !== 'image' || (!force && sentImages.has(key))) continue;
    try {
      const dataUrl = await shrinkImage(m.url);
      await new Promise((r) => socket.emit('host:image', { key, dataUrl }, (res) => { if (res && res.ok) sentImages.add(key); r(); }));
    } catch (e) {}
  }
}

// ---------------- 연결 ----------------
function hello() {
  socket.emit('host:hello', { key: params.get('key') || '' }, (res) => {
    if (!res || !res.ok) { screen.innerHTML = `<div class="ready"><div class="label">🔒</div><div class="press">진행용 주소가 맞는지 확인해 주세요 (/host?key=…)</div></div>`; return; }
    QS = res.questions || [];
    hostOk = true;
    loadBundledMedia(res.mediaToken);
    sentImages.clear(); uploadImages(true); // 서버가 다시 시작됐을 수 있으니 매번 다시 보냄
    $('gotoSel').innerHTML = QS.map((q, i) => `<option value="${i}">Q${i + 1} · ${TYPE[q.type]?.icon || ''} ${esc(q.title || '')}</option>`).join('');
  });
}
socket.on('connect', hello);
socket.on('disconnect', () => toast('서버 연결이 끊겼어요. 다시 연결 중…'));
socket.on('state', (s) => { st = s; render(); });

// ---------------- 조작 ----------------
function next() {
  if (!st) return;
  if (st.phase === 'final') { if (finalStep < 4) { finalStep++; renderFinal(); } return; }
  socket.emit('host:next');
}
$('nextBtn').onclick = next;
$('menuBtn').onclick = () => $('menu').classList.toggle('open');
$('gotoBtn').onclick = () => { if (confirm('선택한 문제로 이동할까요? (그 문제를 이미 했다면 점수를 되돌리고 다시 진행해요)')) socket.emit('host:goto', $('gotoSel').value); $('menu').classList.remove('open'); };
$('mediaBtn').onclick = () => { $('fileIn').click(); $('menu').classList.remove('open'); };
$('mediaClearBtn').onclick = async () => {
  $('menu').classList.remove('open');
  if (!confirm('이 노트북에 저장된 음원·사진을 모두 지울까요? (문제가 바뀌었을 때 예전 파일을 정리하는 용도)')) return;
  for (const k in media) URL.revokeObjectURL(media[k].url);
  media = {}; audio = null; audioKey = ''; img = null; imgKey = ''; sentImages.clear();
  try { await idbClear(); } catch (e) {}
  toast('모두 지웠어요. 새 파일을 불러와 주세요'); sceneKey = ''; render();
};
$('fsBtn').onclick = toggleFS;
$('bgmBtn').onclick = toggleBgm;
$('hiddenBtn').onclick = () => { $('menu').classList.remove('open'); if (confirm('히든 게임(사다리 타기)으로 바로 갈까요? 이미 했다면 그 점수를 되돌리고 다시 해요.')) socket.emit('host:hidden'); };
$('muteBtn').onclick = toggleMute;
$('finalBtn').onclick = () => { if (confirm('남은 문제를 건너뛰고 최종 결과로 갈까요?')) socket.emit('host:final'); $('menu').classList.remove('open'); };
$('resetScoreBtn').onclick = () => { if (confirm('참가자는 그대로 두고 점수만 0으로 돌릴까요?')) socket.emit('host:reset', { keepPlayers: true }); $('menu').classList.remove('open'); };
$('resetAllBtn').onclick = () => { if (confirm('모든 참가자를 내보내고 처음부터 시작할까요?')) socket.emit('host:reset', { keepPlayers: false }); $('menu').classList.remove('open'); };
function toggleFS() { if (!document.fullscreenElement) document.documentElement.requestFullscreen?.(); else document.exitFullscreen?.(); }
function toggleMute() { muted = !muted; $('muteBtn').textContent = muted ? '효과음 켜기 (M)' : '효과음 끄기 (M)'; toast(muted ? '효과음 꺼짐 (노래는 그대로 나와요)' : '효과음 켜짐'); }
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space' || e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'PageDown') { e.preventDefault(); next(); }
  else if (e.key === 'f' || e.key === 'F') toggleFS();
  else if (e.key === 'm' || e.key === 'M') toggleMute();
  else if (e.key === 'b' || e.key === 'B') toggleBgm();
});
document.addEventListener('click', (e) => { if (!$('menu').contains(e.target) && e.target !== $('menuBtn')) $('menu').classList.remove('open'); });

// ---------------- 오디오/이미지 ----------------
function getAudio(q) {
  const m = media[q.media];
  if (!m || m.kind !== 'audio') return null;
  if (audioKey !== q.media) { if (audio) audio.pause(); audio = new Audio(m.url); audio.preload = 'auto'; audioKey = q.media; }
  return audio;
}
function getImage(q) {
  const m = media[q.media];
  if (!m || m.kind !== 'image') return null;
  if (imgKey !== q.media) { img = new Image(); img.src = m.url; imgKey = q.media; }
  return img;
}
function fadeOut(a, ms = 500) {
  if (!a || a.paused) return;
  const v0 = a.volume, t0 = performance.now();
  const step = () => { const k = (performance.now() - t0) / ms; if (k >= 1) { a.pause(); a.volume = v0 || 1; return; } a.volume = Math.max(0, v0 * (1 - k)); requestAnimationFrame(step); };
  step();
}
let revealAudio = null;
function stopAllAudio() { if (audio && !audio.paused) fadeOut(audio, 400); if (revealAudio && !revealAudio.paused) fadeOut(revealAudio, 400); }


// ---------------- 음원 길이 확인 (10초보다 짧은 노래 경고) ----------------
const durations = {}; // 'q01' -> 초
function measureDuration(key) {
  const m = media[key]; if (!m) return;
  const a = new Audio(); a.preload = 'metadata';
  a.onloadedmetadata = () => { if (media[key] === m) { durations[key] = a.duration; if (st && st.phase === 'lobby') { const b = $('mediaBox'); if (b) { b.innerHTML = mediaGrid(); bindDrop(); } } } };
  a.src = m.url;
}
function shortSongs() {
  const out = [];
  QS.forEach((q, i) => {
    if (q.type !== 'song' || durations[q.media] == null) return;
    const playable = durations[q.media] - (q.start || 0);
    if (playable < (st ? st.settings.seconds : 10) - 0.3) out.push({ i, key: q.media, sec: Math.max(0, playable) });
  });
  return out;
}

// ---------------- 인물 퀴즈 배경음악 ----------------
// bgm.mp3(이름에 bgm 또는 '배경')를 불러오면 그 파일을, 없으면 바흐 '평균율 1권 전주곡 C장조'를 브라우저에서 직접 연주해요.
let bgmOn = true, bgmPlaying = false;
let bgmAudio = null;
const BGM_VOL = 0.35;      // 파일 배경음악 크기
const SYN_VOL = 0.09;      // 직접 연주 크기
const PRELUDE = [ // 마디마다 5음 (아래→위). 음형: 1 2 3 4 5 3 4 5 를 두 번
  'C3 E3 G3 C4 E4', 'C3 D3 A3 D4 F4', 'B2 D3 G3 D4 F4', 'C3 E3 G3 C4 E4',
  'C3 E3 A3 E4 A4', 'C3 D3 F#3 A3 D4', 'B2 D3 G3 D4 G4', 'B2 C3 E3 G3 C4',
  'A2 C3 E3 G3 C4', 'D2 A2 D3 F#3 C4', 'G2 B2 D3 G3 B3', 'G2 Bb2 E3 G3 C#4',
  'F2 A2 D3 A3 D4', 'F2 Ab2 D3 F3 B3', 'E2 G2 C3 G3 C4', 'E2 F2 A2 C3 F3',
  'D2 F2 A2 C3 F3', 'G1 D2 G2 B2 F3', 'C2 E2 G2 C3 E3',
].map(bar => bar.split(' ').map(n => { const m = n.match(/^([A-G])(#|b)?(-?\d)$/); return 440 * Math.pow(2, ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12 * (Number(m[3]) + 1) - 69) / 12); }));
const SIXTEENTH = 0.22;
const syn = { step: 0, next: 0, timer: null, out: null };
function resetBgmFile() { if (bgmAudio) { bgmAudio.pause(); bgmAudio = null; } }
function synNote(freq, t) {
  const o1 = actx.createOscillator(), o2 = actx.createOscillator(), g = actx.createGain();
  o1.type = 'triangle'; o2.type = 'sine'; o1.frequency.value = freq; o2.frequency.value = freq * 2;
  const g2 = actx.createGain(); g2.gain.value = 0.25;
  o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(syn.out);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
  o1.start(t); o2.start(t); o1.stop(t + 1.9); o2.stop(t + 1.9);
}
function synSchedule() {
  while (syn.next < actx.currentTime + 0.3) {
    const bar = PRELUDE[Math.floor(syn.step / 16) % PRELUDE.length];
    const idx = [0, 1, 2, 3, 4, 2, 3, 4][syn.step % 8];
    synNote(bar[idx], syn.next);
    syn.next += SIXTEENTH; syn.step++;
  }
}
function startBgm() {
  if (!bgmOn || bgmPlaying) return;
  const m = media.bgm;
  if (m && m.kind === 'audio') {
    if (!bgmAudio) { bgmAudio = new Audio(m.url); bgmAudio.loop = true; }
    bgmAudio.volume = BGM_VOL; bgmAudio.play().catch(() => {}); // 지난번 멈춘 곳부터 이어서
    bgmPlaying = true; return;
  }
  if (!actx) return;
  if (!syn.out) { const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600; syn.out = actx.createGain(); syn.out.connect(lp); lp.connect(actx.destination); }
  syn.out.gain.cancelScheduledValues(actx.currentTime);
  syn.out.gain.setValueAtTime(0.0001, actx.currentTime); syn.out.gain.exponentialRampToValueAtTime(SYN_VOL, actx.currentTime + 0.8);
  syn.next = actx.currentTime + 0.05;
  synSchedule(); syn.timer = setInterval(synSchedule, 80);
  bgmPlaying = true;
}
function stopBgm(ms = 900) {
  if (!bgmPlaying) return;
  bgmPlaying = false;
  if (bgmAudio && !bgmAudio.paused) { const a = bgmAudio; const v0 = a.volume, t0 = performance.now(); const step = () => { const k = (performance.now() - t0) / ms; if (k >= 1 || bgmPlaying) { if (!bgmPlaying) a.pause(); return; } a.volume = Math.max(0, v0 * (1 - k)); requestAnimationFrame(step); }; step(); }
  if (syn.timer) {
    clearInterval(syn.timer); syn.timer = null;
    const t = actx.currentTime; syn.out.gain.cancelScheduledValues(t); syn.out.gain.setValueAtTime(syn.out.gain.value || SYN_VOL, t); syn.out.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  }
}
function toggleBgm() {
  bgmOn = !bgmOn;
  $('bgmBtn').textContent = bgmOn ? '🎻 인물 퀴즈 배경음악 끄기 (B)' : '🎻 인물 퀴즈 배경음악 켜기 (B)';
  toast(bgmOn ? '인물 퀴즈 배경음악 켜짐' : '인물 퀴즈 배경음악 꺼짐');
  if (!bgmOn) stopBgm(400);
  else if (st && st.phase === 'question' && st.question && st.question.type === 'person') startBgm();
}

// ---------------- 그리기 ----------------
function render() {
  if (!st) return;
  $('pc').textContent = `참가 ${st.onlineCount}/${st.playerCount}명`;
  $('prog').textContent = st.qIndex >= 0 && st.phase !== 'lobby' && st.phase !== 'final' ? `Q${st.qIndex + 1} / ${st.total}` : '';
  $('nextBtn').textContent = { lobby: '게임 시작 ▶', ready: '문제 시작 ▶', question: '바로 마감 ■', reveal: '순위 보기 ▶', ranking: st.qIndex + 1 >= st.total ? (st.hiddenEnabled ? '❓ 다음 ▶' : '최종 결과 ▶') : '다음 문제 ▶', hiddenIntro: '배팅 시작 ▶', hiddenBet: '배팅 마감 · 사다리 타기 ▶', hiddenPlay: '결과 바로 보기 ▶', hiddenResult: '최종 결과 ▶', final: '발표 ▶' }[st.phase] || '다음 ▶';
  if (st.phase.startsWith('hidden')) $('prog').textContent = '❓ 히든 게임';

  const key = st.phase + '|' + st.qIndex;
  const changed = key !== sceneKey;
  if (changed) { sceneKey = key; cancelAnimationFrame(raf); if (stopLadder) { stopLadder(); stopLadder = null; } }
  if (changed && !(st.phase === 'question' && st.question && st.question.type === 'person')) stopBgm();

  if (st.phase === 'lobby') return renderLobby();
  if (st.phase === 'ready') return changed && renderReady();
  if (st.phase === 'question') { if (changed) renderQuestion(); else updateAnswered(); return; }
  if (st.phase === 'reveal') { if (changed) renderReveal(); return; }
  if (st.phase === 'ranking') { if (changed) renderRanking(); return; }
  if (st.phase === 'hiddenIntro') { if (changed) renderHiddenIntro(); return; }
  if (st.phase === 'hiddenBet') { renderHiddenBet(changed); return; }
  if (st.phase === 'hiddenPlay') { if (changed) renderHiddenPlay(); return; }
  if (st.phase === 'hiddenResult') { if (changed) renderHiddenResult(); return; }
  if (st.phase === 'final') { if (changed) { finalStep = 0; renderFinal.lastStep = 0; stopAllAudio(); } renderFinal(); }
}

function quizName() {
  const t = new Set(QS.map(q => q.type));
  return t.has('song') && t.has('person') ? '노래 & 인물' : t.has('person') ? '인물' : '노래';
}

function mediaGrid() {
  if (!QS.length) return '';
  const ok = QS.filter(q => media[q.media]).length;
  return `<div class="media" id="dropzone">
    <div class="row"><b>🎵 음원 · 👤 사진</b><span style="color:var(--mute)">${ok}/${QS.length}개 준비됨 · 파일 이름에 번호만 있으면 돼요 (예: q01.mp3, 2.jpg)</span>
      <button class="tbtn" id="pick">파일 선택</button></div>
    <div class="grid">${QS.map((q, i) => { const sh = shortSongs().find(x => x.i === i); return `<div class="cell ${media[q.media] ? (sh ? 'short' : 'ok') : ''}" title="${esc(q.title)}${sh ? ` · ${fmt(sh.sec)}초짜리 음원` : ''}">${TYPE[q.type]?.icon || ''}${i + 1}</div>`; }).join('')}</div>
    ${shortSongs().length ? `<div class="mwarn">⚠️ 10초보다 짧은 음원: ${shortSongs().map(x => `Q${x.i + 1}(${fmt(x.sec)}초)`).join(', ')} — 문제 중에는 반복 재생돼요. 10초 넘게 자른 파일로 바꾸는 걸 권해요.</div>` : ''}
    <div class="mbgm">🎻 인물 퀴즈 배경음악: ${media.bgm ? `<b>${esc(media.bgm.name)}</b>` : '바흐 「전주곡 C장조」 자동 연주 <span style="opacity:.7">(bgm.mp3 파일을 불러오면 그 곡으로 바뀌어요)</span>'}</div>
  </div>`;
}

function renderLobby() {
  stopAllAudio();
  const joinUrl = location.origin + '/play';
  const players = st.players;
  const prev = $('chips') ? $('chips').dataset.n : null;
  if (!$('lobbyRoot')) {
    screen.innerHTML = `<div class="lobby" id="lobbyRoot">
      <div class="qrbox"><div class="lead">📱 QR을 찍고 입장!</div><img src="/qr?url=${encodeURIComponent(joinUrl)}" alt="QR"><div class="url">${esc(joinUrl.replace(/^https?:\/\//, ''))}</div></div>
      <div class="lobby-right">
        <div class="big-title">${quizName()} <em>스피드 퀴즈</em></div>
        <div class="rules"><span class="rule">👤 개인전</span><span class="rule">🎯 ${QS.length}문제</span><span class="rule">⏱ 문제당 10초</span><span class="rule">✅ 정답 ${st.settings.correctPoints}점</span><span class="rule">⚡ 남은 1초당 +${st.settings.pointsPerSecond}점</span><span class="rule">🏆 만점 ${fmt((st.settings.correctPoints + st.settings.pointsPerSecond * st.settings.seconds) * QS.length)}점</span><span class="rule">💡 ${st.settings.hintAtSecond}초에 힌트</span></div>
        <div class="count" id="cnt"></div>
        <div class="chips" id="chips"></div>
        <div id="mediaBox"></div>
      </div></div>`;
  }
  $('cnt').innerHTML = `현재 <b>${players.length}</b>명 입장`;
  const chips = $('chips');
  const have = new Set([...chips.children].map(c => c.dataset.id));
  const want = new Set(players.map(p => p.id));
  [...chips.children].forEach(c => { if (!want.has(c.dataset.id)) c.remove(); });
  players.slice().reverse().forEach(p => {
    let c = chips.querySelector(`[data-id="${p.id}"]`);
    if (!c) { c = document.createElement('span'); c.className = 'chip'; c.dataset.id = p.id; chips.prepend(c); if (prev !== null) beep(880, 0.12, 0.08); }
    c.textContent = p.name; c.classList.toggle('off', !p.online);
  });
  chips.dataset.n = players.length;
  $('mediaBox').innerHTML = mediaGrid();
  bindDrop();
}

function bindDrop() {
  const dz = $('dropzone'); if (!dz) return;
  $('pick').onclick = () => $('fileIn').click();
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('drag'); };
  dz.ondragleave = () => dz.classList.remove('drag');
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove('drag'); addFiles([...e.dataTransfer.files]); };
}
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]); });

function renderReady() {
  stopAllAudio();
  const q = st.question; const T = TYPE[q.type];
  const m = media[q.media];
  if (q.type === 'person') getImage(q); else getAudio(q);
  const warn = !m ? `<div class="warn">⚠️ ${q.type === 'song' ? '음원' : '사진'} 파일(${esc(q.media)})이 아직 없어요 — 메뉴 › 음원·사진 불러오기</div>` : '';
  screen.innerHTML = `<div class="ready"><div class="qn">Q${st.qIndex + 1} / ${st.total}</div><div class="icon">${T.icon}</div>
    <div class="label">${T.label}</div>
    <div class="press">${q.type === 'song' ? '노래를 듣고 제목을 맞혀보세요' : '2초마다 한 칸씩 열리는 사진, 누구일까요?'}</div>
    <div class="press">Space 또는 ▶ 를 누르면 시작해요</div>${warn}</div>`;
  beep(660, 0.15, 0.1);
}

function optsHTML(q, cls, counts) {
  const total = counts ? counts.reduce((a, b) => a + b, 0) : 0;
  return `<div class="opts ${cls}">${q.options.map((t, i) => {
    const L = LET[i];
    const n = counts ? counts[i] : null;
    return `<div class="opt ${L} ${q.answer === L && cls === 'reveal' ? 'right' : ''}">
      ${counts ? `<div class="bar" data-w="${total ? (n / total * 100) : 0}"></div>` : ''}
      <span class="L">${L}</span><span class="txt">${esc(t)}</span>${counts ? `<span class="n">${n}명</span>` : ''}</div>`;
  }).join('')}</div>`;
}

function ringSVG() {
  return `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" stroke="#352e6b" stroke-width="10" fill="none"/>
    <circle id="ringArc" cx="50" cy="50" r="44" stroke="#ffd24a" stroke-width="10" fill="none" stroke-linecap="round" stroke-dasharray="276.5" stroke-dashoffset="0"/></svg>`;
}

function renderQuestion() {
  const q = st.question; const T = TYPE[q.type]; const S = st.settings;
  const totalMs = S.seconds * 1000;
  endAt = performance.now() + st.remainingMs;
  lastBeep = -1;
  let stage;
  if (q.type === 'person') {
    stage = media[q.media] && media[q.media].kind === 'image'
      ? `<div class="cvbox"><canvas id="cv"></canvas></div><div class="hint" id="hint"><b>💡 힌트</b>${esc(q.hint || '')}</div>`
      : `<div class="missing">사진 파일(${esc(q.media)})이 없어요<br>힌트: ${esc(q.hint || '')}</div><div class="hint" id="hint"><b>💡 힌트</b>${esc(q.hint || '')}</div>`;
  } else {
    stage = `<div class="songnote">${media[q.media] ? '🎧 노래를 잘 들어보세요!' : `⚠️ 음원 파일(${esc(q.media)})이 없어요`}</div>
      <div class="clefwrap"><div class="clef">🎼</div>
      <div class="eq" id="eq">${Array.from({ length: 14 }, (_, i) => `<i style="animation-delay:${(i * 0.13) % 0.9}s"></i>`).join('')}</div></div>
      ${q.hint ? `<div class="hint" id="hint"><b>💡 힌트</b>${esc(q.hint)}</div>` : ''}`;
  }
  screen.innerHTML = `
    <div class="qbar"><div class="ring" id="ring">${ringSVG()}<span id="rnum">${S.seconds}</span></div>
      <div><div class="qn">Q${st.qIndex + 1}</div><div class="type">${T.icon} ${T.label}</div></div>
      <div class="answered" id="answered"></div></div>
    <div class="stage" id="stage">${stage}</div>
    ${optsHTML(q, '')}`;
  updateAnswered();

  // 재생
  if (q.type === 'song') {
    const a = getAudio(q);
    if (a) { a.pause(); a.volume = 1; a.loop = durations[q.media] != null && durations[q.media] - (q.start || 0) < S.seconds - 0.3; try { a.currentTime = q.start || 0; } catch (e) {} const elapsed = (totalMs - st.remainingMs) / 1000; if (elapsed > 0.3) try { a.currentTime = (q.start || 0) + elapsed; } catch (e) {} a.play().catch(() => toast('소리가 안 나면 화면을 한 번 클릭한 뒤 다시 시도해 주세요')); }
  }
  const im = q.type === 'person' ? getImage(q) : null;
  const cv = $('cv');
  if (q.type === 'person') startBgm();
  beep(988, 0.12, 0.12, 'square');

  const loop = () => {
    const left = Math.max(0, endAt - performance.now());
    const t = 1 - left / totalMs;
    const arc = $('ringArc'); if (!arc) return;
    arc.setAttribute('stroke-dashoffset', String(276.5 * t));
    const sec = Math.ceil(left / 1000);
    $('rnum').textContent = sec;
    $('ring').classList.toggle('hurry', sec <= 3 && left > 0);
    if (sec !== lastBeep && sec <= 3 && sec > 0) { beep(1200, 0.08, 0.12, 'square'); }
    lastBeep = sec;
    if (cv && im) drawTiles(cv, im, (totalMs - left) / 1000, st.tileOrder, S.tileGrid || 3, S.tileEverySec || 2, false);
    const hint = $('hint'); if (hint && (S.seconds - left / 1000) >= S.hintAtSecond) hint.classList.add('show');
    if (left <= 0) {
      if (q.type === 'song' && audio && audioKey === q.media) { audio.pause(); audio.loop = false; }
      if (q.type === 'person') stopBgm(1200);
      const eq = $('eq'); if (eq) eq.classList.add('stop');
      beep(220, 0.5, 0.15, 'sawtooth');
      return;
    }
    raf = requestAnimationFrame(loop);
  };
  if (im && !im.complete) im.onload = () => {};
  raf = requestAnimationFrame(loop);
}

function updateAnswered() {
  const el = $('answered'); if (!el) return;
  el.innerHTML = `제출 <b>${st.answered}</b> / ${st.onlineCount}명`;
}

function ansHTML(q) {
  const parts = String(q.title || '').split(' - ');
  if (q.type === 'song' && parts.length > 1) return `<div class="artist">${esc(parts[0])}</div><div class="ans">${q.answer}. ${esc(parts.slice(1).join(' - '))}</div>`;
  return `<div class="ans">${q.answer}. ${esc(q.title)}</div>`;
}

function renderReveal() {
  const q = st.question; const r = st.lastRound || { counts: [0, 0, 0, 0], fastest: [], correctCount: 0 };
  const T = TYPE[q.type];
  const total = r.counts.reduce((a, b) => a + b, 0);
  let visual = '';
  if (q.type === 'person' && media[q.media] && media[q.media].kind === 'image') visual = `<img src="${media[q.media].url}" alt="">`;
  if (q.type === 'song') {
    const rm = q.revealMedia && media[q.revealMedia];
    if (rm && rm.kind === 'audio') {
      // 정답 공개용 음원이 따로 있으면 그걸 처음부터 재생
      if (audio) audio.pause();
      if (revealAudio) revealAudio.pause();
      revealAudio = new Audio(rm.url); revealAudio.volume = 1; revealAudio.play().catch(() => {});
    } else {
      const a = getAudio(q);
      if (a) { a.loop = false; a.volume = 1; if (a.ended) a.currentTime = q.start || 0; a.play().catch(() => {}); } // 없으면 문제 음원을 이어서 재생
    }
    visual = `<div class="eq" style="height:calc(var(--u)*10)">${Array.from({ length: 10 }, (_, i) => `<i style="animation-delay:${(i * 0.17) % 0.9}s"></i>`).join('')}</div>`;
  }
  screen.innerHTML = `
    <div class="qbar"><div><div class="qn">Q${st.qIndex + 1} 정답 공개</div><div class="type">${T.icon} ${T.label}</div></div>
      <div class="answered">정답률 <b>${total ? Math.round(r.correctCount / Math.max(1, st.playerCount) * 100) : 0}%</b> (${r.correctCount}/${st.playerCount}명)</div></div>
    <div class="reveal-wrap">
      <div class="answer-card"><div class="lab">정답은…</div>${visual}${ansHTML(q)}</div>
      <div class="side"><h3>⚡ 가장 빨리 맞힌 사람</h3>
        ${r.fastest.length ? r.fastest.map((f, i) => `<div class="fast"><span class="no">${i + 1}</span><span>${esc(f.name)}</span><span class="t">${fmt(f.elapsed)}초 · +${fmt(f.points)}</span></div>`).join('')
          : `<div class="rate">이번 문제는 정답자가 없어요 😅</div>`}
      </div>
    </div>
    ${optsHTML(q, 'reveal', r.counts)}`;
  requestAnimationFrame(() => document.querySelectorAll('.opt .bar').forEach(b => b.style.width = b.dataset.w + '%'));
  fanfare();
}

function renderRanking() {
  stopAllAudio();
  const top = st.players.slice(0, 10);
  const last = st.qIndex + 1 >= st.total;
  screen.innerHTML = `<div class="board"><h2>🏆 현재 순위 <span style="color:var(--mute);font-size:.55em">Q${st.qIndex + 1} / ${st.total} 후</span></h2>
    ${top.map((p, i) => {
      let mv = '<span class="mv same">–</span>';
      if (p.prevRank) { const d = p.prevRank - p.rank; if (d > 0) mv = `<span class="mv up">▲${d}</span>`; else if (d < 0) mv = `<span class="mv down">▼${-d}</span>`; }
      else mv = '<span class="mv up">NEW</span>';
      return `<div class="brow" style="animation-delay:${i * 0.06}s"><span class="rk">${p.rank}위</span>${mv}<span>${esc(p.name)}</span><span class="sc">${fmt(p.score)}점</span></div>`;
    }).join('') || '<div class="brow">참가자가 없어요</div>'}
    <div style="text-align:center;color:var(--mute);font-weight:700;margin-top:6px">${last ? 'Space를 누르면 최종 결과로!' : 'Space를 누르면 다음 문제'}</div></div>`;
}

function renderFinal() {
  const P = st.players;
  const pod = (n) => { const p = P.filter(x => x.rank === n); return p.length ? p : null; };
  const names = (arr) => arr ? arr.map(p => esc(p.name)).join(', ') : '-';
  const pts = (arr) => arr ? fmt(arr[0].score) + '점' : '';
  const [p1, p2, p3] = [pod(1), pod(2), pod(3)];
  if (!$('finalRoot')) {
    screen.innerHTML = `<div id="finalRoot" style="flex:1;display:flex;flex-direction:column">
      <div class="final-title">🎉 최종 결과</div>
      <div class="podium">
        <div class="pod p2" id="pod2"><div class="who">${names(p2)}</div><div class="pts">${pts(p2)}</div><div class="block">2</div></div>
        <div class="pod p1" id="pod1"><div class="who">${names(p1)}</div><div class="pts">${pts(p1)}</div><div class="block">1</div></div>
        <div class="pod p3" id="pod3"><div class="who">${names(p3)}</div><div class="pts">${pts(p3)}</div><div class="block">3</div></div>
      </div>
      <div id="restList" class="hidden" style="text-align:center;color:var(--mute);font-weight:700;font-size:calc(var(--u)*1.7);line-height:1.8"></div>
      <div id="finalTip" style="text-align:center;color:var(--mute);font-weight:700">Space를 누를 때마다 3위 → 2위 → 1위 순서로 발표돼요</div></div>`;
  }
  if (finalStep >= 1) { $('pod3').classList.add('show'); }
  if (finalStep >= 2) { $('pod2').classList.add('show'); }
  if (finalStep >= 3) { $('pod1').classList.add('show'); $('finalTip').classList.add('hidden'); }
  if (renderFinal.lastStep !== finalStep) {
    if (finalStep === 1 || finalStep === 2) beep(660, 0.3, 0.15, 'triangle');
    if (finalStep === 3) { fanfare(); confetti(); }
    renderFinal.lastStep = finalStep;
  }
  if (finalStep >= 4) {
    const rest = P.filter(p => p.rank > 3).map(p => `${p.rank}위 ${esc(p.name)} (${fmt(p.score)})`);
    const el = $('restList'); el.classList.remove('hidden'); el.innerHTML = rest.join(' · ') || '';
  }
}

// ---------------- 히든 게임: 사다리 타기 ----------------
let stopLadder = null;
const LCOL = ['#e5484d', '#3e63dd', '#f5a524', '#30a46c'];
function renderHiddenIntro() {
  stopAllAudio();
  screen.innerHTML = `<div class="hid-intro">
    <div class="hid-q" id="hidQ">❓</div>
    <div class="hid-title hidden" id="hidTitle">🪜 히든 게임 · <em>사다리 타기</em></div>
    <div class="hid-rules hidden" id="hidRules">
      ${st.hidden && st.hidden.bonus ? `<div class="bonus">🎁 모두에게 배팅 자금 <b>+${fmt(st.hidden.bonus)}점</b> 지급!</div>` : ''}
      <div>① 1~4번 줄 중 하나를 고르고, <b>내 점수의 0~100%(올인)</b>를 걸어요</div>
      <div>② 가로줄은 배팅이 끝난 뒤 공개! 결과는 완전히 운이에요</div>
      <div class="pz"><span class="win">1등 +100%</span><span class="win">2등 +50%</span><span class="lose">3등 −50%</span><span class="lose">4등 −100%</span></div>
      <div class="sub">0%를 걸면 점수 변동 없음 · Space를 누르면 배팅 시작</div>
    </div></div>`;
  beep(220, 0.6, 0.12, 'sawtooth');
  setTimeout(() => { const q = $('hidQ'); if (!q) return; q.classList.add('spin'); beep(440, 0.15, 0.12, 'square'); setTimeout(() => beep(660, 0.15, 0.12, 'square'), 150); }, 900);
  setTimeout(() => { if (!$('hidTitle')) return; $('hidQ').textContent = '🪜'; $('hidTitle').classList.remove('hidden'); $('hidRules').classList.remove('hidden'); fanfare(); confetti(); }, 1700);
}
function renderHiddenBet(changed) {
  const h = st.hidden || { lineCounts: [0, 0, 0, 0], lineNames: [[], [], [], []], betCount: 0 };
  if (changed || !$('hidBet')) {
    screen.innerHTML = `<div class="hid-wrap" id="hidBet">
      <div class="hid-left"><div class="hid-head">🪜 폰에서 줄을 고르고 점수를 걸어 주세요</div><div class="ladder-box" id="lbox"></div></div>
      <div class="side hid-side"><h3>💰 배팅 현황</h3><div id="betInfo"></div></div></div>`;
    drawLadder($('lbox'), null, { hideRungs: true, prizes: h.prizes });
    beep(660, 0.15, 0.1);
  }
  $('betInfo').innerHTML = `<div class="rate">배팅한 사람 <b style="color:#fff">${h.betCount}</b> / ${st.onlineCount}명</div>` +
    h.lineCounts.map((n, i) => `<div class="lrow"><span class="dot" style="background:${LCOL[i]}">${i + 1}</span><span class="nm">${h.lineNames[i].map(esc).join(', ') || '<span style="opacity:.5">-</span>'}</span><b>${n}명</b></div>`).join('');
}
function renderHiddenPlay() {
  const h = st.hidden;
  screen.innerHTML = `<div class="hid-wrap">
    <div class="hid-left"><div class="hid-head" id="lmsg">🪜 사다리 출발!</div><div class="ladder-box" id="lbox"></div></div>
    <div class="side hid-side"><h3>💰 줄별 배팅</h3>${h.lineCounts.map((n, i) => `<div class="lrow"><span class="dot" style="background:${LCOL[i]}">${i + 1}</span><span class="nm">${h.lineNames[i].map(esc).join(', ') || '<span style="opacity:.5">-</span>'}</span><b>${n}명</b></div>`).join('')}</div></div>`;
  let tickT = null;
  const L = h.ladder;
  stopLadder = drawLadder($('lbox'), L, { prizes: h.prizes, elapsedMs: h.elapsedMs, onArrive: (i, pr) => {
    const m = $('lmsg'); if (m) m.innerHTML = `<span style="color:${LCOL[i]}">${i + 1}번 줄</span> → <b>${pr.place}등 ${pr.label}</b> ${pr.rate > 0 ? '🎉' : '😱'}`;
    if (pr.rate > 0) fanfare(); else { beep(330, 0.25, 0.15, 'sawtooth'); setTimeout(() => beep(220, 0.45, 0.15, 'sawtooth'), 220); }
  } });
  // 타고 내려가는 동안 똑딱 소리
  const t0 = performance.now() - (h.elapsedMs || 0), total = L.cols * (L.lineMs + L.gapMs);
  tickT = setInterval(() => { if (st.phase !== 'hiddenPlay' || performance.now() - t0 > total) { clearInterval(tickT); return; } const t = (performance.now() - t0) % (L.lineMs + L.gapMs); if (t < L.lineMs) beep(1400, 0.03, 0.05, 'square'); }, 180);
}
function renderHiddenResult() {
  const R = (st.hidden && st.hidden.results) || [];
  const bet = R.filter(r => r.bet > 0);
  const row = (r) => `<div class="hres ${r.gain > 0 ? 'up' : 'down'}"><span class="dot" style="background:${LCOL[r.line]}">${r.line + 1}</span><span class="nm">${esc(r.name)}</span><span class="d">${r.pct}% · ${r.place}등 ${r.label}</span><b>${r.gain > 0 ? '+' : ''}${fmt(r.gain)}</b></div>`;
  screen.innerHTML = `<div class="board"><h2>🪜 히든 게임 결과</h2>
    ${bet.length ? `<div class="hres-grid">${bet.map(row).join('')}</div>` : '<div class="brow">배팅한 사람이 없어요</div>'}
    <div style="text-align:center;color:var(--mute);font-weight:700;margin-top:6px">${R.length - bet.length ? `배팅 안 한 ${R.length - bet.length}명은 점수 그대로 · ` : ''}Space를 누르면 최종 결과 발표!</div></div>`;
  fanfare();
}

function confetti() {
  const box = document.createElement('div'); box.className = 'confetti'; document.body.appendChild(box);
  const colors = ['#e5484d', '#3e63dd', '#f5a524', '#30a46c', '#ffd24a', '#fff'];
  for (let i = 0; i < 160; i++) {
    const c = document.createElement('i'); c.style.left = Math.random() * 100 + 'vw'; c.style.background = colors[i % colors.length];
    c.style.animationDuration = (2.5 + Math.random() * 2.5) + 's'; c.style.animationDelay = (Math.random() * 1.5) + 's'; box.appendChild(c);
  }
  setTimeout(() => box.remove(), 7000);
}
window.addEventListener('resize', () => { if (st && (st.phase === 'lobby' || st.phase === 'ranking')) { sceneKey = ''; render(); } });
