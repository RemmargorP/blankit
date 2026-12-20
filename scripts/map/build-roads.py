"""Turn a downloaded OSM extract into a small road network for route drawing.

Run: python3 -I scripts/map/build-roads.py delhi
Keeps junctions as nodes and the bends between them as edge shapes, respects
one-way streets, and drops roads you could enter but not leave.
Map data © OpenStreetMap contributors, ODbL."""
import json, math, sys
from collections import Counter, defaultdict

region = sys.argv[1] if len(sys.argv) > 1 else 'delhi'
ways = [w for w in json.load(open(f'data/{region}.osm.json'))['elements'] if w['type'] == 'way' and 'highway' in w.get('tags', {})]
uses, pos = Counter(), {}
for w in ways:
    for i, (n, g) in enumerate(zip(w['nodes'], w['geometry'])):
        uses[n] += 2 if i in (0, len(w['nodes']) - 1) else 1
        pos[n] = (round(g['lat'] * 1e5), round(g['lon'] * 1e5))

def metres(a, b):
    k = math.cos(math.radians(a[0] / 1e5))
    return math.hypot((a[0] - b[0]) * 1.11195, (a[1] - b[1]) * 1.11195 * k)

edges = []  # from, to, length, one-way, shape
for w in ways:
    flag = w['tags'].get('oneway')
    nodes = w['nodes'][::-1] if flag == '-1' else w['nodes']
    one = flag in ('yes', '1', '-1') or w['tags'].get('junction') == 'roundabout'
    start = 0
    for i in range(1, len(nodes)):
        if uses[nodes[i]] > 1 or i == len(nodes) - 1:
            part = nodes[start:i + 1]
            edges.append((part[0], part[-1], sum(metres(pos[a], pos[b]) for a, b in zip(part, part[1:])), one, [pos[n] for n in part[1:-1]]))
            start = i

out, back = defaultdict(list), defaultdict(list)
for a, b, _, one, _ in edges:
    out[a].append(b); back[b].append(a)
    if not one: out[b].append(a); back[a].append(b)

def reach(graph, root):
    seen, todo = {root}, [root]
    while todo:
        for n in graph[todo.pop()]:
            if n not in seen: seen.add(n); todo.append(n)
    return seen

# Largest set of junctions that can all reach each other.
best, left = set(), set(out) | set(back)
while len(left) > len(best):
    root = next(iter(left))
    group = reach(out, root) & reach(back, root)
    best = max(best, group, key=len); left -= group
index = {n: i for i, n in enumerate(sorted(best))}
kept = [[index[a], index[b], round(m), int(one), [c for p in shape for c in p]] for a, b, m, one, shape in edges if a in index and b in index and a != b]
json.dump({'nodes': [c for n in index for c in pos[n]], 'edges': kept}, open(f'src/map/{region}.roads.json', 'w'), separators=(',', ':'))
print(region, len(index), 'junctions', len(kept), 'road pieces')
