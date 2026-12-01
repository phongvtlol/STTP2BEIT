import * as THREE from 'three';
import {OrbitControls} from './vendor/OrbitControls.js';

// ------------------------------------------------------------------ config
const STAGES = {
  tray_support: ['fabricated', 'installed', 'full_welded'],
  support: ['fabricated', 'installed', 'full_welded'],
  equipment: ['installed'],
  tray: ['installed'],
  mct: ['installed'],
};
const ALL_STAGES = ['fabricated', 'installed', 'full_welded'];
const LABELS = {fabricated: 'Đã chế tạo', installed: 'Đã lắp đặt', full_welded: 'Đã hàn full', blocked: 'Bị vướng'};
const STAGE_FILTERS = {all: 'Tất cả các mốc', pending_fabricated: 'Chưa chế tạo', pending_installed: 'Chưa lắp đặt', pending_full_welded: 'Chưa hàn full', blocked: 'Bị vướng'};
const STATUS = {none: 'Chưa làm', fabricated: 'Đã chế tạo', installed: 'Đã lắp đặt', complete: 'Hoàn thành', blocked: 'Bị vướng'};
const COLOR = {none: 0xcbd0d5, fabricated: 0xfacc15, installed: 0x3b82f6, complete: 0x22c55e, blocked: 0xef4444, selected: 0xffffff};
const BG_COLOR = {structure: 0x728899, piping: 0x7891a3, other: 0x8a7f99};
const STORE_KEY = 'stt2b-progress-v1';
const PAGE = 50;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const fmt = n => new Intl.NumberFormat('vi-VN', {maximumFractionDigits: 1}).format(n);

let meta = null, items = [], byId = new Map(), progress = {}, selected = null, isolate = false, page = 0, activeDeck = 'all';
const eitMeshes = [], bgMeshes = [];

// ------------------------------------------------------------------ progress store
try { progress = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { progress = {}; }
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(progress)); return true; }
  catch { toast('Không ghi được bộ nhớ trình duyệt. Hãy xuất JSON để giữ thay đổi.'); return false; }
}
const rec = it => progress[it.id] || {};
const stagesOf = it => STAGES[it.group] || ['installed'];
function stateOf(it) {
  const r = rec(it);
  if (r.blocked) return 'blocked';
  const st = stagesOf(it);
  if (st.every(s => r[s] === true)) return 'complete';
  if (r.installed) return 'installed';
  if (r.fabricated) return 'fabricated';
  return 'none';
}
function setStage(it, key, value) {
  const r = {...rec(it), [key]: value, updated: new Date().toISOString()};
  progress[it.id] = r;
  const ok = save();
  paintItem(it);
  render();
  if (selected === it) detail(it);
  if (ok) toast('Đã lưu ' + it.tag);
}

// ------------------------------------------------------------------ helpers
function toast(text) { const t = $('toast'); t.textContent = text; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = 'none', 4500); }
function dialog(title, html) { $('modalTitle').textContent = title; $('modalBody').innerHTML = html; $('modal').showModal(); }
$('closeModal').onclick = () => $('modal').close();
function download(name, content, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], {type})), a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function gunzip(url) {
  const r = await fetch(url);
  if (!r.ok) throw Error('Không tải được ' + url);
  const enc = r.headers.get('content-encoding');
  if (enc && enc.includes('gzip')) return r.arrayBuffer();   // server already decoded
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// ------------------------------------------------------------------ scene
const scene = new THREE.Scene();
scene.background = new THREE.Color('#101d2a');
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 20000);
const renderer = new THREE.WebGLRenderer({canvas: $('scene'), antialias: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xd8edff, 0x253c4d, 2.4));
const sun = new THREE.DirectionalLight(0xffffff, 1.8); sun.position.set(100, 200, 80); scene.add(sun);
const root = new THREE.Group(); scene.add(root);
const grid = new THREE.GridHelper(400, 40, 0x274353, 0x1b2e3d); scene.add(grid);
const selBox = new THREE.Box3Helper(new THREE.Box3(), 0xffffff); selBox.visible = false; scene.add(selBox);
let bounds = new THREE.Box3(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 50, 50));

function resize() { const b = $('viewport').getBoundingClientRect(); renderer.setSize(b.width, b.height, false); camera.aspect = b.width / b.height; camera.updateProjectionMatrix(); }
new ResizeObserver(resize).observe($('viewport'));
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

function fit(box = viewBounds()) {
  const angle = $('angle').value, c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length() || 50;
  const dir = {iso: [1, 0.75, 1], top: [0.001, 1, 0.001], front: [0, 0.05, 1], right: [1, 0.05, 0]}[angle];
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(...dir).normalize().multiplyScalar(size * 1.1));
  camera.near = Math.max(0.02, size / 5000); camera.far = size * 50; camera.updateProjectionMatrix(); controls.update();
}
function itemBox(it) { return it.min ? new THREE.Box3(new THREE.Vector3(...it.min), new THREE.Vector3(...it.max)) : null; }
// box of item centres between the 1st and 99th percentile on each axis (ignores far-away outliers)
function robustBounds(list) {
  const c = list.filter(it => it.min).map(it => it.min.map((v, k) => (v + it.max[k]) / 2));
  if (!c.length) return new THREE.Box3(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 50, 50));
  const lo = [], hi = [];
  for (let k = 0; k < 3; k++) { const s = c.map(p => p[k]).sort((a, b) => a - b); lo.push(s[Math.floor(s.length * 0.01)]); hi.push(s[Math.ceil(s.length * 0.99) - 1]); }
  return new THREE.Box3(new THREE.Vector3(...lo), new THREE.Vector3(...hi)).expandByScalar(2);
}
function viewBounds() {
  if (activeDeck === 'all') return bounds;
  const b = robustBounds(items.filter(it => it.deck === activeDeck));
  return b.isEmpty() ? bounds : b;
}

// ------------------------------------------------------------------ model build
function buildChunks(bin) {
  for (const c of meta.chunks) {
    const pos = new Float32Array(bin, c.positions, c.vertexCount * 3);
    const idx = new Uint32Array(bin, c.indices, c.triangleCount * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (c.layer === 'eit') {
      const colors = new Float32Array(c.vertexCount * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.setIndex(new THREE.BufferAttribute(idx.slice(), 1));
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({vertexColors: true, flatShading: true, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide}));
      mesh.userData = {layer: 'eit', deck: c.deck, fullIndex: idx, parts: [], visibleParts: []};
      const ranges = new Uint32Array(bin, c.ranges, c.rangeCount * 3);
      for (let k = 0; k < c.rangeCount; k++) {
        const it = items[ranges[k * 3]], triStart = ranges[k * 3 + 1], triCount = ranges[k * 3 + 2];
        let vMin = Infinity, vMax = -1;
        for (let q = triStart * 3; q < (triStart + triCount) * 3; q++) { const v = idx[q]; if (v < vMin) vMin = v; if (v > vMax) vMax = v; }
        const part = {mesh, item: it, triStart, triCount, vMin, vMax};
        mesh.userData.parts.push(part);
        (it.parts ||= []).push(part);
      }
      eitMeshes.push(mesh); root.add(mesh);
    } else {
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color: BG_COLOR[c.layer] || 0x728899, flatShading: true, roughness: 0.9, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide}));
      mesh.userData = {layer: c.layer, deck: c.deck};
      mesh.raycast = () => {};            // background is not pickable
      bgMeshes.push(mesh); root.add(mesh);
    }
  }
}

function paintItem(it) {
  const hex = it === selected ? COLOR.selected : COLOR[stateOf(it)];
  const col = new THREE.Color(hex);
  for (const p of it.parts || []) {
    const attr = p.mesh.geometry.attributes.color, a = attr.array;
    for (let v = p.vMin; v <= p.vMax; v++) { a[v * 3] = col.r; a[v * 3 + 1] = col.g; a[v * 3 + 2] = col.b; }
    attr.addUpdateRange(p.vMin * 3, (p.vMax - p.vMin + 1) * 3);
    attr.needsUpdate = true;
  }
}
function paintAll() { for (const it of items) paintItem(it); }

// rebuild index buffers so only visible items are drawn and pickable
function applyVisibility() {
  const floorOnly = $('floorOnly').checked && activeDeck !== 'all';
  for (const m of eitMeshes) {
    const ud = m.userData, src = ud.fullIndex;
    const deckHidden = floorOnly && ud.deck !== activeDeck;
    const parts = deckHidden ? [] : ud.parts.filter(p => p.item._visible && (!isolate || p.item === selected));
    let n = 0; for (const p of parts) n += p.triCount * 3;
    const out = new Uint32Array(n); let o = 0; ud.visibleParts = [];
    for (const p of parts) { out.set(src.subarray(p.triStart * 3, (p.triStart + p.triCount) * 3), o); ud.visibleParts.push({start: o / 3, part: p}); o += p.triCount * 3; }
    m.geometry.setIndex(new THREE.BufferAttribute(out, 1));
    m.visible = n > 0;
  }
  const show = {structure: $('showStructure').checked, piping: $('showPiping').checked, other: $('showOther').checked};
  const op = Number($('bgOpacity').value) / 100;
  for (const m of bgMeshes) {
    m.visible = !isolate && show[m.userData.layer] !== false && (!floorOnly || m.userData.deck === activeDeck) && op > 0;
    m.material.opacity = op;
  }
}

// ------------------------------------------------------------------ picking
const ray = new THREE.Raycaster(); let down = null;
$('scene').addEventListener('pointerdown', e => down = [e.clientX, e.clientY]);
$('scene').addEventListener('pointerup', e => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  const b = $('scene').getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, -(e.clientY - b.top) / b.height * 2 + 1), camera);
  const hit = ray.intersectObjects(eitMeshes.filter(m => m.visible), false)[0];
  if (!hit) return;
  const vp = hit.object.userData.visibleParts;
  let lo = 0, hi = vp.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (vp[mid].start <= hit.faceIndex) lo = mid; else hi = mid - 1; }
  if (vp[lo]) select(vp[lo].part.item, false);
});

function select(it, focus) {
  const prev = selected; selected = it;
  if (prev) paintItem(prev);
  paintItem(it);
  const box = itemBox(it);
  selBox.visible = !!box; if (box) { selBox.box.copy(box); if (focus) fit(box.clone().expandByScalar(3)); }
  if (isolate) applyVisibility();
  detail(it); renderTable();
}

// ------------------------------------------------------------------ filters / UI
function matchesStage(it, f) {
  if (f === 'all') return true;
  const r = rec(it);
  if (f === 'blocked') return r.blocked === true;
  const key = f.replace('pending_', '');
  return stagesOf(it).includes(key) && r[key] !== true;
}
function matches(it, {ignoreSearch = false, ignoreStage = false} = {}) {
  const q = $('search').value.trim().toLowerCase(), g = $('groupFilter').value;
  if (activeDeck !== 'all' && it.deck !== activeDeck) return false;
  if (g !== 'all' && it.group !== g) return false;
  if (!ignoreStage && !matchesStage(it, $('stageFilter').value)) return false;
  if (!ignoreSearch && q && !(it.tag + ' ' + it.zone + ' ' + it.site + ' ' + it.id).toLowerCase().includes(q)) return false;
  return true;
}

function render() {
  for (const it of items) it._visible = matches(it);
  applyVisibility();
  renderKpis(); renderProgressCards(); renderTable();
}

function renderKpis() {
  const scope = items.filter(it => activeDeck === 'all' || it.deck === activeDeck);
  $('kpis').innerHTML = Object.entries(meta.groups).map(([g, label]) => {
    const list = scope.filter(it => it.group === g); if (!list.length) return '';
    const inst = list.filter(it => rec(it).installed).length, pct = 100 * inst / list.length;
    const counts = ALL_STAGES.filter(s => (STAGES[g] || []).includes(s)).map(s => LABELS[s].replace('Đã ', '') + ' <b>' + list.filter(it => rec(it)[s]).length + '</b>');
    counts.push('Vướng <b>' + list.filter(it => rec(it).blocked).length + '</b>');
    return `<div class="kpi ${$('groupFilter').value === g ? 'active' : ''}" data-group="${g}"><div class="kpi-label">${esc(label)}${activeDeck === 'all' ? '' : ' · ' + esc(activeDeck)}</div><div><strong>${fmt(pct)}%</strong><span class="sub">lắp đặt ${fmt(inst)} / ${fmt(list.length)}</span></div><div class="bar"><i style="width:${pct}%"></i></div><div class="stage-summary">${counts.join(' · ')}</div></div>`;
  }).join('');
  for (const el of $('kpis').querySelectorAll('.kpi')) el.onclick = () => { const g = el.dataset.group; $('groupFilter').value = $('groupFilter').value === g ? 'all' : g; page = 0; render(); };
}

function renderProgressCards() {
  const g = $('groupFilter').value;
  const scope = items.filter(it => (it.group === 'support' || it.group === 'tray_support') && (g === 'all' || it.group === g) && (activeDeck === 'all' || it.deck === activeDeck));
  $('progressTitle').textContent = (g === 'support' || g === 'tray_support' ? meta.groups[g] : 'Support') + ' · ' + (activeDeck === 'all' ? 'Tất cả sàn' : activeDeck) + ' · ' + fmt(scope.length) + ' support';
  $('progressCards').innerHTML = Object.entries(STAGE_FILTERS).filter(([k]) => k !== 'all').map(([k, label]) =>
    `<button class="progress-card ${k} ${$('stageFilter').value === k ? 'active' : ''}" data-k="${k}"><span>${label}</span><strong>${fmt(scope.filter(it => matchesStage(it, k)).length)}</strong><small>/ ${fmt(scope.length)} support</small></button>`).join('');
  for (const b of $('progressCards').querySelectorAll('button')) b.onclick = () => {
    $('stageFilter').value = $('stageFilter').value === b.dataset.k ? 'all' : b.dataset.k;
    if (!['support', 'tray_support'].includes($('groupFilter').value)) $('groupFilter').value = 'all';
    $('search').value = ''; page = 0; render(); document.querySelector('.register').scrollIntoView({behavior: 'smooth'});
  };
}

function stageBox(it, key) {
  if (key !== 'blocked' && !stagesOf(it).includes(key)) return '<td class="c small">—</td>';
  return `<td class="c"><input type="checkbox" data-id="${esc(it.id)}" data-stage="${key}" ${rec(it)[key] ? 'checked' : ''} aria-label="${esc(LABELS[key] + ' ' + it.tag)}"></td>`;
}
function renderTable() {
  const list = items.filter(it => it._visible);
  page = Math.min(page, Math.max(0, Math.ceil(list.length / PAGE) - 1));
  $('summary').textContent = fmt(list.length) + ' đối tượng · ' + (activeDeck === 'all' ? 'Tất cả sàn' : activeDeck) + ' · ' + STAGE_FILTERS[$('stageFilter').value];
  $('rows').innerHTML = list.slice(page * PAGE, page * PAGE + PAGE).map(it => {
    const s = stateOf(it);
    return `<tr data-id="${esc(it.id)}" class="${it === selected ? 'selected' : ''}"><td>${esc(it.tag)}<div class="small">${esc(it.family)}</div></td><td>${esc(meta.groups[it.group])}</td><td>${esc(it.deck)}</td><td>${esc(it.zone)}</td>${['fabricated', 'installed', 'full_welded', 'blocked'].map(k => stageBox(it, k)).join('')}<td><span class="pill ${s}">${STATUS[s]}</span></td></tr>`;
  }).join('') || '<tr><td colspan="9" class="small">Không có đối tượng</td></tr>';
  $('pageInfo').textContent = `${list.length ? page * PAGE + 1 : 0}–${Math.min(list.length, (page + 1) * PAGE)} / ${fmt(list.length)}`;
  $('prev').disabled = page === 0; $('next').disabled = (page + 1) * PAGE >= list.length;
  $('exportFiltered').disabled = !list.length;
  for (const tr of $('rows').querySelectorAll('tr[data-id]')) tr.onclick = e => { if (e.target.tagName !== 'INPUT') select(byId.get(tr.dataset.id), true); };
  bindChecks($('rows'));
}
function bindChecks(container) {
  for (const cb of container.querySelectorAll('input[data-stage]')) cb.onchange = () => setStage(byId.get(cb.dataset.id), cb.dataset.stage, cb.checked);
}

function detail(it) {
  const s = stateOf(it), r = rec(it);
  $('detail').innerHTML = `<span class="pill ${s}">${STATUS[s]}</span><h3>${esc(it.tag)}</h3><div class="meta">${esc(it.id)}</div>
  <dl><dt>Nhóm</dt><dd>${esc(meta.groups[it.group])} · ${esc(it.family)}</dd><dt>Bộ môn</dt><dd>${esc(it.discipline)}</dd><dt>Sàn</dt><dd>${esc(it.deck)}</dd><dt>Site</dt><dd>${esc(it.site)}</dd><dt>Zone</dt><dd>${esc(it.zone)}</dd><dt>Tên gốc</dt><dd>${esc(it.sourceName)}</dd></dl>
  <div class="stages">${[...stagesOf(it), 'blocked'].map(k => `<label><input type="checkbox" data-id="${esc(it.id)}" data-stage="${k}" ${r[k] ? 'checked' : ''}> ${LABELS[k]}</label>`).join('')}</div>
  <label>Ghi chú<textarea id="note">${esc(r.note || '')}</textarea></label>
  <div class="dialog-actions"><button id="saveNote">Lưu ghi chú</button><button id="zoomTo" class="primary">Phóng tới</button></div>
  ${r.updated ? `<p class="meta">Cập nhật: ${esc(new Date(r.updated).toLocaleString('vi-VN'))}</p>` : ''}`;
  bindChecks($('detail'));
  $('saveNote').onclick = () => { progress[it.id] = {...rec(it), note: $('note').value, updated: new Date().toISOString()}; if (save()) toast('Đã lưu ghi chú'); };
  $('zoomTo').onclick = () => { const b = itemBox(it); if (b) fit(b.expandByScalar(3)); };
}

// ------------------------------------------------------------------ import / export
const CSV_HEAD = ['id', 'tag', 'group', 'family', 'discipline', 'deck', 'site', 'zone', 'fabricated', 'installed', 'full_welded', 'blocked', 'note', 'updated'];
function toCSV(list) {
  const q = x => '"' + String(x ?? '').replaceAll('"', '""') + '"';
  return '﻿' + [CSV_HEAD.join(','), ...list.map(it => { const r = rec(it); return CSV_HEAD.map(k => q(k in r ? (typeof r[k] === 'boolean' ? (r[k] ? 'TRUE' : 'FALSE') : r[k]) : ['fabricated', 'installed', 'full_welded', 'blocked'].includes(k) ? '' : it[k])).join(','); })].join('\r\n');
}
function parseCSV(text) {
  const delim = text.split('\n')[0].includes(';') ? ';' : ',', rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (c === delim && !quoted) { row.push(cell); cell = ''; }
    else if (c === '\n' && !quoted) { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell.replace(/\r$/, '')); rows.push(row);
  const data = rows.filter(r => r.some(x => x.trim()));
  const head = data.shift().map(h => h.replace(/^﻿/, '').trim().toLowerCase());
  return data.map(r => Object.fromEntries(head.map((h, j) => [h, (r[j] ?? '').trim()])));
}
function flag(v) {
  const t = String(v ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
  if (t === '') return undefined;
  if (['true', 'yes', 'y', '1', 'x', 'co', 'da', 'done', '✓'].includes(t)) return true;
  if (['false', 'no', 'n', '0', 'khong', 'chua'].includes(t)) return false;
  throw Error('Giá trị không hợp lệ: ' + v);
}
function planImport(entries) {
  const byTag = new Map(); for (const it of items) { const k = it.tag.toUpperCase(); byTag.set(k, byTag.has(k) ? null : it); }
  const valid = [], issues = [];
  entries.forEach((e, i) => {
    try {
      const it = e.id ? byId.get(e.id) : byTag.get(String(e.tag || '').toUpperCase());
      if (!it) throw Error(e.id || e.tag ? (byTag.get(String(e.tag || '').toUpperCase()) === null ? 'Tag trùng, cần dùng ID' : 'Không tìm thấy đối tượng') : 'Thiếu id/tag');
      const patch = {};
      for (const k of ['fabricated', 'installed', 'full_welded', 'blocked']) { const v = flag(e[k]); if (v !== undefined) { if (k !== 'blocked' && !stagesOf(it).includes(k)) throw Error('Nhóm ' + it.group + ' không có mốc ' + k); patch[k] = v; } }
      if (e.note) patch.note = e.note;
      if (Object.keys(patch).length) valid.push({it, patch});
    } catch (err) { issues.push({row: i + 2, key: e.id || e.tag, message: err.message}); }
  });
  return {valid, issues};
}
$('importBtn').onclick = () => {
  dialog('Nhập tiến độ', `<p class="meta">File CSV (Excel → Save As → CSV UTF-8) có cột <b>id</b> hoặc <b>tag</b>, và các cột fabricated, installed, full_welded, blocked (TRUE/FALSE, 1/0, X, Có/Không), note. Hoặc file JSON sao lưu.</p>
  <div class="dialog-actions" style="justify-content:flex-start"><button id="tpl">Tải mẫu CSV (${fmt(items.length)} dòng)</button></div>
  <p><input type="file" id="file" accept=".csv,.json"></p><div id="importResult"></div><div class="import-errors" id="importErrors"></div>
  <div class="dialog-actions"><button id="apply" class="primary" disabled>Áp dụng</button></div>`);
  $('tpl').onclick = () => download('STT2B-progress-template.csv', toCSV(items), 'text/csv;charset=utf-8');
  let plan = null;
  $('file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const text = await f.text();
      let entries;
      if (f.name.toLowerCase().endsWith('.json')) { const d = JSON.parse(text); if (d.modelId !== meta.modelId) throw Error('Bản sao lưu thuộc mô hình khác'); entries = Object.entries(d.progress).map(([id, r]) => ({id, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'boolean' ? String(v) : v]))})); }
      else entries = parseCSV(text);
      plan = planImport(entries);
      $('importResult').textContent = `${entries.length} dòng · ${plan.valid.length} cập nhật hợp lệ · ${plan.issues.length} lỗi`;
      $('importErrors').innerHTML = plan.issues.slice(0, 50).map(x => `<div>Dòng ${x.row} · ${esc(x.key)} · ${esc(x.message)}</div>`).join('');
      $('apply').disabled = !plan.valid.length; $('apply').textContent = 'Áp dụng ' + plan.valid.length + ' cập nhật' + (plan.issues.length ? ' (bỏ qua dòng lỗi)' : '');
    } catch (err) { $('importResult').textContent = err.message; plan = null; $('apply').disabled = true; }
  };
  $('apply').onclick = () => {
    const now = new Date().toISOString();
    for (const {it, patch} of plan.valid) progress[it.id] = {...rec(it), ...patch, updated: now};
    save(); paintAll(); render(); $('modal').close(); toast('Đã áp dụng ' + plan.valid.length + ' cập nhật');
  };
};
$('exportBtn').onclick = () => {
  dialog('Xuất tiến độ', '<div class="dialog-actions"><button id="outCSV">CSV toàn bộ</button><button id="outJSON" class="primary">Sao lưu JSON</button></div>');
  $('outCSV').onclick = () => download('STT2B-progress.csv', toCSV(items), 'text/csv;charset=utf-8');
  $('outJSON').onclick = () => download('STT2B-progress-backup.json', JSON.stringify({version: 1, modelId: meta.modelId, exported: new Date().toISOString(), progress}, null, 1));
};
$('exportFiltered').onclick = () => download(`STT2B-${activeDeck === 'all' ? 'all' : activeDeck}-${$('stageFilter').value}.csv`, toCSV(items.filter(it => it._visible)), 'text/csv;charset=utf-8');

// ------------------------------------------------------------------ wiring
$('stageFilter').innerHTML = Object.entries(STAGE_FILTERS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
$('search').addEventListener('input', () => { page = 0; render(); });
for (const id of ['groupFilter', 'stageFilter']) $(id).onchange = () => { page = 0; render(); };
$('prev').onclick = () => { page--; renderTable(); };
$('next').onclick = () => { page++; renderTable(); };
$('fit').onclick = () => fit();
$('angle').onchange = () => fit();
$('isolate').onclick = () => { if (!selected) return toast('Chọn một đối tượng trước khi cô lập.'); isolate = !isolate; $('isolate').textContent = isolate ? 'Hiện tất cả' : 'Cô lập'; applyVisibility(); };
$('deck').onchange = () => { activeDeck = $('deck').value; $('floorOnly').disabled = activeDeck === 'all'; page = 0; render(); const b = viewBounds(); grid.position.y = b.min.y - 0.2; fit(b); };
for (const id of ['floorOnly', 'showStructure', 'showPiping', 'showOther']) $(id).onchange = applyVisibility;
$('bgOpacity').oninput = () => { $('bgOpacityValue').textContent = $('bgOpacity').value + '%'; applyVisibility(); };

// ------------------------------------------------------------------ boot
(async () => {
  try {
    $('loading').textContent = 'Đang tải danh mục…';
    meta = JSON.parse(new TextDecoder().decode(await gunzip('data/model.json.gz')));
    items = meta.items; byId = new Map(items.map(it => [it.id, it]));
    $('loading').textContent = 'Đang tải hình học (' + fmt(meta.binaryBytes / 1e6) + ' MB)…';
    const bin = await gunzip('data/model.bin.gz');
    buildChunks(bin);
    bounds = robustBounds(items);
    grid.position.y = bounds.min.y - 0.2; grid.scale.setScalar(Math.max(1, bounds.getSize(new THREE.Vector3()).length() / 400));
    $('deck').innerHTML = '<option value="all">Toàn bộ giàn</option>' + meta.decks.filter(d => d.count).map(d => `<option value="${esc(d.code)}">${esc(d.label)} · ${d.count}</option>`).join('');
    $('groupFilter').innerHTML = '<option value="all">Tất cả nhóm</option>' + Object.entries(meta.groups).map(([g, l]) => `<option value="${g}">${esc(l)}</option>`).join('');
    $('source').textContent = `${meta.source} · ${fmt(items.length)} đối tượng EIT · ${fmt(meta.chunks.reduce((n, c) => n + c.triangleCount, 0))} tam giác`;
    paintAll(); render(); resize(); fit();
    $('loading').hidden = true;
  } catch (e) { $('loading').textContent = 'Không nạp được mô hình: ' + e.message; console.error(e); }
})();
