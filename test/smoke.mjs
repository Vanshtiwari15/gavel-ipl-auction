// End-to-end smoke test: boots the server and plays a short 2-player auction over real sockets.
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';

const PORT = 3999;
const RULE_PORT = 3998;
let URL = `http://localhost:${RULE_PORT}`;
const boot = (port, env = {}) => {
  const p = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: port, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res) => p.stdout.on('data', (d) => d.toString().includes('running') && res(p)));
};
// real rules (all 10 teams needed) for one check; MIN_TEAMS=1 so the main flow can run with 2 players
const ruleServer = await boot(RULE_PORT);
const server = await boot(PORT, { MIN_TEAMS: '1' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function client(token) {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  s.state = null;
  s.on('state', (st) => (s.state = st));
  s.call = (ev, p = {}) => new Promise((r) => s.emit(ev, p, r));
  s.token = token;
  return new Promise((r) => s.on('connect', () => r(s)));
}
const until = async (fn, ms = 15000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout waiting for condition');
    await sleep(25);
  }
};

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

try {
  {
    const h = await client('tokenRULEhostxxxxx');
    const r = await h.call('room:create', { name: 'Host', token: h.token });
    assert.ok((await h.call('team:pick', { teamId: 'CSK' })).ok);
    const refused = await h.call('start');
    assert.equal(refused.ok, false);
    assert.match(refused.error, /All 10 teams/);
    assert.equal(h.state?.minTeams ?? 10, 10);
    h.disconnect();
    ok(`host cannot start before all 10 teams join (room ${r.code})`);
  }
  URL = `http://localhost:${PORT}`;

  const a = await client('tokenAAAAAAAAAAAA');
  const b = await client('tokenBBBBBBBBBBBB');

  const created = await a.call('room:create', { name: 'Alice', token: a.token });
  assert.ok(created.ok);
  const code = created.code;
  assert.match(code, /^[A-Z]{6}$/);
  ok('host creates a room');

  const bad = await b.call('room:join', { code: 'ZZZZZZ', name: 'Bob', token: b.token });
  assert.equal(bad.ok, false);
  ok('joining a missing room fails cleanly');

  const joined = await b.call('room:join', { code, name: 'Bob', token: b.token });
  assert.ok(joined.ok);
  await until(() => a.state?.members.length === 2);
  ok('second player joins');

  assert.ok((await a.call('team:pick', { teamId: 'CSK' })).ok);
  const clash = await b.call('team:pick', { teamId: 'CSK' });
  assert.equal(clash.ok, false);
  assert.ok((await b.call('team:pick', { teamId: 'MI' })).ok);
  ok('team picking with conflict protection');

  assert.equal((await b.call('settings', { bidTimer: 5 })).ok, false);
  assert.ok((await a.call('settings', { bidTimer: 5, squadMax: 11, purse: 6000 })).ok);
  await until(() => b.state.settings.bidTimer === 5 && b.state.teams[0].purse === 6000);
  ok('only host can change settings');

  assert.equal((await b.call('start')).ok, false);
  assert.ok((await a.call('start')).ok);
  await until(() => b.state.phase === 'auction' && b.state.current);
  ok('host starts auction');

  const base = a.state.current.nextBid;
  const lowBid = await a.call('bid', { amount: base - 5 });
  assert.equal(lowBid.ok, false);
  assert.ok((await a.call('bid', { amount: base })).ok);
  const dup = await a.call('bid', { amount: base + 50 });
  assert.equal(dup.ok, false, 'cannot outbid yourself');
  const race = await b.call('bid', { amount: base });
  assert.equal(race.ok, false, 'stale amount rejected');
  const nextAmt = b.state.current.nextBid;
  assert.ok(nextAmt > base);
  assert.ok((await b.call('bid', { amount: nextAmt })).ok);
  ok('bid validation: minimum, self-outbid, stale race');

  // reconnect B with the same token: same seat, same team, bid still standing
  const bId = b.state.members.find((m) => m.name === 'Bob').id;
  b.disconnect();
  await until(() => a.state.members.find((m) => m.id === bId)?.online === false);
  const b2 = await client('tokenBBBBBBBBBBBB');
  const rj = await b2.call('room:join', { code, token: b2.token });
  assert.ok(rj.ok);
  assert.equal(rj.you, bId);
  await until(() => b2.state?.current?.bidder === 'MI');
  ok('reconnect restores seat, team and leading bid');

  // pause freezes the clock
  assert.ok((await a.call('pause')).ok);
  await until(() => a.state.paused);
  const frozen = a.state.current.remaining;
  assert.ok(frozen > 0);
  await sleep(1200);
  assert.equal(a.state.current.status, 'bidding');
  assert.equal((await b2.call('bid', { amount: 99999 })).ok, false);
  assert.ok((await a.call('resume')).ok);
  await until(() => !a.state.paused);
  ok('pause/resume freezes the timer');

  // let the timer run out -> sold to MI
  const pid = a.state.current.playerId;
  await until(() => a.state.current?.status === 'sold', 12000);
  const mi = a.state.teams.find((t) => t.id === 'MI');
  assert.equal(mi.squad[0].playerId, pid);
  assert.equal(mi.purse, 6000 - nextAmt);
  ok('timer expiry sells to highest bidder and deducts purse');

  // next player arrives automatically; host hammers with no bids -> unsold
  await until(() => a.state.current?.status === 'bidding' && a.state.current.playerId !== pid);
  const p2 = a.state.current.playerId;
  assert.ok((await a.call('hammer')).ok);
  await until(() => a.state.unsold.includes(p2));
  ok('hammer with no bids marks unsold');

  // spectator joins mid-auction and claims a free team
  const c = await client('tokenCCCCCCCCCCCC');
  assert.ok((await c.call('room:join', { code, name: 'Cara', token: c.token })).ok);
  assert.ok((await c.call('team:pick', { teamId: 'RCB' })).ok);
  await until(() => a.state.teams.find((t) => t.id === 'RCB').ownerId);
  ok('late joiner can claim a free team mid-auction');

  // chat broadcast
  const got = new Promise((r) => c.once('chat', r));
  await a.call('chat', { text: 'hello <b>world</b>' });
  assert.equal((await got).text, 'hello <b>world</b>');
  ok('chat broadcasts');

  assert.ok((await a.call('end')).ok);
  await until(() => b2.state.phase === 'results');
  assert.equal(b2.state.sold.length, 1);
  ok('host ends auction -> results');

  assert.ok((await a.call('lobby')).ok);
  await until(() => b2.state.phase === 'lobby' && b2.state.sold.length === 0);
  assert.equal(b2.state.teams.find((t) => t.id === 'MI').ownerId, bId);
  ok('new auction keeps players and their teams');

  // all 10 franchises taken -> countdown; a team freed -> cancelled; refilled -> auto-starts
  const rest = ['KKR', 'SRH', 'RR', 'DC', 'PBKS', 'GT', 'LSG'];
  const extra = [];
  for (const [i, team] of rest.entries()) {
    const s = await client(`tokenEXTRA${i}xxxxxxx`);
    assert.ok((await s.call('room:join', { code, name: `P${i}`, token: s.token })).ok);
    assert.ok((await s.call('team:pick', { teamId: team })).ok);
    extra.push(s);
  }
  await until(() => a.state.autoStartAt);
  assert.equal(a.state.phase, 'lobby');
  ok('all 10 teams picked starts a countdown');
  assert.ok((await extra[0].call('team:release')).ok);
  await until(() => !a.state.autoStartAt);
  ok('freeing a team cancels the countdown');
  assert.ok((await extra[0].call('team:pick', { teamId: 'KKR' })).ok);
  await until(() => a.state.phase === 'auction', 14000);
  ok('auction auto-starts when the countdown ends');

  for (const s of [a, b2, c, ...extra]) s.disconnect();
  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error('\nFAILED after', passed, 'checks:', e);
  process.exitCode = 1;
} finally {
  server.kill();
  ruleServer.kill();
}
