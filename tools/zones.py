"""For sites matching a prefix regex inside one root file: list zones (depth 3) with child count and sample child names."""
import json, sys, collections, re

tree, root_name, site_re = sys.argv[1], sys.argv[2], re.compile(sys.argv[3])
nodes = {}
with open(tree, encoding='utf-8') as f:
    for line in f:
        n = json.loads(line)
        if n['d'] <= 5:
            nodes[n['i']] = n
kids = collections.defaultdict(list)
for n in nodes.values():
    kids[n['p']].append(n['i'])
root = next(n for n in nodes.values() if n['d'] == 1 and n['n'] == root_name)
for s in kids[root['i']]:
    site = nodes[s]
    if not site_re.match(site['n']):
        continue
    print('\n## %s' % site['n'])
    for z in kids[s]:
        zn = nodes[z]
        ch = [nodes[c]['n'] for c in kids[z]]
        print('  %-40s items=%4d  e.g. %s' % (zn['n'], len(ch), ' | '.join(ch[:4])))
