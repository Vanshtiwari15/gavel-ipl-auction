"""Stage 1: every man who played an official IPL match, with IPL teams/seasons/matches/stats,
whether he played any professional match on or after 2025-01-01, and whether he is capped.
Reads Cricsheet JSON folders; writes stage1.json."""
import csv, glob, json, os, sys
from collections import defaultdict

X = sys.argv[1]  # .../cricsheet/x
OUT = sys.argv[2]

TEAM = {
    'Chennai Super Kings': 'CSK', 'Mumbai Indians': 'MI', 'Royal Challengers Bangalore': 'RCB',
    'Royal Challengers Bengaluru': 'RCB', 'Kolkata Knight Riders': 'KKR', 'Sunrisers Hyderabad': 'SRH',
    'Rajasthan Royals': 'RR', 'Delhi Daredevils': 'DC', 'Delhi Capitals': 'DC', 'Kings XI Punjab': 'PBKS',
    'Punjab Kings': 'PBKS', 'Gujarat Titans': 'GT', 'Lucknow Super Giants': 'LSG',
    'Deccan Chargers': 'Deccan Chargers', 'Gujarat Lions': 'Gujarat Lions',
    'Kochi Tuskers Kerala': 'Kochi Tuskers Kerala', 'Pune Warriors': 'Pune Warriors',
    'Rising Pune Supergiant': 'Rising Pune Supergiant', 'Rising Pune Supergiants': 'Rising Pune Supergiant',
}

p = defaultdict(lambda: {'teams': set(), 'seasons': set(), 'matches': 0, 'runs': 0, 'balls_faced': 0,
                         'balls_bowled': 0, 'wickets': 0, 'stumpings': 0, 'names': set(), 'last_ipl': ''})

def season_of(info):
    s = str(info['season'])
    return s.split('/')[0] if '/' in s else s

for f in glob.glob(os.path.join(X, 'ipl_json', '*.json')):
    m = json.load(open(f, encoding='utf8'))
    info = m['info']
    reg = info['registry']['people']
    date = info['dates'][0]
    season = date[:4]
    for team, plist in info['players'].items():
        for name in plist:
            pid = reg[name]
            r = p[pid]
            r['teams'].add(TEAM[team]); r['seasons'].add(season); r['matches'] += 1; r['names'].add(name)
            r['last_ipl'] = max(r['last_ipl'], date)
    for inn in m.get('innings', []):
        for ov in inn.get('overs', []):
            for d in ov['deliveries']:
                b = reg.get(d['batter']); bw = reg.get(d['bowler'])
                if b:
                    p[b]['runs'] += d['runs']['batter']
                    if 'wides' not in d.get('extras', {}):
                        p[b]['balls_faced'] += 1
                if bw:
                    ex = d.get('extras', {})
                    if 'wides' not in ex and 'noballs' not in ex:
                        p[bw]['balls_bowled'] += 1
                for w in d.get('wickets', []):
                    if w['kind'] not in ('run out', 'retired hurt', 'retired out', 'obstructing the field') and bw:
                        p[bw]['wickets'] += 1
                    if w['kind'] == 'stumped':
                        for fl in w.get('fielders', []):
                            fid = reg.get(fl.get('name', ''))
                            if fid:
                                p[fid]['stumpings'] += 1

def people_in(folder, since=None):
    """ids -> {last date, teams played for (international side names)}"""
    seen = {}
    for f in glob.glob(os.path.join(X, folder, '*.json')):
        info = json.load(open(f, encoding='utf8'))['info']
        date = info['dates'][-1]
        if since and date < since:
            continue
        reg = info['registry']['people']
        for team, plist in info['players'].items():
            for name in plist:
                pid = reg[name]
                e = seen.setdefault(pid, {'last': '', 'teams': set(), 'events': set()})
                e['last'] = max(e['last'], date); e['teams'].add(team)
                ev = (info.get('event') or {}).get('name')
                if ev:
                    e['events'].add(ev)
    return seen

recent = {}
for folder in ('2025_male_json', '2026_male_json'):
    for pid, e in people_in(folder, since='2025-01-01').items():
        r = recent.setdefault(pid, {'last': '', 'events': set()})
        r['last'] = max(r['last'], e['last']); r['events'] |= e['events']

intl = {}
for folder in ('tests_male_json', 'odis_male_json', 't20s_male_json'):
    for pid, e in people_in(folder).items():
        r = intl.setdefault(pid, {'teams': set(), 'last': ''})
        r['teams'] |= e['teams']; r['last'] = max(r['last'], e['last'])

people = {}
with open(os.path.join(X, '..', 'people.csv'), encoding='utf8') as fh:
    for row in csv.DictReader(fh):
        people[row['identifier']] = row

out = []
for pid, r in p.items():
    pr = people.get(pid, {})
    out.append({
        'cricsheet_id': pid,
        'short_name': pr.get('unique_name') or sorted(r['names'])[0],
        'cricinfo_id': pr.get('key_cricinfo') or None,
        'ipl_teams': sorted(r['teams']),
        'ipl_seasons': sorted(r['seasons']),
        'ipl_matches': r['matches'],
        'last_ipl_match': r['last_ipl'],
        'runs': r['runs'], 'balls_faced': r['balls_faced'],
        'balls_bowled': r['balls_bowled'], 'wickets': r['wickets'], 'stumpings': r['stumpings'],
        'last_pro_match': recent.get(pid, {}).get('last'),
        'recent_events': sorted(recent.get(pid, {}).get('events', [])),
        'intl_teams': sorted(intl.get(pid, {}).get('teams', [])),
        'last_intl_match': intl.get(pid, {}).get('last') or None,
    })
out.sort(key=lambda x: -x['ipl_matches'])
json.dump(out, open(OUT, 'w', encoding='utf8'), indent=1)
act = [o for o in out if o['last_pro_match']]
print('IPL players:', len(out), '| played since 2025-01-01:', len(act),
      '| capped among active:', sum(1 for o in act if o['intl_teams']),
      '| no cricinfo id among active:', sum(1 for o in act if not o['cricinfo_id']))
