// Voice chat between the people in a room.
// Audio goes straight from browser to browser (WebRTC, every person connected to every other);
// the server only passes the short connection messages ("signals") between them and keeps the
// list of who is in voice and who is muted. So voice adds almost no load on the server.
//
// Failures: a signal for someone who has left is dropped quietly (they are gone anyway); the
// browser shows its own message if the microphone is refused or a connection cannot be made.

const MAX_VOICE = 12; // everyone sends audio to everyone, so keep the circle small

function registerVoice(socket, ctx) {
  const peers = (room) => [...room.voice.keys()].filter((id) => id !== socket.id);

  socket.on('voice:join', (_p, cb = () => {}) => {
    if (typeof _p === 'function') cb = _p;
    const { room, member } = ctx();
    if (!room || !member) return cb({ ok: false, error: 'You are not in a room' });
    if (!room.voice.has(socket.id) && room.voice.size >= MAX_VOICE) {
      return cb({ ok: false, error: `Voice chat is full (${MAX_VOICE} people)` });
    }
    const others = peers(room);
    room.voice.set(socket.id, { memberId: member.id, muted: false });
    cb({ ok: true, peers: others }); // the newcomer calls each of these
    room.emit();
  });

  socket.on('voice:leave', () => leave());

  socket.on('voice:mute', (p = {}) => {
    const { room } = ctx();
    const v = room && room.voice.get(socket.id);
    if (!v) return;
    v.muted = !!p.muted;
    room.emit();
  });

  // Pass an offer / answer / ICE candidate to one other person in voice in the same room.
  socket.on('voice:signal', (p = {}) => {
    const { room } = ctx();
    if (!room || !room.voice.has(socket.id) || !room.voice.has(p.to)) return;
    if (!p.data || typeof p.data !== 'object' || JSON.stringify(p.data).length > 20000) return;
    socket.to(p.to).emit('voice:signal', { from: socket.id, data: p.data });
  });

  function leave() {
    const { room } = ctx();
    if (!room || !room.voice.delete(socket.id)) return;
    socket.to(room.code).emit('voice:left', { id: socket.id });
    room.emit();
  }

  return { leave };
}

module.exports = { registerVoice, MAX_VOICE };
