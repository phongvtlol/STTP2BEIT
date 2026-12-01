"""Build the web model from the Navisworks export (tree.jsonl + geom.bin).

Usage: python -I build_model.py <export_dir> <root_file_name> <out_dir> [--stats]

Output (out_dir):
  model.json.gz  items, decks, chunk table
  model.bin.gz   Float32 positions + Uint32 indices + Uint32 item ranges per chunk
"""
import gzip, hashlib, json, os, re, struct, sys, time
from collections import defaultdict
import numpy as np

EXP, ROOT_NAME, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
STATS_ONLY = '--stats' in sys.argv
PREFIX = 'STT2B'

# ---------------------------------------------------------------- rules
TRACKED_DISCIPLINES = {'E': 'E', 'J': 'I', 'T': 'T'}          # site letter -> discipline
BACKGROUND_LAYER = {'S': 'structure', 'P': 'piping'}          # other letters -> 'other'
EXCLUDE_ZONE = re.compile(r'MISC|STUDY|VOL|EXISTING|BOLT', re.I)
EXCLUDE_ITEM = re.compile(r'STUDY|_VOL\b|_VOL$|-VOL\b', re.I)
CELL = {'eit': 0.008, 'structure': 0.04, 'piping': 0.06, 'other': 0.06}
MIN_BG_SIZE = 0.30           # drop background parts whose bbox diagonal is below this (m)


def zone_group(zone, item):
    z = zone.upper()
    it = item.upper()
    if 'MCT' in z:
        return 'mct', 'MCT'
    if 'TRAY_LAD' in z or re.search(r'/SUPP|RUNSUPP', z):
        fam = 'LADDERSUP' if 'LAD' in z else 'TRAYSUP'
        return 'tray_support', fam
    if 'ESUPP' in z or 'EQUI_SUPP' in z or it.endswith('_SP') or '_SP_' in it or it.startswith('/SP_') or it.startswith('/SP-'):
        return 'support', 'EQUIP_SUPPORT'
    if re.search(r'/(TRAY|RUNTRAY|LADDER)', z):
        return 'tray', 'LADDER' if 'LADDER' in z else 'TRAY'
    for key, fam in (('JUNCTBX', 'JB'), ('JUNCAIR', 'JB'), ('LIGHTING', 'LIGHTING'), ('MAIN_EQUI', 'MAIN_EQUI'),
                     ('MAIN-EQUI', 'MAIN_EQUI'), ('PUSHBUT', 'PUSHBUTTON'), ('SOCKET', 'SOCKET'), ('FGDEV', 'F&G'),
                     ('CABINET', 'CABINET'), ('EARTHING', 'EARTHING'), ('EQUI', 'EQUIPMENT'), ('TUBE', 'TUBING')):
        if key in z:
            return 'equipment', fam
    return 'equipment', 'OTHER'


def deck_of(site):
    c = site.lstrip('/')[3:6].upper()
    if c.startswith('EH'):
        return 'EH'
    if c.endswith('D'):
        return c[:2]
    return c


DECK_LABELS = {'MD': 'Main Deck (MD)', 'ID': 'Intermediate Deck (ID)', 'CD': 'Cellar Deck (CD)',
               'SD': 'Sub-cellar Deck (SD)', 'TJ': 'TJ', 'TSF': 'TSF', 'TSK': 'TSK', 'TJK': 'TJK',
               'TS': 'TS', 'EH': 'E-House (EH)', 'JK': 'Jacket (JK)'}

# ---------------------------------------------------------------- tree
t0 = time.time()
names, parent, depth = [], [], []
start = end = None
with open(os.path.join(EXP, 'tree.jsonl'), encoding='utf-8') as f:
    for line in f:
        n = json.loads(line)
        if start is None:
            if n['d'] == 1 and n['n'] == ROOT_NAME:
                start = n['i']
            else:
                continue
        elif n['d'] <= 1:
            end = n['i']
            break
        names.append(n['n'])
        parent.append(n['p'] - start if n['p'] >= start else -1)
        depth.append(n['d'])
if start is None:
    sys.exit('root not found: ' + ROOT_NAME)
N = len(names)
end = start + N
print('nodes in root', N, 'range', start, end, '%.0fs' % (time.time() - t0))

anc = np.zeros((N, 3), dtype=np.int64) - 1   # site(d2), zone(d3), item(d4)
for i in range(N):
    d = depth[i]
    p = parent[i]
    if p >= 0:
        anc[i] = anc[p]
    if 2 <= d <= 4:
        anc[i, d - 2] = i

# items
items, item_of_node = [], {}
for i in range(N):
    if depth[i] != 4:
        continue
    site, zone = names[anc[i, 0]], names[anc[i, 1]]
    letter = site.lstrip('/')[:1].upper()
    if letter not in TRACKED_DISCIPLINES or EXCLUDE_ZONE.search(zone) or EXCLUDE_ITEM.search(names[i]):
        continue
    group, family = zone_group(zone, names[i])
    raw = names[i]
    m = re.match(r'([A-Z]+) (\d+) of ', raw)
    tag = (zone.lstrip('/') + '-' + m.group(1) + '-' + m.group(2)) if m else raw.lstrip('/')
    path = ' / '.join([ROOT_NAME, site, zone, raw])
    uid = PREFIX + '-' + hashlib.sha1(path.encode('utf-8')).hexdigest()[:16]
    item_of_node[i] = len(items)
    items.append({'id': uid, 'tag': tag, 'sourceName': raw, 'generatedTag': bool(m), 'group': group, 'family': family,
                  'discipline': TRACKED_DISCIPLINES[letter], 'deck': deck_of(site), 'site': site.lstrip('/'),
                  'zone': zone.split('/')[-1] if '/' in zone.lstrip('/') else zone.lstrip('/'), 'path': path,
                  'min': [1e9] * 3, 'max': [-1e9] * 3})
print('tracked items', len(items))

# ---------------------------------------------------------------- geometry
# Z-up (x, y, z) -> Y-up (x, z, -y); origin set later from tracked bbox
def to_yup(v):
    return np.stack([v[:, 0], v[:, 2], -v[:, 1]], axis=1)


chunks = defaultdict(lambda: {'pos': [], 'idx': [], 'ranges': [], 'nv': 0, 'nt': 0})
raw_tris = defaultdict(int)
kept_tris = defaultdict(int)


def flush(zone_node, recs):
    """recs: list of (node, tris(n,9) float32). Cluster per zone."""
    if not recs:
        return
    site = names[anc[zone_node, 0]]
    zone = names[zone_node]
    letter = site.lstrip('/')[:1].upper()
    tracked = letter in TRACKED_DISCIPLINES
    deck = deck_of(site)
    # split records into tracked-item records and background records
    by_layer = defaultdict(list)
    for node, tri in recs:
        it = item_of_node.get(int(anc[node, 2])) if tracked else None
        if it is not None:
            by_layer['eit'].append((it, tri))
        else:
            if EXCLUDE_ZONE.search(zone) or (tracked and EXCLUDE_ITEM.search(names[anc[node, 2]] if anc[node, 2] >= 0 else '')):
                continue
            layer = BACKGROUND_LAYER.get(letter, 'other')
            v = tri.reshape(-1, 3)
            if np.linalg.norm(v.max(0) - v.min(0)) < MIN_BG_SIZE:
                continue
            by_layer[layer].append((-1, tri))
    for layer, lst in by_layer.items():
        owners = np.concatenate([np.full(len(t), o, dtype=np.int32) for o, t in lst])
        tris = np.concatenate([t for _, t in lst]).reshape(-1, 3)        # (n*3, 3)
        raw_tris[layer] += len(owners)
        if layer == 'eit':
            for o, t in lst:
                v = t.reshape(-1, 3)
                rec = items[o]
                rec['min'] = np.minimum(rec['min'], v.min(0)).tolist()
                rec['max'] = np.maximum(rec['max'], v.max(0)).tolist()
        q = np.round(tris / CELL[layer]).astype(np.int64)
        vo = np.repeat(owners, 3).astype(np.int64)
        key = np.concatenate([vo[:, None], q], axis=1)
        uniq, inv = np.unique(key, axis=0, return_inverse=True)
        f = inv.reshape(-1, 3)
        good = (f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])
        f, own = f[good], owners[good]
        kept_tris[layer] += len(f)
        if STATS_ONLY or not len(f):
            continue
        # compact used vertices
        used, f2 = np.unique(f.ravel(), return_inverse=True)
        f = f2.reshape(-1, 3)
        pos = uniq[used, 1:].astype(np.float64) * CELL[layer]
        order = np.argsort(own, kind='stable')
        f, own = f[order], own[order]
        c = chunks[(layer, deck)]
        base = c['nv']
        c['pos'].append(to_yup(pos).astype(np.float64))
        c['idx'].append((f + base).astype(np.uint32))
        if layer == 'eit':
            bounds = np.flatnonzero(np.diff(np.concatenate([[-1], own, [-2]])))
            for a, b in zip(bounds[:-1], bounds[1:]):
                c['ranges'].append((int(own[a]), c['nt'] + int(a), int(b - a)))
        c['nv'] += len(pos)
        c['nt'] += len(f)


t1 = time.time()
cur_zone, recs, nrec = None, [], 0
with open(os.path.join(EXP, 'geom.bin'), 'rb') as fh:
    while True:
        h = fh.read(8)
        if len(h) < 8:
            break
        idx, n = struct.unpack('<ii', h)
        if idx >= end:
            break
        data = fh.read(n * 36)
        if idx < start:
            continue
        node = idx - start
        zone = int(anc[node, 1])
        if zone < 0:
            continue
        if zone != cur_zone:
            flush(cur_zone, recs)
            cur_zone, recs = zone, []
        recs.append((node, np.frombuffer(data, dtype=np.float32).reshape(n, 9)))
        nrec += 1
        if nrec % 100000 == 0:
            print('records', nrec, 'kept', dict(kept_tris), '%.0fs' % (time.time() - t1), flush=True)
flush(cur_zone, recs)
print('RAW tris', dict(raw_tris))
print('KEPT tris', dict(kept_tris), 'total', sum(kept_tris.values()))
if STATS_ONLY:
    sys.exit()

# ---------------------------------------------------------------- write
items_with_geo = [it for it in items if it['min'][0] < 1e8]
lo = np.min([it['min'] for it in items_with_geo], axis=0)
hi = np.max([it['max'] for it in items_with_geo], axis=0)
center_z = (lo + hi) / 2
origin_yup = np.array([center_z[0], 0.0, -center_z[1]])   # keep real elevation on Y
for it in items:
    if it['min'][0] < 1e8:
        mn, mx = np.array(it['min']), np.array(it['max'])
        a = to_yup(mn[None])[0] - origin_yup
        b = to_yup(mx[None])[0] - origin_yup
        it['min'] = np.round(np.minimum(a, b), 3).tolist()
        it['max'] = np.round(np.maximum(a, b), 3).tolist()
    else:
        it['min'] = it['max'] = None

os.makedirs(OUT, exist_ok=True)
table, offset = [], 0
with gzip.open(os.path.join(OUT, 'model.bin.gz'), 'wb', compresslevel=6) as out:
    for (layer, deck), c in sorted(chunks.items()):
        pos = (np.concatenate(c['pos']) - origin_yup).astype(np.float32)
        idx = np.concatenate(c['idx']).ravel().astype(np.uint32)
        rng = np.array(c['ranges'], dtype=np.uint32).ravel() if c['ranges'] else np.zeros(0, np.uint32)
        entry = {'layer': layer, 'deck': deck, 'vertexCount': len(pos), 'triangleCount': len(idx) // 3,
                 'positions': offset}
        out.write(pos.tobytes()); offset += pos.nbytes
        entry['indices'] = offset
        out.write(idx.tobytes()); offset += idx.nbytes
        entry['ranges'] = offset
        entry['rangeCount'] = len(rng) // 3
        out.write(rng.tobytes()); offset += rng.nbytes
        table.append(entry)

deck_codes = sorted({it['deck'] for it in items} | {k[1] for k in chunks})
meta = {
    'version': 2, 'modelId': PREFIX, 'source': os.path.basename(ROOT_NAME), 'units': 'm',
    'coordinateSystem': 'Y-up; Navisworks Z-up (x,y,z) -> (x,z,-y), minus origin',
    'origin': np.round(origin_yup, 3).tolist(), 'exported': time.strftime('%Y-%m-%dT%H:%M:%S'),
    'decks': [{'code': d, 'label': DECK_LABELS.get(d, d), 'count': sum(1 for it in items if it['deck'] == d)} for d in deck_codes],
    'groups': {'tray_support': 'Support thang máng', 'support': 'Support EIT', 'equipment': 'Thiết bị',
               'tray': 'Thang/máng cáp', 'mct': 'MCT / xuyên sàn'},
    'binaryBytes': offset, 'chunks': table, 'items': items,
}
with gzip.open(os.path.join(OUT, 'model.json.gz'), 'wt', encoding='utf-8') as out:
    json.dump(meta, out, ensure_ascii=False, separators=(',', ':'))
print('written', OUT, 'binary MB %.1f' % (offset / 1e6), 'items', len(items), 'total %.0fs' % (time.time() - t0))
