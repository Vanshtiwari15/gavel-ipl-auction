"""Stage 3: for each player's English Wikipedia article read the cricket infobox (role, batting,
bowling) and the article's free lead image; then read each image's licence, author and source page
from Wikimedia Commons. Writes stage3.json (cricinfo_id -> facts)."""
import json, re, sys, time, urllib.parse, urllib.request

S2, OUT = sys.argv[1], sys.argv[2]
UA = 'GavelAuctionGame/1.0 (player data build script)'
wd = json.load(open(S2, encoding='utf8'))

def api(host, params):
    params = {**params, 'format': 'json', 'formatversion': '2'}
    url = 'https://%s/w/api.php' % host
    data = urllib.parse.urlencode(params).encode()
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:
            print('retry', attempt, e)
            time.sleep(5 * (attempt + 1))
    raise RuntimeError('API failed')

title_of = {}
for cid, e in wd.items():
    if e['article']:
        title_of[cid] = urllib.parse.unquote(e['article'].rsplit('/wiki/', 1)[1]).replace('_', ' ')

def field(text, name):
    m = re.search(r'\|\s*' + name + r'\s*=\s*([^\n|]*)', text, re.I)
    if not m:
        return None
    v = re.sub(r'\[\[(?:[^\]|]*\|)?([^\]]*)\]\]', r'\1', m.group(1))
    v = re.sub(r'<[^>]+>|\{\{[^}]*\}\}', '', v).strip()
    return v or None

out = {}
cids = sorted(title_of)
for i in range(0, len(cids), 20):
    chunk = cids[i:i + 20]
    titles = [title_of[c] for c in chunk]
    r = api('en.wikipedia.org', {'action': 'query', 'titles': '|'.join(titles), 'redirects': 1,
                                 'prop': 'revisions|pageimages', 'rvprop': 'content', 'rvslots': 'main',
                                 'piprop': 'name', 'pilicense': 'free'})
    q = r['query']
    follow = {n['from']: n['to'] for n in q.get('normalized', []) + q.get('redirects', [])}
    pages = {p['title']: p for p in q['pages']}
    for c, t in zip(chunk, titles):
        cur = t
        for _ in range(3):
            cur = follow.get(cur, cur)
        p = pages.get(cur, {})
        text = (p.get('revisions') or [{}])[0].get('slots', {}).get('main', {}).get('content', '')
        box = text[:8000]
        out[c] = {'title': cur, 'role': field(box, 'role'), 'batting': field(box, 'batting'),
                  'bowling': field(box, 'bowling'), 'page_image': p.get('pageimage')}
    time.sleep(1)

# Commons licence info for each image (page image first, then Wikidata P18)
files = {}
for c, e in out.items():
    f = e['page_image']
    if not f and wd[c]['images']:
        f = urllib.parse.unquote(wd[c]['images'][0].rsplit('/', 1)[1]).replace('_', ' ')
    if f:
        files[c] = 'File:' + f
names = sorted(set(files.values()))
meta = {}
for i in range(0, len(names), 40):
    r = api('commons.wikimedia.org', {'action': 'query', 'titles': '|'.join(names[i:i + 40]), 'prop': 'imageinfo',
                                     'iiprop': 'url|extmetadata', 'iiurlwidth': 400})
    q = r['query']
    follow = {n['from']: n['to'] for n in q.get('normalized', [])}
    back = {v: k for k, v in follow.items()}
    for p in q['pages']:
        ii = (p.get('imageinfo') or [{}])[0]
        em = ii.get('extmetadata', {})
        g = lambda k: re.sub(r'<[^>]+>', '', em.get(k, {}).get('value', '')).strip() or None
        meta[back.get(p['title'], p['title'])] = {
            'thumb': ii.get('thumburl'), 'page': ii.get('descriptionurl'),
            'license': g('LicenseShortName'), 'license_url': g('LicenseUrl'), 'artist': g('Artist'),
            'missing': 'missing' in p}
    time.sleep(1)
for c, f in files.items():
    out[c]['photo'] = {'file': f, **meta.get(f, {})}
json.dump(out, open(OUT, 'w', encoding='utf8'), indent=1)
print('articles read:', len(out), '| with role:', sum(1 for e in out.values() if e['role']),
      '| with bowling:', sum(1 for e in out.values() if e['bowling']),
      '| with photo+licence:', sum(1 for e in out.values() if e.get('photo', {}).get('license')))
