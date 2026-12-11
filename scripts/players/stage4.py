"""Stage 4: merge everything into the game's player database (src/players.json).
Eligible = played at least one official IPL match (Cricsheet) AND played a professional match on or
after 2025-01-01 (Cricsheet, all men's competitions it covers). Everyone else is listed in review.json."""
import json, re, sys, unicodedata, urllib.parse, urllib.request
from datetime import date

S, OUT, REVIEW = sys.argv[1], sys.argv[2], sys.argv[3]
L = lambda n: json.load(open(f'{S}/{n}', encoding='utf8'))
s1, wd, wp, old = L('stage1.json'), L('stage2.json'), L('stage3.json'), L('old_data.json')
INTL = L('intl_recent.json')  # cricsheet id -> {international side: last match date}
AFG = L('afg_check.json')  # Afghanistan internationals are missing from Cricsheet; checked on Wikipedia
ACTIVE_SINCE = '2025-01-01'
BUILT = date.today().isoformat()

COUNTRY = {'India': 'IND', 'Australia': 'AUS', 'England': 'ENG', 'South Africa': 'SA', 'New Zealand': 'NZ',
           'West Indies': 'WI', 'Sri Lanka': 'SL', 'Afghanistan': 'AFG', 'Bangladesh': 'BAN', 'Ireland': 'IRE',
           'Zimbabwe': 'ZIM', 'Netherlands': 'NED', 'Scotland': 'SCO', 'Nepal': 'NEP', 'Pakistan': 'PAK',
           'United States of America': 'USA', 'United States': 'USA', 'Namibia': 'NAM', 'Singapore': 'SIN',
           'Canada': 'CAN', 'Oman': 'OMA', 'United Arab Emirates': 'UAE', 'Germany': 'GER', 'ICC World XI': None,
           'Asia XI': None, 'World XI': None, 'Africa XI': None}
CARIB = {'Jamaica', 'Trinidad and Tobago', 'Barbados', 'Guyana', 'Antigua and Barbuda', 'Saint Lucia', 'Grenada',
         'Saint Kitts and Nevis', 'Saint Vincent and the Grenadines', 'Dominica'}

# Full names for the few recent uncapped players Wikidata does not know yet (by ESPNcricinfo id).
NAME_FIX = {'1175456': 'Priyansh Arya', '1460529': 'Digvesh Singh Rathi', '1449074': 'Vipraj Nigam',
            '851261': 'Anmolpreet Singh', '1327722': 'Ravichandran Smaran', '1403153': 'Arshin Kulkarni',
            '1385640': 'Lhuan-dre Pretorius', '1421992': 'Danish Malewar', '1460372': 'Tejasvi Dahiya',
            '1339031': 'Kunal Singh Rathore', '1515046': 'Brijesh Sharma', '1512089': 'Shivang Kumar',
            '1515186': 'Yash Raj Punja', '1449085': 'Abhinandan Singh', '1454586': 'Krish Bhagat',
            '1079847': 'Mayank Rawat', '1461577': 'Ravi Singh'}

def norm(n):
    n = unicodedata.normalize('NFKD', n).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z]', '', n)

old_by = {norm(p['name']): p for p in old['players']}
OLD_ALIAS = {'digveshsinghrathi': 'digveshrathi', 'varunchakravarthy': 'varunchakaravarthy', 'vyshakvijaykumar': 'vijaykumarvyshak', 'vaibhavsooryavanshi': 'vaibhavsuryavanshi'}

def slugify(n):
    n = unicodedata.normalize('NFKD', n).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', '-', n).strip('-')

def country_code(o, w):
    """Most recent international side; else Wikidata sporting country / citizenship; else India."""
    sides = sorted(((d, s) for s, d in INTL.get(o['cricsheet_id'], {}).items() if COUNTRY.get(s)), reverse=True)
    if sides:
        return COUNTRY[sides[0][1]]
    a = AFG.get(o['cricinfo_id'])
    if a and a.get('infobox_country') in COUNTRY:
        return COUNTRY[a['infobox_country']]
    for key in ('sport_country', 'citizenship'):
        for c in (w or {}).get(key, []):
            if c in CARIB:
                return 'WI'
            if COUNTRY.get(c):
                return COUNTRY[c]
    return 'IND'

def bowl_kind(style):
    s = (style or '').lower()
    if re.search(r'fast|medium|seam|pace', s):
        return 'PACE'
    if re.search(r'break|spin|orthodox|chinaman|googly|leg|off|wrist|slow', s):
        return 'SPIN'
    return None

def role_of(o, info):
    """Returns (game role, source)."""
    r = ((info or {}).get('role') or '').lower()
    kind = bowl_kind((info or {}).get('bowling'))
    if r:
        if 'keeper' in r or 'wicket' in r:
            return 'WK', 'wikipedia infobox'
        if 'all' in r:
            return 'AR', 'wikipedia infobox'
        if 'bowl' in r:
            return (kind or 'PACE'), 'wikipedia infobox' + ('' if kind else ' (pace assumed)')
        if 'bat' in r:
            return 'BAT', 'wikipedia infobox'
    m = max(1, o['ipl_matches'])
    bpm, rpm = o['balls_bowled'] / m, o['runs'] / m
    if o['stumpings'] >= 1:
        return 'WK', 'ipl stats'
    if bpm >= 12 and rpm < 12:
        return (kind or 'PACE'), 'ipl stats' + ('' if kind else ' (pace assumed)')
    if bpm >= 6:
        return 'AR', 'ipl stats'
    return 'BAT', 'ipl stats'

PRIMARY = {'BAT': 'Batter', 'WK': 'Wicketkeeper', 'AR': 'All-rounder', 'PACE': 'Bowler', 'SPIN': 'Bowler'}

def base_price(capped, m):
    if capped:
        return 200 if m >= 60 else 150 if m >= 25 else 100 if m >= 10 else 75
    return 50 if m >= 25 else 30

def mega_set(role, capped):
    if capped:
        return {'BAT': 'BA3', 'WK': 'WK3', 'AR': 'AL3', 'PACE': 'FA3', 'SPIN': 'SP3'}[role]
    return {'BAT': 'UB', 'WK': 'UB', 'AR': 'UA', 'PACE': 'UP', 'SPIN': 'US'}[role]

players, review, used_slugs, matched_old = [], [], set(), set()
for o in s1:
    cid = o['cricinfo_id']
    w, info = wd.get(cid), wp.get(cid)
    base_rec = {'cricsheet_id': o['cricsheet_id'], 'cricinfo_id': cid, 'short_name': o['short_name'],
                'ipl_teams': o['ipl_teams'], 'ipl_seasons': o['ipl_seasons'], 'ipl_matches': o['ipl_matches'],
                'last_ipl_match': o['last_ipl_match'], 'last_pro_match': o['last_pro_match']}
    if not o['last_pro_match']:
        review.append({**base_rec, 'name': (w or {}).get('label') or NAME_FIX.get(cid) or o['short_name'],
                       'reason': f'No professional match found on or after {ACTIVE_SINCE} in Cricsheet data; '
                                 'may be retired or playing only first-class/List A cricket that Cricsheet does not cover'})
        continue
    title = (info or {}).get('title')
    label = (w or {}).get('label')
    name = NAME_FIX.get(cid) or (re.sub(r'\s*\([^)]*\)$', '', title) if title else None) or label
    name = name or o['short_name']
    oldp = old_by.get(norm(name)) or old_by.get(OLD_ALIAS.get(norm(name), ''))
    afg = AFG.get(cid) or {}
    capped = bool(o['intl_teams']) or bool(afg.get('debuts'))
    country = country_code(o, w)
    if oldp:
        matched_old.add(oldp['name'])
        role, role_src = oldp['role'], 'existing game data'
    else:
        role, role_src = role_of(o, info)
    photo = (info or {}).get('photo') or {}
    has_photo = bool(photo.get('thumb') and photo.get('license'))
    slug = slugify(name)
    if slug in used_slugs:
        slug += '-' + o['cricsheet_id']
    used_slugs.add(slug)
    players.append({
        'name': name, 'slug': slug, 'country': country, 'overseas': country != 'IND',
        'role': role, 'primary_role': PRIMARY[role], 'role_source': role_src,
        'category': ('Overseas' if country != 'IND' else 'Indian') + ' · ' + ('Capped' if capped else 'Uncapped'),
        'capped': capped,
        'batting_style': (info or {}).get('batting'), 'bowling_style': (info or {}).get('bowling'),
        'ipl_teams': o['ipl_teams'], 'ipl_seasons': [int(s) for s in o['ipl_seasons']],
        'ipl_matches': o['ipl_matches'],
        'professional_status': f"Active: last professional match {o['last_pro_match']}",
        'eligibility': 'eligible',
        'base': oldp['base'] if oldp else base_price(capped, o['ipl_matches']),
        'set': oldp['set'] if oldp else mega_set(role, capped),
        'photo': photo.get('thumb') if has_photo else None,
        'photo_source': photo.get('page') if has_photo else None,
        'photo_license': ({'license': photo.get('license'), 'license_url': photo.get('license_url'),
                           'author': photo.get('artist')} if has_photo else None),
        'verification': {
            'ipl_record': 'verified: Cricsheet IPL scorecards 2008-2026',
            'active_status': f'verified: played on {o["last_pro_match"]} (Cricsheet); later retirement announcements are not detected',
            'name': 'verified: Wikipedia/Wikidata' if (title or label) else ('checked by hand' if NAME_FIX.get(cid) else 'unverified: scorecard short name'),
            'country': 'most recent international side (Cricsheet)' if INTL.get(o['cricsheet_id']) else
                       ('Wikipedia infobox' if afg else ('Wikidata' if w else 'assumed Indian (uncapped, no record)')),
            'capped': 'Cricsheet international scorecards' if o['intl_teams'] else
                      ('Wikipedia infobox debut dates (Afghanistan matches are not in Cricsheet)' if afg.get('debuts') else 'no international match found'),
            'role': role_src,
        },
        'cricinfo_id': cid, 'cricsheet_id': o['cricsheet_id'],
    })

# Old game players that are not in the eligible list
dropped = [p['name'] for p in old['players'] if p['name'] not in matched_old]

# Order: old sets first (keeps Quick/Full the same), then new sets; within a set by base price then matches.
ORDER = [s['id'] for s in old['sets']] + ['BA3', 'WK3', 'AL3', 'FA3', 'SP3', 'UB', 'UA', 'UP', 'US']
players.sort(key=lambda p: (ORDER.index(p['set']), -p['base'], -p['ipl_matches'], p['name']))
for i, p in enumerate(players, 1):
    p['id'] = i
json.dump({'built': BUILT, 'active_since': ACTIVE_SINCE,
           'sources': {'ipl_and_activity': 'Cricsheet (cricsheet.org), Open Data Commons Attribution License',
                       'names_countries': 'Wikidata (CC0)', 'roles': 'English Wikipedia infoboxes / IPL stats',
                       'photos': 'Wikimedia Commons (licence per photo)'},
           'players': players}, open(OUT, 'w', encoding='utf8'), indent=1, ensure_ascii=False)
json.dump({'built': BUILT, 'not_eligible_or_needs_review': review, 'old_game_players_dropped': dropped},
          open(REVIEW, 'w', encoding='utf8'), indent=1, ensure_ascii=False)
from collections import Counter
print('eligible:', len(players), '| review:', len(review), '| dropped old:', dropped)
print('roles:', Counter(p['role'] for p in players), '| overseas:', sum(p['overseas'] for p in players),
      '| capped:', sum(p['capped'] for p in players), '| photos:', sum(1 for p in players if p['photo']))
print('sets:', Counter(p['set'] for p in players))
print('pace assumed:', [p['name'] for p in players if 'assumed' in p['role_source']])
print('unverified names:', [p['name'] for p in players if p['verification']['name'].startswith('unverified')])
