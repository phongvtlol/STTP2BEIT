"""Summarise export/tree.jsonl: files, top-level hierarchy, geometry per branch."""
import json, sys, collections, re

path = sys.argv[1]
depth_max = int(sys.argv[2]) if len(sys.argv) > 2 else 4
nodes = {}
with open(path, encoding='utf-8') as f:
    for line in f:
        n = json.loads(line)
        nodes[n['i']] = n
print('nodes', len(nodes), 'geometry nodes', sum(1 for n in nodes.values() if n.get('g')))

kids = collections.defaultdict(list)
for n in nodes.values():
    kids[n['p']].append(n['i'])

# geometry counts per subtree (iterative post-order)
geo = collections.Counter()
for i in sorted(nodes, reverse=True):
    n = nodes[i]
    if n.get('g'):
        geo[i] += 1
    if n['p'] >= 0:
        geo[n['p']] += geo[i]

def show(i, indent=0):
    n = nodes[i]
    b = n.get('b')
    size = '' if not b else ' size=%.0fx%.0fx%.0f z=%.1f..%.1f' % (b[3]-b[0], b[4]-b[1], b[5]-b[2], b[2], b[5])
    print('  ' * indent + '%s [%s] kids=%d geo=%d%s' % (n['n'], n['c'], len(kids[i]), geo[i], size))
    if n['d'] < depth_max:
        ch = kids[i]
        for c in ch[:25]:
            show(c, indent + 1)
        if len(ch) > 25:
            print('  ' * (indent + 1) + '... +%d more' % (len(ch) - 25))

for r in kids[-1]:
    show(r)

# leaf element type frequency ("TUBE 3 of BRANCH ..." -> TUBE)
types = collections.Counter()
for n in nodes.values():
    if n.get('g'):
        m = re.match(r'([A-Z]+) \d+ of ', n['n'])
        types[m.group(1) if m else '(named)'] += 1
print('\nleaf types', types.most_common(30))
