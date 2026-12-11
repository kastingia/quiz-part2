// 사진을 N×N 칸으로 가려 두고, 정해진 순서대로 일정 시간마다 한 칸씩 여는 그리기 함수 (진행 화면·폰 공용)
function drawTiles(cv, im, elapsedSec, order, grid, everySec, full) {
  if (!im || !im.complete || !im.naturalWidth) return;
  const box = cv.parentElement.getBoundingClientRect();
  const ar = im.naturalWidth / im.naturalHeight;
  let H = Math.floor(box.height), W = Math.floor(H * ar);
  if (W > box.width) { W = Math.floor(box.width); H = Math.floor(W / ar); }
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px';
  }
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(im, 0, 0, cv.width, cv.height);
  if (full) return;
  const n = grid * grid;
  const tw = cv.width / grid, th = cv.height / grid;
  const rank = new Array(n).fill(n); // 몇 번째로 열리는 칸인지
  (order && order.length === n ? order : [...Array(n).keys()]).forEach((cell, k) => { rank[cell] = k; });
  for (let i = 0; i < n; i++) {
    const openAt = rank[i] * everySec;               // 0초에 첫 칸, 이후 everySec초마다 한 칸
    const a = Math.max(0, Math.min(1, 1 - (elapsedSec - openAt) / 0.35)); // 열릴 때 0.35초 동안 사라짐
    if (a <= 0) continue;
    const x = (i % grid) * tw, y = Math.floor(i / grid) * th;
    ctx.globalAlpha = a;
    const g = ctx.createLinearGradient(x, y, x + tw, y + th);
    g.addColorStop(0, '#3a2f7a'); g.addColorStop(1, '#241e4d');
    ctx.fillStyle = g; ctx.fillRect(x, y, tw, th);
    ctx.fillStyle = 'rgba(255,210,74,.9)';
    ctx.font = `900 ${Math.round(Math.min(tw, th) * 0.42)}px Pretendard, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', x + tw / 2, y + th / 2 + Math.min(tw, th) * 0.03);
    ctx.globalAlpha = 1;
  }
  // 칸 구분선
  ctx.strokeStyle = 'rgba(20,17,43,.9)'; ctx.lineWidth = Math.max(2, 3 * dpr);
  ctx.beginPath();
  for (let k = 1; k < grid; k++) { ctx.moveTo(k * tw, 0); ctx.lineTo(k * tw, cv.height); ctx.moveTo(0, k * th); ctx.lineTo(cv.width, k * th); }
  ctx.stroke();
}
