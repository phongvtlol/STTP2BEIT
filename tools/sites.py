"""List depth-1 files and depth-2 sites with geometry node counts and triangle counts."""
import json, sys, collections, struct, os

exp = sys.argv[1]
nodes = {}
with open(os.path.join(exp, 'tree.jsonl'), encoding='utf-8') as f:
    for line in f:
        n = json.loads(line)
        nodes[n['i']] = (n['p'], n['d'], n['n'], n.get('b'))

# map each node to its depth-2 ancestor
anc = {}
for i in sorted(nodes):
    p, d, name, b = nodes[i]
    anc[i] = i if d <= 2 else anc[p]

tris = collections.Counter()
geo = collections.Counter()
with open(os.path.join(exp, 'geom.bin'), 'rb') as f:
    while True:
        h = f.read(8)
        if len(h) < 8:
            break
        idx, n = struct.unpack('<ii', h)
        if idx not in anc:
            break
        f.seek(n * 36, 1)
        tris[anc[idx]] += n
        geo[anc[idx]] += 1

for i in sorted(nodes):
    p, d, name, b = nodes[i]
    if d == 1:
        print('\n## %s' % name)
    elif d == 2:
        z = '' if not b else 'z=%.0f..%.0f' % (b[2], b[5])
        print('  %-40s geo=%7d tris=%10d %s' % (name, geo[i], tris[i], z))
print('\nTOTAL tris', sum(tris.values()))
