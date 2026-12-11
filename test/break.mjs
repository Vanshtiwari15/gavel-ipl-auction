// Strategic break: after every BREAK_EVERY players the auction stops for BREAK_MS, then carries on.
// Runs a server with a break every 2 players and a 2-second break so the test is quick.
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';

const PORT = 3997;
const server = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT, MIN_TEAMS: '1', BREAK_EVERY: '2', BREAK_MS: '2000' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((res) => server.stdout.on('data', (d) => d.toString().includes('running') && res()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout waiting for condition');
    await sleep(25);
  }
};
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

const connect = (token) =>
  new Promise((r) => {
    const s = io(`http://localhost:${PORT}`, { transports: ['websocket'], forceNew: true });
    s.state = null;
    s.events = [];
    s.on('state', (st) => (s.state = st));
    s.on('evt', (e) => s.events.push(e));
    s.call = (ev, p = {}) => new Promise((res) => s.emit(ev, p, res));
    s.token = token;
    s.on('connect', () => r(s));
  });

try {
  const h = await connect('tokenBRKhostxxxxxx');
  const g = await connect('tokenBRKguestxxxxx');
  const { code } = await h.call('room:create', { name: 'Host', token: h.token });
  await g.call('room:join', { code, name: 'Guest', token: g.token });
  await h.call('team:pick', { teamId: 'CSK' });
  await h.call('settings', { shuffle: false });
  assert.ok((await h.call('start')).ok);
  await until(() => h.state?.phase === 'auction' && h.state.current?.status === 'bidding');

  // player 1 goes unsold: no break yet
  await h.call('hammer');
  await until(() => h.state.current?.status === 'bidding' && h.state.done === 1);
  assert.equal(h.state.breakUntil, null);
  ok('no break after the first player');

  // player 2 sold: break starts after the reveal
  const p2 = h.state.current.playerId;
  assert.ok((await h.call('bid', { amount: h.state.current.nextBid })).ok);
  await h.call('hammer');
  await until(() => h.state.breakUntil);
  assert.equal(h.state.done, 2);
  assert.equal(h.state.current.playerId, p2, 'the last player stays on screen during the break');
  assert.ok(h.events.some((e) => e.type === 'break'), 'break event sent');
  assert.ok(h.state.breakUntil - h.state.breakStartedAt === 2000);
  ok('break starts after every 2nd player and is announced');

  assert.equal((await h.call('bid', { amount: 500 })).ok, false);
  assert.equal((await g.call('break:end')).ok, false);
  ok('no bidding during the break, and only the host can end it');

  // the break ends by itself
  await until(() => !h.state.breakUntil && h.state.current?.status === 'bidding', 6000);
  assert.notEqual(h.state.current.playerId, p2);
  ok('auction carries on by itself when the break time is up');

  // next break: host ends it early
  await h.call('hammer');
  await until(() => h.state.done === 3 && h.state.current?.status === 'bidding');
  await h.call('hammer');
  await until(() => h.state.breakUntil);
  assert.ok((await h.call('break:end')).ok);
  await until(() => !h.state.breakUntil && h.state.current?.status === 'bidding', 2000);
  ok('host can end the break early');

  h.disconnect();
  g.disconnect();
  console.log(`\n${passed} break checks passed`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  server.kill();
}
