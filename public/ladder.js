// 히든 게임 사다리 그리기 (진행 화면·폰 공용)
// ladder: { cols, rows, rungs:[[row, col]], map:[도착 칸], prizes:[아래 칸별 상금 번호], lineMs, gapMs }
// opts: { prizes: PRIZES, elapsedMs, mine: 내 줄 번호, hideRungs, compact, onArrive(line, prize) }
const LADDER_COLORS = ['#e5484d', '#3e63dd', '#f5a524', '#30a46c'];

function ladderGeom(cols, rows, compact) {
  const W = compact ? 400 : 800, H = compact ? 420 : 440;
  const padX = W / (cols * 2), top = compact ? 56 : 62, bottom = H - (compact ? 70 : 72);
  const xs = [...Array(cols)].map((_, i) => padX + i * ((W - padX * 2) / (cols - 1)));
  const ry = (r) => top + (r + 0.5) * ((bottom - top) / rows);
  return { W, H, xs, top, bottom, ry };
}

function ladderPath(L, start, g) {
  let c = start;
  const pts = [[g.xs[c], g.top]];
  for (let r = 0; r < L.rows; r++) {
    let to = null;
    if (L.rungs.some(x => x[0] === r && x[1] === c)) to = c + 1;
    else if (L.rungs.some(x => x[0] === r && x[1] === c - 1)) to = c - 1;
    if (to != null) { pts.push([g.xs[c], g.ry(r)], [g.xs[to], g.ry(r)]); c = to; }
  }
  pts.push([g.xs[c], g.bottom]);
  return { d: 'M' + pts.map(p => p.join(',')).join(' L'), end: c };
}

// 화면에 사다리를 그리고 애니메이션을 돌림. 멈출 때 쓰는 함수를 돌려줌
function drawLadder(box, L, opts) {
  opts = opts || {};
  const cols = L ? L.cols : 4, rows = L ? L.rows : 10;
  const g = ladderGeom(cols, rows, opts.compact);
  const P = opts.prizes || [];
  const fs = opts.compact ? 22 : 26;
  let svg = `<svg viewBox="0 0 ${g.W} ${g.H}" class="ladder-svg" preserveAspectRatio="xMidYMid meet">`;
  // 위 번호
  g.xs.forEach((x, i) => {
    const mine = opts.mine === i;
    svg += `<g><circle cx="${x}" cy="${g.top - 30}" r="${fs * 0.95}" fill="${LADDER_COLORS[i]}" ${mine ? 'stroke="#fff" stroke-width="5"' : ''}/>
      <text x="${x}" y="${g.top - 30}" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="900" fill="#fff">${i + 1}</text></g>`;
  });
  // 세로줄
  g.xs.forEach((x) => { svg += `<line x1="${x}" y1="${g.top}" x2="${x}" y2="${g.bottom}" stroke="#5a5296" stroke-width="7" stroke-linecap="round"/>`; });
  // 가로줄 (배팅 중에는 가림)
  if (L && !opts.hideRungs) L.rungs.forEach(([r, c]) => { svg += `<line x1="${g.xs[c]}" y1="${g.ry(r)}" x2="${g.xs[c + 1]}" y2="${g.ry(r)}" stroke="#5a5296" stroke-width="7" stroke-linecap="round"/>`; });
  if (opts.hideRungs) svg += `<rect x="${g.xs[0] - 20}" y="${g.top + 14}" width="${g.xs[cols - 1] - g.xs[0] + 40}" height="${g.bottom - g.top - 28}" rx="18" fill="#241e4d" stroke="#ffd24a" stroke-width="3" stroke-dasharray="10 8"/>
    <text x="${g.W / 2}" y="${(g.top + g.bottom) / 2}" text-anchor="middle" dominant-baseline="central" font-size="${opts.compact ? 64 : 90}">❓</text>`;
  // 타고 내려가는 선
  const paths = L && !opts.hideRungs ? [...Array(cols)].map((_, i) => ladderPath(L, i, g)) : [];
  paths.forEach((p, i) => {
    const w = opts.mine == null ? 11 : (opts.mine === i ? 14 : 8);
    svg += `<path id="lp${i}" d="${p.d}" fill="none" stroke="${LADDER_COLORS[i]}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" opacity="${opts.mine == null || opts.mine === i ? 1 : 0.75}"/>`;
  });
  // 아래 상금 칸
  g.xs.forEach((x, j) => {
    const bw = opts.compact ? 84 : 150, bh = opts.compact ? 52 : 56;
    svg += `<g id="lb${j}"><rect x="${x - bw / 2}" y="${g.bottom + 10}" width="${bw}" height="${bh}" rx="12" fill="#241e4d" stroke="#352e6b" stroke-width="2"/>
      <text x="${x}" y="${g.bottom + 10 + bh / 2}" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="900" fill="#a9a3d6">?</text></g>`;
  });
  svg += `</svg>`;
  box.innerHTML = svg;
  if (!L || opts.hideRungs) return () => {};

  const els = paths.map((_, i) => box.querySelector('#lp' + i));
  const lens = els.map(el => el.getTotalLength());
  els.forEach((el, i) => { el.style.strokeDasharray = lens[i]; el.style.strokeDashoffset = lens[i]; });
  const arrived = new Set();
  const t0 = performance.now() - (opts.elapsedMs || 0);
  let raf = 0;
  const showPrize = (i) => {
    const j = paths[i].end, pr = P[L.prizes[j]] || { label: '?', place: 0 };
    const bw = opts.compact ? 84 : 150, bh = opts.compact ? 52 : 56, x = g.xs[j];
    const fill = pr.rate > 0 ? '#1f6f4a' : '#5b2330';
    const gEl = box.querySelector('#lb' + j);
    gEl.innerHTML = `<rect x="${x - bw / 2}" y="${g.bottom + 10}" width="${bw}" height="${bh}" rx="12" fill="${fill}" stroke="${LADDER_COLORS[i]}" stroke-width="5"/>
      <text x="${x}" y="${g.bottom + 10 + bh / 2}" text-anchor="middle" dominant-baseline="central" font-size="${opts.compact ? 19 : 26}" font-weight="900" fill="#fff">${opts.compact ? pr.label : pr.place + '등 ' + pr.label}</text>`;
    gEl.classList.add('ladder-pop');
  };
  const tick = () => {
    const t = performance.now() - t0;
    let done = true;
    for (let i = 0; i < cols; i++) {
      const s = i * (L.lineMs + L.gapMs);
      const k = Math.max(0, Math.min(1, (t - s) / L.lineMs));
      els[i].style.strokeDashoffset = lens[i] * (1 - k);
      if (k >= 1 && !arrived.has(i)) {
        arrived.add(i); showPrize(i);
        if (opts.onArrive && t - s - L.lineMs < 1500) opts.onArrive(i, P[L.prizes[paths[i].end]]);
      }
      if (k < 1) done = false;
    }
    if (!done) raf = requestAnimationFrame(tick);
  };
  tick();
  return () => cancelAnimationFrame(raf);
}
