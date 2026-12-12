const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Room, DEFAULT_SETTINGS, SETTING_OPTIONS, RULES } = require('./src/room');
const { registerVoice } = require('./src/voice');
const { TEAMS, SETS, PLAYERS } = require('./src/data');

const PORT = process.env.PORT || 3000;
const ROOM_IDLE_MS = 45 * 60 * 1000; // drop rooms nobody has been connected to for 45 min

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 10000,
  pingTimeout: 15000,
});
// Clients re-join their room on every (re)connect with a token kept in localStorage,
// so refreshes, network blips and server wake-ups put you straight back in your seat.

const PUBLIC = path.join(__dirname, 'public');
// no-cache = browsers revalidate (cheap 304s), so a redeploy reaches every player immediately
app.use(express.static(PUBLIC, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.get('/healthz', (_req, res) => res.send('ok'));
// Music: public/audio/stadium.mp3 on the home page; public/audio/lobby.<mp3|m4a|ogg|...> in the lobby
// (falls back to the stadium tune when there is no lobby file).
function audioTracks() {
  const dir = path.join(PUBLIC, 'audio');
  let files = [];
  try {
    files = fs.readdirSync(dir);
  } catch {}
  const lobby = files.find((f) => /^lobby\.(mp3|m4a|aac|ogg|opus|wav|webm)$/i.test(f));
  const home = '/audio/stadium.mp3';
  return { home, lobby: lobby ? `/audio/${lobby}` : home };
}

// Servers that help two browsers find each other for voice chat. A free public STUN server works
// on most home Wi-Fi; some mobile networks also need a TURN relay, set with TURN_URL / TURN_USER /
// TURN_PASS (comma-separate several URLs).
function iceServers() {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (process.env.TURN_URL) {
    list.push({ urls: process.env.TURN_URL.split(',').map((u) => u.trim()), username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
  }
  return list;
}

app.get('/api/data', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json({ teams: TEAMS, sets: SETS, players: PLAYERS, defaults: DEFAULT_SETTINGS, options: SETTING_OPTIONS, rules: RULES, iceServers: iceServers(), audio: audioTracks() });
});
app.get('/room/:code', (_req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

// ---------- rooms ----------

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O to avoid confusion

function newCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyoneOnline = [...room.members.values()].some((m) => m.sockets.size > 0);
    if (!anyoneOnline && now - room.lastActive > ROOM_IDLE_MS) {
      room.destroy();
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

// ---------- sockets ----------

const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 20);
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{12,64}$/.test(t);

io.on('connection', (socket) => {
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    const member = room && room.memberByToken(socket.data.token);
    return { room, member };
  };

  const voice = registerVoice(socket, ctx);

  function enter(room, token, name, cb) {
    const prev = ctx();
    if (prev.room && prev.room !== room) voice.leave();
    if (prev.room && prev.room !== room && prev.member) prev.room.detach(prev.member, socket.id);
    if (prev.room && prev.room !== room) socket.leave(prev.room.code);

    const existing = room.memberByToken(token);
    if (!existing && room.members.size >= 30) return cb({ ok: false, error: 'Room is full' });

    socket.data.code = room.code;
    socket.data.token = token;
    socket.join(room.code);
    const m = room.join(token, name, socket.id);
    if (!existing) room.system(`${m.name} joined`);
    socket.emit('chat:history', room.chat);
    cb({ ok: true, code: room.code, you: m.id });
    room.emit();
  }

  socket.on('room:create', (p = {}, cb = () => {}) => {
    const name = cleanName(p.name);
    if (!name) return cb({ ok: false, error: 'Enter your name' });
    if (!validToken(p.token)) return cb({ ok: false, error: 'Bad session, refresh the page' });
    const room = new Room(newCode(), io);
    if (p.bots === true) room.settings.bots = true; // "fill empty teams with bots" ticked on the home page
    rooms.set(room.code, room);
    enter(room, p.token, name, cb);
  });

  socket.on('room:join', (p = {}, cb = () => {}) => {
    const code = String(p.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return cb({ ok: false, error: 'Room not found. Check the code or create a new room.' });
    if (!validToken(p.token)) return cb({ ok: false, error: 'Bad session, refresh the page' });
    const name = cleanName(p.name) || room.memberByToken(p.token)?.name;
    if (!name) return cb({ ok: false, error: 'Enter your name' });
    enter(room, p.token, name, cb);
  });

  // Wrap a room action: look up the caller, run it, reply with { ok } or { error }.
  const on = (event, fn) =>
    socket.on(event, (payload, cb) => {
      if (typeof payload === 'function') [cb, payload] = [payload, {}];
      const reply = typeof cb === 'function' ? cb : () => {};
      const { room, member } = ctx();
      if (!room || !member) return reply({ ok: false, error: 'You are not in a room' });
      try {
        const error = fn(room, member, payload || {});
        reply(error ? { ok: false, error } : { ok: true });
      } catch (e) {
        console.error(e);
        reply({ ok: false, error: 'Server error' });
      }
    });

  on('team:pick', (r, m, p) => r.pickTeam(m, p.teamId));
  on('team:release', (r, m) => r.releaseTeam(m));
  on('settings', (r, m, p) => r.updateSettings(m, p));
  on('kick', (r, m, p) => r.kick(m, p.id));
  on('start', (r, m) => r.start(m));
  on('bid', (r, m, p) => r.bid(m, p.amount));
  on('pause', (r, m) => r.pause(m));
  on('resume', (r, m) => r.resume(m));
  on('hammer', (r, m) => r.hammer(m));
  on('break:end', (r, m) => r.skipBreak(m));
  on('end', (r, m) => r.end(m));
  on('lobby', (r, m) => r.backToLobby(m));
  on('chat', (r, m, p) => r.say(m, p.text));
  on('react', (r, m, p) => r.react(m, p.emoji));
  on('leave', (r, m) => {
    voice.leave();
    socket.leave(r.code);
    socket.data.code = null;
    r.leave(m);
  });
  on('sync', (r) => {
    socket.emit('state', r.snapshot());
  });

  socket.on('disconnect', () => {
    voice.leave();
    const { room, member } = ctx();
    if (room && member) room.detach(member, socket.id);
  });
});

server.listen(PORT, () => console.log(`Gavel auction running on http://localhost:${PORT}`));
