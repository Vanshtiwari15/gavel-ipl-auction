"""Stage 5: players with no licensed photo yet, but with a Wikimedia photo in the old src/photos.json:
read that file's licence, author and source page from Commons and add it to players.json."""
import json, re, sys, time, urllib.parse, urllib.request

PLAYERS, OLD_PHOTOS = sys.argv[1], sys.argv[2]
UA = 'GavelAuctionGame/1.0 (player data build script)'
db = json.load(open(PLAYERS, encoding='utf8'))
old = json.load(open(OLD_PHOTOS, encoding='utf8'))

def file_of(url):
    m = re.search(r'/commons/(?:thumb/)?[0-9a-f]/[0-9a-f]{2}/([^/?]+)', url) or re.search(r'FilePath/([^?]+)', url)
    return 'File:' + urllib.parse.unquote(m.group(1)).replace('_', ' ') if m else None

want = {}
for p in db['players']:
    if not p['photo'] and old.get(p['name']):
        f = file_of(old[p['name']])
        if f:
            want.setdefault(f, []).append(p)
names = sorted(want)
added = 0
for i in range(0, len(names), 40):
    q = urllib.parse.urlencode({'action': 'query', 'titles': '|'.join(names[i:i + 40]), 'prop': 'imageinfo',
                                'iiprop': 'url|extmetadata', 'iiurlwidth': 400, 'format': 'json', 'formatversion': 2})
    for attempt in range(5):
        try:
            req = urllib.request.Request('https://commons.wikimedia.org/w/api.php', data=q.encode(), headers={'User-Agent': UA})
            r = json.load(urllib.request.urlopen(req, timeout=60)); break
        except Exception as e:
            print('retry', e); time.sleep(15)
    qq = r['query']
    back = {n['to']: n['from'] for n in qq.get('normalized', [])}
    for pg in qq['pages']:
        ii = (pg.get('imageinfo') or [{}])[0]
        em = ii.get('extmetadata', {})
        g = lambda k: re.sub(r'<[^>]+>', '', em.get(k, {}).get('value', '')).strip() or None
        lic = g('LicenseShortName')
        if not lic or not ii.get('thumburl'):
            continue
        for p in want.get(back.get(pg['title'], pg['title']), []):
            p['photo'] = ii['thumburl']; p['photo_source'] = ii.get('descriptionurl')
            p['photo_license'] = {'license': lic, 'license_url': g('LicenseUrl'), 'author': g('Artist')}
            added += 1
    time.sleep(2)
json.dump(db, open(PLAYERS, 'w', encoding='utf8'), indent=1, ensure_ascii=False)
print('photos added from old photos.json:', added, '| total with photo:', sum(1 for p in db['players'] if p['photo']))
