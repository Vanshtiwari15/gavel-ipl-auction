// Bot mode: one friend + 9 bots over real sockets, with the real "all 10 teams" rule.
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = 3997;
const URL = `http://localhost:${PORT}`;
const server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT, MIN_TEAMS: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => server.stdout.on('data', (d) => d.toString().includes('running') && res()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function client(token) {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  s.state = null;
  s.chat = [];
  s.on('state', (st) => (s.state = st));
  s.on('chat', (m) => s.chat.push(m));
  s.call = (ev, p = {}) => new Promise((r) => s.emit(ev, p, r));
  s.token = token;
  return new Promise((r) => s.on('connect', () => r(s)));
}
const until = async (fn, ms = 30000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout waiting for condition');
    await sleep(25);
  }
};
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const bots = (st) => st.members.filter((m) => m.bot);

try {
  // valuations are sane: stars are worth more than fringe players, and nobody bids past the purse
  {
    const { quality, FAIR } = require('../src/bots.js');
    const { PLAYERS } = require('../src/data.js');
    const byName = (n) => PLAYERS.find((p) => p.name === n);
    const star = byName('Jasprit Bumrah') || PLAYERS.find((p) => p.set === 'M1');
    const fringe = PLAYERS.filter((p) => p.base === 30).sort((a, b) => a.iplMatches - b.iplMatches)[0];
    assert.ok(quality(star) > 0.8 && quality(fringe) < 0.3);
    assert.ok(FAIR.get(star.id) > 10 * FAIR.get(fringe.id));
    ok('bots rate stars far above fringe players');
  }

  const a = await client('tokenBOTSAAAAAAAA');
  const created = await a.call('room:create', { name: 'Alice', token: a.token, bots: true });
  assert.ok(created.ok);
  await until(() => a.state);
  assert.equal(a.state.settings.bots, true);
  ok('"fill with bots" ticked on the home page turns bot mode on');

  assert.equal((await a.call('start')).ok, false); // must own a team first
  assert.ok((await a.call('team:pick', { teamId: 'CSK' })).ok);
  assert.ok((await a.call('settings', { bidTimer: 5 })).ok);
  assert.ok((await a.call('start')).ok);
  await until(() => a.state.phase === 'auction');
  assert.equal(bots(a.state).length, 9);
  assert.ok(a.state.teams.every((t) => t.ownerId));
  assert.ok(bots(a.state).every((b) => b.online && b.style));
  ok('one friend can start: 9 bots take the empty franchises');

  // bots bid on their own
  await until(() => a.state.current?.history.some((h) => h.teamId !== 'CSK'));
  ok('bots bid on players');

  // a human can outbid the bots and the bots answer back or let it go
  const before = a.state.current.playerId;
  const r = await a.call('bid', { amount: a.state.current.nextBid });
  assert.ok(r.ok || /Someone bid first|already/.test(r.error));
  await until(() => a.state.sold.length + a.state.unsold.length >= 2, 150000);
  for (const s of a.state.sold) {
    const team = a.state.teams.find((t) => t.id === s.teamId);
    assert.ok(team.purse >= 0);
  }
  assert.ok(a.state.sold.some((s) => s.teamId !== 'CSK'));
  ok(`lots are sold to bots (${a.state.sold.length} sold so far; first lot ${before})`);

  // a late friend takes over a bot's team
  const b = await client('tokenBOTSBBBBBBBB');
  assert.ok((await b.call('room:join', { code: created.code, name: 'Bob', token: b.token })).ok);
  const mi = a.state.teams.find((t) => t.id === 'MI');
  const squad = mi.squad.length;
  assert.ok((await b.call('team:pick', { teamId: 'MI' })).ok);
  await until(() => bots(b.state).length === 8);
  const miNow = b.state.teams.find((t) => t.id === 'MI');
  assert.equal(b.state.members.find((m) => m.id === miNow.ownerId).name, 'Bob');
  assert.ok(miNow.squad.length >= squad);
  ok('a friend who arrives late takes over a bot team, squad and purse');

  // a friend who leaves mid-auction is replaced by a bot
  await b.call('leave');
  await until(() => bots(a.state).length === 9 && a.state.teams.find((t) => t.id === 'MI').ownerId);
  ok('a friend who leaves mid-auction hands the team to a bot');

  // bots never play on alone
  a.disconnect();
  const watcher = await client('tokenBOTSWATCHXXX');
  assert.ok((await watcher.call('room:join', { code: created.code, name: 'Watcher', token: watcher.token })).ok);
  await until(() => watcher.state?.paused);
  assert.equal(watcher.state.pauseReason, 'Everyone disconnected');
  ok('auction pauses when every human team owner is gone');

  // back to the lobby: bots leave, setting stays
  const a2 = await client(a.token);
  assert.ok((await a2.call('room:join', { code: created.code, token: a.token })).ok);
  await until(() => a2.state?.hostId === a2.state?.members.find((m) => m.name === 'Alice')?.id, 30000);
  assert.ok((await a2.call('end')).ok);
  await until(() => a2.state.phase === 'results');
  assert.ok((await a2.call('lobby')).ok);
  await until(() => a2.state.phase === 'lobby');
  assert.equal(bots(a2.state).length, 0);
  assert.equal(a2.state.settings.bots, true);
  ok('a new auction starts without bots in the lobby; they rejoin at the next start');

  console.log(`\n${passed} bot checks passed`);
  process.exitCode = 0;
} catch (e) {
  console.error('\nFAILED:', e);
  process.exitCode = 1;
} finally {
  server.kill();
  setTimeout(() => process.exit(process.exitCode), 100);
}
