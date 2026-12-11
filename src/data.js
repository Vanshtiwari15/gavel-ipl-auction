// Game data: franchises, auction sets and the player pool.
// Prices are in lakhs (100 L = 1 Cr).
//
// The player pool lives in src/players.json: every man who has played at least one official IPL
// match and has played professional cricket on or after 1 Jan 2025. It is built from Cricsheet
// scorecards, Wikidata and Wikipedia by the scripts in scripts/players/ (see the README).
// Players who did not pass the eligibility check are listed in src/players-review.json.

const TEAMS = [
  { id: 'CSK', name: 'Chennai Super Kings', color: '#F9CD05', text: '#1a1a1a' },
  { id: 'MI', name: 'Mumbai Indians', color: '#004BA0', text: '#ffffff' },
  { id: 'RCB', name: 'Royal Challengers Bengaluru', color: '#D1111B', text: '#ffffff' },
  { id: 'KKR', name: 'Kolkata Knight Riders', color: '#3A225D', text: '#F2C14E' },
  { id: 'SRH', name: 'Sunrisers Hyderabad', color: '#FF822A', text: '#1a1a1a' },
  { id: 'RR', name: 'Rajasthan Royals', color: '#EA1A85', text: '#ffffff' },
  { id: 'DC', name: 'Delhi Capitals', color: '#17479E', text: '#ffffff' },
  { id: 'PBKS', name: 'Punjab Kings', color: '#ED1B24', text: '#ffffff' },
  { id: 'GT', name: 'Gujarat Titans', color: '#1B2133', text: '#D6B46B' },
  { id: 'LSG', name: 'Lucknow Super Giants', color: '#0A7CC4', text: '#ffffff' },
];

// Order in which sets go under the hammer. `pool` is the smallest player pool a set belongs to:
// quick ⊂ full ⊂ mega. (`quick` is kept for older clients.)
const SETS = [
  { id: 'M1', name: 'Marquee Set 1', pool: 'quick' },
  { id: 'M2', name: 'Marquee Set 2', pool: 'quick' },
  { id: 'BA1', name: 'Capped Batters', pool: 'quick' },
  { id: 'AL1', name: 'Capped All-rounders', pool: 'quick' },
  { id: 'WK1', name: 'Capped Wicket-keepers', pool: 'quick' },
  { id: 'FA1', name: 'Capped Fast Bowlers', pool: 'quick' },
  { id: 'SP1', name: 'Capped Spinners', pool: 'quick' },
  { id: 'BA2', name: 'Batters II', pool: 'full' },
  { id: 'AL2', name: 'All-rounders II', pool: 'full' },
  { id: 'WK2', name: 'Wicket-keepers II', pool: 'full' },
  { id: 'FA2', name: 'Fast Bowlers II', pool: 'full' },
  { id: 'SP2', name: 'Spinners II', pool: 'full' },
  { id: 'UC', name: 'Uncapped Indians', pool: 'full' },
  { id: 'BA3', name: 'Capped Batters III', pool: 'mega' },
  { id: 'WK3', name: 'Capped Wicket-keepers III', pool: 'mega' },
  { id: 'AL3', name: 'Capped All-rounders III', pool: 'mega' },
  { id: 'FA3', name: 'Capped Fast Bowlers III', pool: 'mega' },
  { id: 'SP3', name: 'Capped Spinners III', pool: 'mega' },
  { id: 'UB', name: 'Uncapped Batters & Keepers', pool: 'mega' },
  { id: 'UA', name: 'Uncapped All-rounders', pool: 'mega' },
  { id: 'UP', name: 'Uncapped Fast Bowlers', pool: 'mega' },
  { id: 'US', name: 'Uncapped Spinners', pool: 'mega' },
].map((s) => ({ ...s, quick: s.pool === 'quick' }));

const POOL_RANK = { quick: 0, full: 1, mega: 2 };
const inPool = (set, pool) => POOL_RANK[set.pool] <= (POOL_RANK[pool] ?? 0);

const DB = require('./players.json');
const SET_IDS = new Set(SETS.map((s) => s.id));
for (const p of DB.players) {
  if (!SET_IDS.has(p.set)) throw new Error(`players.json: ${p.name} has unknown set ${p.set}`);
}

// Full records (all fields, for the database and tools) ...
const PLAYER_RECORDS = DB.players;
// ... and the slim version the game and the browser use.
const PLAYERS = DB.players.map((p) => ({
  id: p.id,
  name: p.name,
  role: p.role,
  country: p.country,
  base: p.base,
  set: p.set,
  overseas: p.overseas,
  capped: p.capped,
  photo: p.photo,
  iplMatches: p.ipl_matches,
  iplTeams: p.ipl_teams,
  iplSeasons: p.ipl_seasons.length ? [p.ipl_seasons[0], p.ipl_seasons[p.ipl_seasons.length - 1]] : [],
}));

const PLAYER_BY_ID = new Map(PLAYERS.map((p) => [p.id, p]));
const TEAM_IDS = TEAMS.map((t) => t.id);

module.exports = { TEAMS, TEAM_IDS, SETS, PLAYERS, PLAYER_BY_ID, PLAYER_RECORDS, inPool };
