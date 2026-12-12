// Voice chat signalling: the server lists who is in voice, passes signals only between people in
// voice in the same room, and tells the others when someone leaves. (The audio itself goes
// browser to browser and is checked in a real browser, not here.)
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';

const PORT = 3996;
const server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => server.stdout.on('data', (d) => d.toString().includes('running') && res()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout waiting for condition');
    await sleep(20);
  }
};
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const connect = (token) =>
  new Promise((r) => {
    const s = io(`http://localhost:${PORT}`, { transports: ['websocket'], forceNew: true });
    Object.assign(s, { state: null, signals: [], left: [], token });
    s.on('state', (st) => (s.state = st));
    s.on('voice:signal', (m) => s.signals.push(m));
    s.on('voice:left', (m) => s.left.push(m.id));
    s.call = (ev, p = {}) => new Promise((res) => s.emit(ev, p, res));
    s.on('connect', () => r(s));
  });

try {
  const a = await connect('tokenVOICEaaaaaaaa');
  const b = await connect('tokenVOICEbbbbbbbb');
  const c = await connect('tokenVOICEcccccccc');
  const other = await connect('tokenVOICEdddddddd');
  const { code } = await a.call('room:create', { name: 'Ann', token: a.token });
  await b.call('room:join', { code, name: 'Ben', token: b.token });
  await c.call('room:join', { code, name: 'Cat', token: c.token });
  const { code: code2 } = await other.call('room:create', { name: 'Dan', token: other.token });
  assert.notEqual(code, code2);

  const ra = await a.call('voice:join');
  assert.deepEqual(ra, { ok: true, peers: [] });
  const rb = await b.call('voice:join');
  assert.deepEqual(rb.peers, [a.id], 'the newcomer is told who is already in voice');
  await until(() => c.state?.members.find((m) => m.name === 'Ben')?.voice === 'on');
  assert.equal(c.state.members.find((m) => m.name === 'Ann').voice, 'on');
  assert.equal(c.state.members.find((m) => m.name === 'Cat').voice, null);
  ok('joining voice: newcomer gets the list of people to call, everyone sees who is in voice');

  b.emit('voice:signal', { to: a.id, data: { sdp: { type: 'offer', sdp: 'x' } } });
  await until(() => a.signals.length === 1);
  assert.deepEqual(a.signals[0], { from: b.id, data: { sdp: { type: 'offer', sdp: 'x' } } });
  ok('a signal reaches only the person it is for, with the sender attached');

  c.emit('voice:signal', { to: a.id, data: { candidate: {} } }); // Cat is not in voice
  other.emit('voice:join', {}, () => {});
  await sleep(100);
  other.emit('voice:signal', { to: a.id, data: { candidate: {} } }); // Dan is in voice, but in another room
  b.emit('voice:signal', { to: c.id, data: { candidate: {} } }); // to someone not in voice
  await sleep(300);
  assert.equal(a.signals.length, 1);
  assert.equal(c.signals.length, 0);
  ok('no signals from or to people outside voice, or across rooms');

  b.emit('voice:mute', { muted: true });
  await until(() => a.state.members.find((m) => m.name === 'Ben').voice === 'muted');
  b.emit('voice:mute', { muted: false });
  await until(() => a.state.members.find((m) => m.name === 'Ben').voice === 'on');
  ok('mute and unmute show for everyone');

  const bId = b.id;
  b.disconnect();
  await until(() => a.left.includes(bId));
  assert.equal(a.state.members.find((m) => m.name === 'Ben').voice, null);
  ok('a dropped connection leaves voice and the others are told');

  a.emit('voice:leave');
  await until(() => a.state.members.find((m) => m.name === 'Ann').voice === null);
  ok('leaving voice clears the mic icon');

  [a, c, other].forEach((s) => s.disconnect());
  console.log(`\n${passed} voice checks passed`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  server.kill();
}
