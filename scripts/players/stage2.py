"""Stage 2: look up each active player's ESPNcricinfo ID on Wikidata (P2697) to get full name,
English Wikipedia article, sporting country (P1532) / citizenship (P27) and Commons image (P18).
Writes stage2.json (cricinfo_id -> facts)."""
import json, sys, time, urllib.parse, urllib.request

S1, OUT = sys.argv[1], sys.argv[2]
UA = 'GavelAuctionGame/1.0 (player data build script)'
d = json.load(open(S1, encoding='utf8'))
ids = sorted({o['cricinfo_id'] for o in d if o['last_pro_match'] and o['cricinfo_id']})

def sparql(q):
    url = 'https://query.wikidata.org/sparql'
    data = urllib.parse.urlencode({'query': q, 'format': 'json'}).encode()
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': UA, 'Accept': 'application/sparql-results+json'})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)['results']['bindings']
        except Exception as e:  # retry on timeouts / 429 / 5xx
            print('retry', attempt, e)
            time.sleep(70)
    raise RuntimeError('Wikidata query failed')

out = {}
for i in range(0, len(ids), 500):
    chunk = ids[i:i + 500]
    values = ' '.join('"%s"' % c for c in chunk)
    q = '''SELECT ?cid ?item ?label ?article ?img ?sc ?scLabel ?cz ?czLabel ?dob WHERE {
      VALUES ?cid { %s }
      ?item wdt:P2697 ?cid .
      OPTIONAL { ?item rdfs:label ?label FILTER(lang(?label)="en") }
      OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
      OPTIONAL { ?item wdt:P18 ?img }
      OPTIONAL { ?item wdt:P1532 ?sc }
      OPTIONAL { ?item wdt:P27 ?cz }
      OPTIONAL { ?item wdt:P569 ?dob }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    }''' % values
    for b in sparql(q):
        c = b['cid']['value']
        e = out.setdefault(c, {'qid': b['item']['value'].rsplit('/', 1)[1], 'label': None, 'article': None,
                                'images': [], 'sport_country': [], 'citizenship': [], 'dob': None})
        g = lambda k: b.get(k, {}).get('value')
        e['label'] = e['label'] or g('label')
        e['article'] = e['article'] or g('article')
        e['dob'] = e['dob'] or (g('dob') or '')[:10] or None
        for k, key in (('img', 'images'), ('scLabel', 'sport_country'), ('czLabel', 'citizenship')):
            v = g(k)
            if v and v not in e[key]:
                e[key].append(v)
json.dump(out, open(OUT, 'w', encoding='utf8'), indent=1)
print('cricinfo ids:', len(ids), '| found on Wikidata:', len(out),
      '| with image:', sum(1 for e in out.values() if e['images']))
print('missing:', [o['short_name'] for o in d if o['last_pro_match'] and o['cricinfo_id'] not in out])
