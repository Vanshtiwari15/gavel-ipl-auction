(() => {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const money = (l) => {
    if (l == null) return '—';
    if (l >= 100) return '₹' + +(l / 100).toFixed(2) + ' Cr';
    return '₹' + l + ' L';
  };
  const increment = (a) => (a < 100 ? 5 : a < 200 ? 10 : a < 300 ? 20 : 25);
  const initials = (n) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  // Player portrait over the initials; if the image fails to load, the initials show instead.
  const photoImg = (p) =>
    p.photo
      ? `<img src="${esc(p.photo)}" alt="${esc(p.name)}" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove('has-photo');this.remove()">`
      : '';
  const preloaded = new Set();
  const preloadPhoto = (p) => {
    if (!p.photo || preloaded.has(p.photo)) return;
    preloaded.add(p.photo);
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = p.photo;
  };

  const ROLE = {
    BAT: { label: 'Batter', icon: '🏏', color: '#5b8cff' },
    WK: { label: 'Wicket-keeper', icon: '🧤', color: '#18b6a0' },
    AR: { label: 'All-rounder', icon: '⚡', color: '#a066ff' },
    PACE: { label: 'Fast bowler', icon: '🔥', color: '#ff6b3d' },
    SPIN: { label: 'Spinner', icon: '🌀', color: '#e0458f' },
  };
  const ROLE_ORDER = ['BAT', 'WK', 'AR', 'PACE', 'SPIN'];
  const REACTS = ['🔥', '😂', '😱', '👏', '💸', '🤡'];

  function randToken() {
    const a = new Uint8Array(18);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const token = localStorage.gavelToken || (localStorage.gavelToken = randToken());

  // ---------- state ----------
  let D = null; // static data
  const P = new Map(); // players by id
  const T = new Map(); // teams by id
  const SETNAME = new Map();
  let S = null; // latest room snapshot
  let you = null; // my public member id
  let roomCode = null;
  let chat = [];
  let offset = 0; // server clock - local clock
  let view = null;
  let sideTab = 'chat';
  let unread = false;
  let muted = localStorage.gavelMuted === '1';
  let cardKey = null;
  let lastSec = null;
  let bidLock = 0;

  const me = () => S && S.members.find((m) => m.id === you);
  const myTeamId = () => me()?.teamId || null;
  const isHost = () => S && S.hostId === you;
  const teamState = (id) => S.teams.find((t) => t.id === id);
  const memberById = (id) => S.members.find((m) => m.id === id);
  // "🤖 CSK Bot" for computer players, plain name for people
  const ownerName = (m) => (m ? (m.bot ? '🤖 ' : '') + m.name : '');
  const chip = (id, cls = '') => {
    const t = T.get(id);
    return t ? `<span class="chip ${cls}" style="--c:${t.color};--t:${t.text}">${t.id}</span>` : '';
  };
  // Round team badge in the franchise colours (no official logos are used).
  const crest = (id, cls = '') => {
    const t = T.get(id);
    return t ? `<span class="crest ${cls}" style="--c:${t.color};--t:${t.text}">${t.id}</span>` : '';
  };
  const clock = (at) => (at ? new Date(at - offset).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const GAVEL_SVG = '<svg class="gavel-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13.8 2.6l7.6 7.6-2.1 2.1-1.1-1.1-2.8 2.8 1.1 1.1-2.1 2.1-7.6-7.6 2.1-2.1 1.1 1.1 2.8-2.8-1.1-1.1zM8.6 13.9l1.4 1.4-6.4 6.4-1.4-1.4zM12 20h10v2H12z"/></svg>';
  const activeTeams = () => S.teams.filter((t) => t.ownerId || t.squad.length);
  const overseasCount = (team) => team.squad.filter((s) => P.get(s.playerId)?.overseas).length;

  // ---------- socket ----------
  const socket = io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 4000 });
  let everConnected = false;

  socket.on('connect', () => {
    everConnected = true;
    $('#conn').classList.add('hidden');
    if (roomCode) joinRoom(roomCode, null, true);
  });
  socket.on('disconnect', () => {
    if (everConnected) $('#conn').classList.remove('hidden');
  });
  socket.on('state', (s) => {
    const prev = S;
    S = s;
    offset = s.serverNow - Date.now();
    render(prev);
  });
  socket.on('chat:history', (h) => {
    chat = h;
    renderChat();
  });
  socket.on('chat', (m) => {
    chat.push(m);
    if (chat.length > 120) chat.shift();
    renderChat();
    if (view === 'auction' && sideTab !== 'chat' && !m.system && m.from !== you) {
      unread = true;
      renderTabs();
    }
  });
  socket.on('evt', onEvent);
  socket.on('react', showReaction);
  socket.on('kicked', () => {
    leaveLocal();
    toast('The host removed you from the room', 'bad');
  });

  // Browsers throttle background tabs; resync the clock and state when we come back.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && roomCode && socket.connected) socket.emit('sync');
  });

  function emit(event, payload = {}) {
    return new Promise((resolve) => {
      if (!socket.connected) {
        toast('Reconnecting… try again in a second', 'warn');
        return resolve({ ok: false });
      }
      socket.timeout(8000).emit(event, payload, (err, res) => {
        if (err) {
          toast('Server did not respond, try again', 'bad');
          return resolve({ ok: false });
        }
        if (!res.ok && res.error) toast(res.error, 'bad');
        resolve(res);
      });
    });
  }

  function joinRoom(code, name, silent) {
    socket.emit('room:join', { code, name: name || localStorage.gavelName || '', token }, (res) => {
      if (!res || !res.ok) {
        const msg = res?.error || 'Could not join';
        if (silent && /not found/i.test(msg)) {
          leaveLocal();
          showHomeError('That room no longer exists (it may have expired). Create a new one!');
        } else if (/name/i.test(msg)) {
          roomCode = null;
          renderHome(code);
          showHomeError('Enter your name to join room ' + code);
        } else if (!silent) {
          roomCode = null;
          showHomeError(msg);
        }
        return;
      }
      roomCode = res.code;
      you = res.you;
      localStorage.gavelRoom = res.code;
      if (location.pathname !== '/room/' + res.code) history.replaceState({}, '', '/room/' + res.code);
      if (voiceOn) {
        voiceOn = false; // join again with the new connection
        joinVoice();
      }
    });
  }

  function leaveLocal() {
    if (voiceOn) leaveVoice();
    roomCode = null;
    S = null;
    you = null;
    chat = [];
    localStorage.removeItem('gavelRoom');
    history.replaceState({}, '', '/');
    renderHome();
  }

  // ---------- events / feedback ----------
  function onEvent(e) {
    const mine = myTeamId();
    if (e.type === 'bid') {
      if (synth) synth.cancel(); // a new bid makes the last call out of date
      const prevLeader = S?.current?.bidder;
      sfx.bid();
      if (prevLeader && prevLeader === mine && e.teamId !== mine) {
        toast(`Outbid! ${e.teamId} bid ${money(e.amount)}`, 'warn');
        sfx.outbid();
        if (navigator.vibrate) navigator.vibrate(60);
      }
      requestAnimationFrame(() => {
        const a = $('#bidAmount');
        if (a) {
          a.classList.remove('flash');
          void a.offsetWidth;
          a.classList.add('flash');
        }
      });
    } else if (e.type === 'sold') {
      hammer();
      const p = P.get(e.playerId);
      const t = T.get(e.teamId);
      if (p && t) setTimeout(() => say(`Sold! ${p.name} to ${t.name}, ${spokenMoney(e.amount)}!`, { interrupt: true }), 350);
      if (e.teamId === mine) {
        toast(`You signed ${P.get(e.playerId).name} for ${money(e.amount)} 🎉`, 'good');
        confetti(T.get(e.teamId));
      }
    } else if (e.type === 'unsold') {
      sfx.unsold();
      const p = P.get(e.playerId);
      if (p) say(`${p.name}, unsold.`, { interrupt: true });
    } else if (e.type === 'break') {
      say('Strategic break! Back in two minutes.', { interrupt: true });
    } else if (e.type === 'round') {
      toast('⚡ Accelerated round — unsold players are back!', 'warn');
    } else if (e.type === 'finished') {
      sfx.sold();
    }
  }

  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 3200);
    while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  }

  function showReaction({ emoji, name }) {
    const el = document.createElement('div');
    el.className = 'float-react';
    el.style.left = 10 + Math.random() * 80 + '%';
    el.innerHTML = `${esc(emoji)}<small>${esc(name)}</small>`;
    $('#reactLayer').appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  function confetti(team) {
    const colors = [team?.color || '#f6c343', '#f6c343', '#ffffff', team?.text || '#5b8cff'];
    for (let i = 0; i < 70; i++) {
      const c = document.createElement('i');
      c.className = 'confetti';
      c.style.left = Math.random() * 100 + 'vw';
      c.style.background = colors[i % colors.length];
      c.style.setProperty('--dx', (Math.random() - 0.5) * 300 + 'px');
      c.style.setProperty('--rot', Math.random() * 900 + 'deg');
      c.style.animationDuration = 1.6 + Math.random() * 1.6 + 's';
      c.style.animationDelay = Math.random() * 0.3 + 's';
      document.body.appendChild(c);
      setTimeout(() => c.remove(), 3800);
    }
  }

  // ---------- sound ----------
  let ac = null;
  function tone(freq, dur, type = 'sine', vol = 0.12, delay = 0) {
    if (muted) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      const t0 = ac.currentTime + delay;
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(ac.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.02);
    } catch (_) {}
  }
  const sfx = {
    bid: () => tone(880, 0.09, 'triangle', 0.12),
    outbid: () => { tone(420, 0.12, 'sawtooth', 0.06); tone(300, 0.18, 'sawtooth', 0.06, 0.1); },
    sold: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', 0.1, i * 0.09)),
    unsold: () => { tone(260, 0.2, 'sine', 0.1); tone(196, 0.3, 'sine', 0.1, 0.15); },
    tick: () => tone(1400, 0.05, 'square', 0.035),
  };
  document.addEventListener('pointerdown', () => { if (!ac && !muted) tone(1, 0.001, 'sine', 0.0001); }, { once: true });

  // Auctioneer's gavel: a sharp wooden crack (filtered noise) over a low thump on the block.
  function hammer() {
    if (muted) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      const t0 = ac.currentTime + 0.02;
      const len = Math.floor(ac.sampleRate * 0.25);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
      const noise = ac.createBufferSource();
      noise.buffer = buf;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800;
      bp.Q.value = 0.9;
      const ng = ac.createGain();
      ng.gain.setValueAtTime(0.9, t0);
      ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
      noise.connect(bp).connect(ng).connect(ac.destination);
      noise.start(t0);
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(190, t0);
      o.frequency.exponentialRampToValueAtTime(70, t0 + 0.2);
      g.gain.setValueAtTime(0.7, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
      o.connect(g).connect(ac.destination);
      o.start(t0);
      o.stop(t0 + 0.35);
    } catch (_) {}
  }

  // ---------- auctioneer voice (the browser's built-in speech, a female English voice if available) ----------
  const synth = window.speechSynthesis;
  let voice = null;
  const FEMALE = /female|zira|aria|jenny|neerja|heera|swara|kalpana|hazel|susan|libby|sonia|natasha|samantha|karen|moira|tessa|veena|serena|victoria|fiona|google uk english female|google us english/i;
  function pickVoice() {
    if (!synth) return;
    const all = synth.getVoices().filter((v) => /^en/i.test(v.lang));
    const score = (v) => (FEMALE.test(v.name) ? 4 : 0) + (/en-IN/i.test(v.lang) ? 2 : /en-GB/i.test(v.lang) ? 1 : 0) + (/natural|online|neural/i.test(v.name) ? 1 : 0);
    voice = all.sort((a, b) => score(b) - score(a))[0] || null;
  }
  if (synth) {
    pickVoice();
    synth.addEventListener?.('voiceschanged', pickVoice);
  }
  function say(text, { interrupt = false } = {}) {
    if (muted || !synth) return;
    if (interrupt) synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice?.lang || 'en-IN';
    u.rate = 1.35; // quick, like a real auctioneer: the last call must finish inside the last 5 seconds
    u.pitch = 1.1;
    synth.speak(u);
  }
  // "₹2.5 Cr" reads badly; speak "2.5 crore" / "75 lakh".
  const spokenMoney = (l) => (l >= 100 ? `${+(l / 100).toFixed(2)} crore` : `${l} lakh`);
  let lastCallKey = null;

  // ---------- music: home page tune, lobby tune; both fade out when the auction starts ----------
  // Tracks come from the server (D.audio): public/audio/stadium.mp3 and public/audio/lobby.*
  const TUNE_VOL = 0.55;
  const tracks = new Map(); // src -> Audio
  function track(src) {
    if (!tracks.has(src)) {
      const a = new Audio(src);
      a.loop = true;
      a.preload = 'auto';
      tracks.set(src, a);
    }
    return tracks.get(src);
  }
  function wantedSrc() {
    if (muted || !D || !D.audio) return null;
    if (view === 'home') return D.audio.home;
    if (view === 'lobby') return D.audio.lobby;
    if (view === 'auction' && S && S.breakUntil) return D.audio.lobby; // strategic break: the song plays
    return null; // auction & results: no music
  }
  function fadeOut(a) {
    if (a.paused || a._fade) return;
    let steps = 0;
    a._fade = setInterval(() => {
      a.volume = Math.max(0, a.volume - 0.05);
      // iOS ignores volume changes, so also stop after a fixed number of steps
      if (a.volume <= 0.01 || ++steps >= 14) {
        clearInterval(a._fade);
        a._fade = null;
        a.pause();
        a.currentTime = 0;
      }
    }, 60);
  }
  function syncTune() {
    const src = wantedSrc();
    for (const [s, a] of tracks) if (s !== src) fadeOut(a);
    if (!src) return;
    const a = track(src);
    clearInterval(a._fade);
    a._fade = null;
    a.volume = TUNE_VOL;
    // Browsers block sound until the first tap/click/key on the page; we retry on each interaction.
    if (a.paused) a.play().catch(() => {});
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, syncTune, { passive: true }));

  // Browsers only allow sound after the visitor taps the page once, so the first screen is a
  // "tap to enter" splash: that tap starts the music immediately.
  function showSplash() {
    if (muted || $('#splash')) return;
    const el = document.createElement('div');
    el.id = 'splash';
    el.className = 'splash';
    el.innerHTML = `
      <div class="splash-card">
        <div class="logo">GAVEL<span>.</span></div>
        <div class="splash-sub">IPL Mock Auction</div>
        <button class="btn primary big" id="enterBtn">🔊 Tap to enter</button>
        <button class="splash-muted" id="enterMuted">Enter without sound</button>
        ${credits()}
      </div>`;
    document.body.appendChild(el);
    const close = () => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 350);
    };
    $('#enterBtn').onclick = () => {
      syncTune(); // runs inside the tap, so the browser lets the music start right away
      close();
    };
    $('#enterMuted').onclick = () => {
      muted = true;
      localStorage.gavelMuted = '1';
      const b = $('#muteBtn') || $('#homeMute');
      if (b) b.textContent = '🔇';
      syncTune();
      close();
    };
  }

  // ---------- voice chat (WebRTC: audio goes browser to browser; the server only passes signals) ----------
  const peers = new Map(); // other person's socket id -> { pc, audio, queued: [] }
  let voiceOn = false;
  let micStream = null;
  let micMuted = false;

  async function joinVoice() {
    if (voiceOn) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      return toast('Voice chat is not supported in this browser', 'bad');
    }
    try {
      micStream = micStream || (await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }));
    } catch (_) {
      return toast('Microphone blocked: allow the mic for this site and try again', 'bad');
    }
    micStream.getAudioTracks().forEach((tr) => (tr.enabled = !micMuted));
    const res = await emit('voice:join');
    if (!res.ok) return;
    voiceOn = true;
    for (const id of res.peers) callPeer(id);
    if (micMuted) socket.emit('voice:mute', { muted: true });
    renderVoiceUI();
    toast('You joined voice chat 🎙', 'good');
  }

  function leaveVoice({ keepWanted = false } = {}) {
    if (!keepWanted && voiceOn) socket.emit('voice:leave');
    for (const id of [...peers.keys()]) closePeer(id);
    if (!keepWanted) {
      voiceOn = false;
      if (micStream) micStream.getTracks().forEach((tr) => tr.stop());
      micStream = null;
    }
    renderVoiceUI();
  }

  function toggleMic() {
    micMuted = !micMuted;
    if (micStream) micStream.getAudioTracks().forEach((tr) => (tr.enabled = !micMuted));
    socket.emit('voice:mute', { muted: micMuted });
    renderVoiceUI();
  }

  function newPeer(id) {
    const pc = new RTCPeerConnection({ iceServers: D.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }] });
    const audio = new Audio();
    audio.autoplay = true;
    const entry = { pc, audio, queued: [] };
    peers.set(id, entry);
    if (micStream) micStream.getTracks().forEach((tr) => pc.addTrack(tr, micStream));
    pc.onicecandidate = (e) => e.candidate && socket.emit('voice:signal', { to: id, data: { candidate: e.candidate.toJSON() } });
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0];
      audio.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        closePeer(id);
        toast('Could not connect voice with one player (their network blocks it)', 'warn');
      }
    };
    return entry;
  }

  async function callPeer(id) {
    const { pc } = newPeer(id);
    await pc.setLocalDescription(await pc.createOffer());
    socket.emit('voice:signal', { to: id, data: { sdp: pc.localDescription.toJSON() } });
  }

  function closePeer(id) {
    const e = peers.get(id);
    if (!e) return;
    peers.delete(id);
    try { e.pc.close(); } catch (_) {}
    e.audio.srcObject = null;
  }

  socket.on('voice:signal', async ({ from, data }) => {
    if (!voiceOn) return;
    try {
      const entry = peers.get(from) || newPeer(from);
      const { pc } = entry;
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          socket.emit('voice:signal', { to: from, data: { sdp: pc.localDescription.toJSON() } });
        }
        for (const c of entry.queued.splice(0)) await pc.addIceCandidate(c);
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
        else entry.queued.push(data.candidate);
      }
    } catch (err) {
      console.warn('voice signal failed', err);
    }
  });
  socket.on('voice:left', ({ id }) => closePeer(id));
  // A dropped connection ends every call; joinRoom() rejoins voice after the reconnect.
  socket.on('disconnect', () => { if (voiceOn) leaveVoice({ keepWanted: true }); });

  function renderVoiceUI() {
    const vb = $('#voiceBtn');
    const mb = $('#micBtn');
    if (vb) {
      vb.classList.toggle('on', voiceOn);
      vb.innerHTML = voiceOn ? '📞 <span>Leave voice</span>' : '🎙 <span>Voice chat</span>';
      vb.title = voiceOn ? 'Leave voice chat' : 'Talk with the other players';
    }
    if (mb) {
      mb.classList.toggle('hidden', !voiceOn);
      mb.classList.toggle('off', micMuted);
      mb.textContent = micMuted ? '🔇' : '🎤';
      mb.title = micMuted ? 'Unmute your mic' : 'Mute your mic';
    }
  }
  const voiceIcon = (m) => (m.voice === 'on' ? ' <span class="vc" title="In voice chat">🎙</span>' : m.voice === 'muted' ? ' <span class="vc off" title="In voice chat, muted">🔇</span>' : '');

  const credits = (cls = '') => `<div class="credit-pill ${cls}"><span class="spark">✦</span> Made by <b>Vansh Tiwari</b> and <b>Ashutosh Pandey</b></div>`;

  // ---------- views ----------
  function render(prev) {
    if (!S) return renderHome();
    if (S.phase === 'lobby') renderLobby();
    else if (S.phase === 'auction') renderAuction(prev);
    else renderResults();
    document.body.classList.toggle('stadium', view === 'auction');
    syncTune();
  }

  function topbar(extra = '') {
    return `
      <header class="topbar">
        <a class="logo brand" href="/" data-home><span class="brand-ico">${GAVEL_SVG}</span><span class="brand-txt"><b>GAVEL<span>.</span></b><small>IPL Auction</small></span></a>
        ${credits('in-bar')}
        ${extra || '<div class="spacer"></div>'}
        <button class="code-pill" id="codePill" title="Copy invite link"><i class="live-dot"></i>${esc(S.code)} <span>⧉</span></button>
        <button class="voice-btn" id="voiceBtn"></button>
        <button class="icon-btn hidden" id="micBtn"></button>
        <button class="icon-btn" id="muteBtn" title="Sound on/off">${muted ? '🔇' : '🔊'}</button>
        <button class="icon-btn" id="leaveBtn" title="Leave room">⎋</button>
        ${me() ? `<span class="me-avatar" title="${esc(me().name)}">${esc(initials(me().name).slice(0, 1))}</span>` : ''}
      </header>`;
  }

  function bindTopbar() {
    $('#codePill').onclick = copyInvite;
    $('#voiceBtn').onclick = () => (voiceOn ? leaveVoice() : joinVoice());
    $('#micBtn').onclick = toggleMic;
    renderVoiceUI();
    $('#muteBtn').onclick = () => {
      muted = !muted;
      localStorage.gavelMuted = muted ? '1' : '0';
      $('#muteBtn').textContent = muted ? '🔇' : '🔊';
      if (muted && synth) synth.cancel();
      syncTune();
    };
    $('#leaveBtn').onclick = async () => {
      if (!confirm('Leave this room? Your team will be freed up.')) return;
      await emit('leave');
      leaveLocal();
    };
    $('[data-home]').onclick = (e) => {
      e.preventDefault();
      $('#leaveBtn').click();
    };
  }

  const inviteUrl = () => `${location.origin}/room/${S.code}`;
  function copyInvite() {
    const url = inviteUrl();
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject())
      .then(() => toast('Invite link copied!', 'good'))
      .catch(() => prompt('Copy this link:', url));
  }

  // ----- HOME -----
  function renderHome(prefillCode) {
    view = 'home';
    document.body.classList.remove('stadium');
    const path = location.pathname.match(/^\/room\/([A-Za-z]{6})/);
    const code = prefillCode || (path ? path[1].toUpperCase() : '');
    const last = localStorage.gavelRoom;
    const botOpt = `
      <label class="bot-opt" title="If fewer than 10 friends turn up, smart computer players take the empty franchises when you start. You can change this in the lobby.">
        <input type="checkbox" id="botsIn" ${localStorage.gavelBots === '1' ? 'checked' : ''} />
        <span>🤖 Not 10 of you? <b>Fill empty teams with smart bots</b></span>
      </label>`;
    $('#app').innerHTML = `
      <div class="home">
        <div>
          <div class="home-brand"><a class="logo" href="/">GAVEL<span>.</span></a>${credits()}</div>
          <h1>The IPL mock auction<br /><em>for your group chat.</em></h1>
          <p class="lede">Grab a franchise, fight over Bumrah, overpay for an uncapped kid. Live bidding with real purse and overseas rules — no sign-up, works on any phone.</p>
          <div class="steps">
            <div class="step"><span class="n">01</span><b>Create a room</b>Share the link or 6-letter code with friends.</div>
            <div class="step"><span class="n">02</span><b>Pick franchises</b>Up to 10 teams. Set purse, squad size and timer.</div>
            <div class="step"><span class="n">03</span><b>Bid live</b>Every bid resets the clock. Highest bid when it hits zero wins.</div>
          </div>
        </div>
        <form class="panel join-card" id="homeForm" autocomplete="off">
          <label>Your name<input class="field" id="nameIn" maxlength="20" placeholder="e.g. Rohan" value="${esc(localStorage.gavelName || '')}" /></label>
          ${code
            ? `<button type="button" class="btn primary big" id="joinBig">Join room ${esc(code)}</button>
               <div class="or"><span>or</span></div>
               <button type="button" class="btn big" id="createBtn">Create a new room</button>${botOpt}`
            : `<button type="button" class="btn primary big" id="createBtn">Create a room</button>${botOpt}
               <div class="or"><span>or join with a code</span></div>
               <div class="row"><input class="field code-input" id="codeIn" maxlength="6" placeholder="ABCDEF" /><button type="button" class="btn" id="joinBtn">Join</button></div>`}
          <p class="err" id="homeErr"></p>
          ${!code && last ? `<div class="rejoin">Were you in a game? <button type="button" id="rejoinBtn">Rejoin ${esc(last)}</button></div>` : ''}
        </form>
      </div>
      <button class="icon-btn home-mute" id="homeMute" title="Music on/off">${muted ? '🔇' : '🔊'}</button>`;
    $('#homeMute').onclick = () => {
      muted = !muted;
      localStorage.gavelMuted = muted ? '1' : '0';
      $('#homeMute').textContent = muted ? '🔇' : '🔊';
      syncTune();
    };

    const getName = () => {
      const n = $('#nameIn').value.trim();
      if (!n) {
        showHomeError('Enter your name first');
        $('#nameIn').focus();
        return null;
      }
      localStorage.gavelName = n;
      return n;
    };
    const join = (c) => {
      const n = getName();
      if (!n) return;
      c = (c || '').toUpperCase().trim();
      if (!/^[A-Z]{6}$/.test(c)) return showHomeError('Room codes are 6 letters');
      roomCode = c;
      joinRoom(c, n, false);
    };
    $('#createBtn').onclick = () => {
      const n = getName();
      if (!n) return;
      const withBots = $('#botsIn').checked;
      localStorage.gavelBots = withBots ? '1' : '0';
      socket.emit('room:create', { name: n, token, bots: withBots }, (res) => {
        if (!res?.ok) return showHomeError(res?.error || 'Could not create room');
        roomCode = res.code;
        you = res.you;
        localStorage.gavelRoom = res.code;
        history.replaceState({}, '', '/room/' + res.code);
      });
    };
    if ($('#joinBig')) $('#joinBig').onclick = () => join(code);
    if ($('#joinBtn')) $('#joinBtn').onclick = () => join($('#codeIn').value);
    if ($('#rejoinBtn')) $('#rejoinBtn').onclick = () => join(last);
    $('#homeForm').onsubmit = (e) => {
      e.preventDefault();
      if (code) join(code);
      else if ($('#codeIn').value.trim()) join($('#codeIn').value);
      else $('#createBtn').click();
    };
    if (!$('#nameIn').value) $('#nameIn').focus();
    syncTune();
  }

  function showHomeError(msg) {
    if (view !== 'home') renderHome();
    const e = $('#homeErr');
    if (e) e.textContent = msg;
  }

  // ----- CHAT (shared) -----
  const chatHTML = () => `
    <div class="chat">
      <div class="chat-list" id="chatList"></div>
      <form class="chat-form" id="chatForm" autocomplete="off">
        <input id="chatIn" maxlength="240" placeholder="Type a message…" />
        <button class="send-btn" title="Send" aria-label="Send">➤</button>
      </form>
    </div>`;

  function bindChat() {
    $('#chatForm').onsubmit = (e) => {
      e.preventDefault();
      const v = $('#chatIn').value.trim();
      if (!v) return;
      $('#chatIn').value = '';
      emit('chat', { text: v });
    };
    renderChat();
  }

  function renderChat() {
    const list = $('#chatList');
    if (!list) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    list.innerHTML = chat.length
      ? chat.map((m) => {
          if (m.system) {
            const ico = /joined|left|removed/i.test(m.text) ? '👥' : /started|hammer|ended|round/i.test(m.text) ? '🔨' : /host/i.test(m.text) ? '👑' : '📣';
            return `<div class="msg sys"><span class="sys-ico">${ico}</span><span class="sys-t">${esc(m.text)}</span><time>${clock(m.at)}</time></div>`;
          }
          const t = T.get(m.teamId);
          const color = t ? (t.color === '#1B2133' ? t.text : t.color) : 'var(--gold)';
          const av = t ? `style="--c:${t.color};--t:${t.text}"` : '';
          return `<div class="msg user"><span class="msg-av" ${av}>${esc(initials(m.name))}</span><div class="bubble"><span class="who" style="color:${color}">${esc(m.name)}${m.teamId ? ` · ${m.teamId}` : ''}</span><span class="txt">${esc(m.text)}</span></div><time>${clock(m.at)}</time></div>`;
        }).join('')
      : '<div class="empty">No messages yet. Say hi 👋</div>';
    if (atBottom) list.scrollTop = list.scrollHeight;
  }

  // ----- LOBBY -----
  function renderLobby() {
    if (view !== 'lobby') {
      view = 'lobby';
      cardKey = null;
      const o = D.options;
      const opt = (key, fmt) => o[key].map((v) => `<option value="${v}">${fmt(v)}</option>`).join('');
      const poolOf = (p) => D.sets.find((s) => s.id === p.set)?.pool;
      const quickN = D.players.filter((p) => poolOf(p) === 'quick').length;
      const fullN = D.players.filter((p) => poolOf(p) !== 'mega').length;
      $('#app').innerHTML = `
        ${topbar()}
        <main class="lobby">
          <div class="credit-row">${credits()}</div>
          <div class="main-col">
            <section class="panel invite">
              <div>
                <div class="eyebrow">Room code</div>
                <div class="bigcode" id="lbCode"></div>
                <div class="muted" style="font-size:13px">Friends open the link or enter the code on the home page.</div>
              </div>
              <div class="invite-actions">
                <button class="btn primary" id="copyLink">Copy invite link</button>
                <a class="btn" id="waShare" target="_blank" rel="noopener">Share on WhatsApp</a>
              </div>
            </section>
            <section class="panel pad">
              <h2>Pick your franchise</h2>
              <div class="team-grid" id="teamGrid"></div>
            </section>
          </div>
          <div class="side">
            <section class="panel pad">
              <h2>Auction rules</h2>
              <div class="settings">
                <label>Purse per team<select class="field" data-set="purse">${opt('purse', money)}</select></label>
                <label>Max squad size<select class="field" data-set="squadMax">${opt('squadMax', (v) => v + ' players')}</select></label>
                <label>Overseas limit<select class="field" data-set="overseasMax">${opt('overseasMax', (v) => v + ' overseas')}</select></label>
                <label>Bid timer<select class="field" data-set="bidTimer">${opt('bidTimer', (v) => v + ' seconds')}</select></label>
                <label>Player pool<select class="field" data-set="pool"><option value="quick">Quick · ${quickN} stars</option><option value="full">Full · ${fullN} players</option><option value="mega">Mega · all ${D.players.length} players</option></select></label>
                <label class="wide">Empty teams<select class="field" data-set="bots"><option value="false">Wait for all 10 friends</option><option value="true">🤖 Fill with smart bots at start</option></select></label>
                <label>Accelerated round<select class="field" data-set="accelerated"><option value="true">On — unsold return</option><option value="false">Off</option></select></label>
                ${D.rules ? `<label>Buying limits<select class="field" data-set="buyRules"><option value="false">Off — no limits</option><option value="true">On — limits below</option></select></label>` : ''}
              </div>
              ${D.rules ? `<ul class="rules-list" id="rulesList">
                <li>Max <b>${money(D.rules.marqueeMaxSpend)}</b> on Marquee Set 1 players</li>
                <li>Max <b>${D.rules.marqueeMaxPlayers}</b> players from Marquee Set 1</li>
                <li>Only <b>one</b> player bought for ${money(D.rules.bigBuyPrice)} or more</li>
              </ul>` : ''}
              <div class="start-box" id="startBox"></div>
            </section>
            <section class="panel pad">
              <h2>In the room <span class="muted" id="memCount"></span></h2>
              <ul class="members" id="memberList"></ul>
            </section>
            <section class="panel chat-panel">${chatHTML()}</section>
          </div>
        </main>`;
      bindTopbar();
      bindChat();
      $('#copyLink').onclick = copyInvite;
      $$('[data-set]').forEach((sel) => {
        sel.onchange = () => {
          const k = sel.dataset.set;
          let v = sel.value;
          if (k === 'accelerated' || k === 'bots' || k === 'buyRules') v = v === 'true';
          else if (k !== 'pool') v = Number(v);
          emit('settings', { [k]: v });
        };
      });
    }

    $('#lbCode').textContent = S.code;
    $('#waShare').href = 'https://wa.me/?text=' + encodeURIComponent(`Join my IPL auction on Gavel! 🏏🔨\n${inviteUrl()}`);

    const mine = myTeamId();
    $('#teamGrid').innerHTML = D.teams.map((t) => {
      const st = teamState(t.id);
      const owner = st.ownerId && memberById(st.ownerId);
      const isMine = t.id === mine;
      return `
        <button class="team-card ${owner ? 'taken' : ''} ${isMine ? 'mine' : ''}" data-team="${t.id}" style="--c:${t.color}" ${owner && !isMine ? 'disabled' : ''}>
          ${isMine ? '<span class="you-badge">YOU</span>' : ''}
          <span class="chip lg" style="--c:${t.color};--t:${t.text}">${t.id}</span>
          <span class="tname">${esc(t.name)}</span>
          <span class="owner">${owner ? `<i class="dot ${owner.online ? 'on' : ''}"></i>${esc(ownerName(owner))}` : S.settings.bots ? 'Available · 🤖 bot if no one picks' : 'Available — tap to pick'}</span>
        </button>`;
    }).join('');
    $$('#teamGrid [data-team]').forEach((b) => {
      b.onclick = () => (b.dataset.team === mine ? emit('team:release') : emit('team:pick', { teamId: b.dataset.team }));
    });

    $('#memCount').textContent = `(${S.members.length})`;
    $('#memberList').innerHTML = S.members.map((m) => `
      <li>
        <i class="dot ${m.online ? 'on' : ''}"></i>
        <span class="nm">${esc(ownerName(m))}${m.bot ? ` <span class="muted">${esc(m.style || '')}</span>` : ''}${m.id === you ? ' <span class="muted">(you)</span>' : ''}${m.id === S.hostId ? ' 👑' : ''}${voiceIcon(m)}</span>
        ${m.teamId ? chip(m.teamId) : '<span class="muted" style="font-size:12px">no team</span>'}
        ${isHost() && m.id !== you ? `<button class="kick" data-kick="${m.id}" title="Remove">✕</button>` : ''}
      </li>`).join('');
    $$('[data-kick]').forEach((b) => {
      b.onclick = () => {
        const m = memberById(b.dataset.kick);
        if (m && confirm(`Remove ${m.name} from the room?`)) emit('kick', { id: m.id });
      };
    });

    const host = isHost();
    $$('[data-set]').forEach((sel) => {
      const v = S.settings[sel.dataset.set];
      if (document.activeElement !== sel) sel.value = String(v);
      sel.disabled = !host;
    });
    $('#rulesList')?.classList.toggle('hidden', !S.settings.buyRules);

    const owners = S.members.filter((m) => m.teamId).length;
    const total = D.teams.length;
    const botsOn = !!S.settings.bots;
    const need = botsOn ? 1 : S.minTeams || total;
    const ready = owners >= need;
    const botCount = total - owners;
    const auto = S.autoStartAt
      ? `<div class="autostart">🔥 All ${total} teams are in! Auction starts in <b id="autoSec">${Math.max(0, Math.ceil((S.autoStartAt - (Date.now() + offset)) / 1000))}</b>s</div>`
      : `<div class="team-count"><b>${owners}/${total}</b> teams joined${botsOn ? (botCount ? ` · 🤖 ${botCount} bot${botCount > 1 ? 's' : ''} will join` : '') : ready ? '' : ` · waiting for ${need - owners} more`}<div class="bar"><i style="width:${(owners / total) * 100}%"></i>${botsOn ? `<i class="bots" style="width:${(botCount / total) * 100}%"></i>` : ''}</div></div>`;
    const startLabel = S.autoStartAt ? 'Start now' : botsOn && botCount && owners ? `Start with ${botCount} bot${botCount > 1 ? 's' : ''}` : 'Start auction';
    const hostHint = botsOn
      ? ready
        ? botCount
          ? `Smart bots take the ${botCount} empty team${botCount > 1 ? 's' : ''}. Friends who come late can take over a bot's team.`
          : 'Everyone is in — start whenever you are ready.'
        : 'Pick a team first — bots take the empty ones.'
      : ready
        ? 'Everyone is in — start whenever you are ready.'
        : `The auction can start once all ${need} teams have joined. Share the invite link, or set “Empty teams” to bots.`;
    $('#startBox').innerHTML = host
      ? `${auto}<button class="btn primary big" id="startBtn" ${ready ? '' : 'disabled'}>🔨 ${startLabel}</button>
         <div class="hint">${hostHint}</div>`
      : `${auto}${S.autoStartAt ? '' : `<div class="hint">${botsOn ? '⏳ The host can start any time — 🤖 bots take the empty teams.' : `⏳ The auction starts when all ${need} teams have joined.`}</div>`}`;
    if ($('#startBtn')) $('#startBtn').onclick = () => emit('start');
  }

  // ----- AUCTION -----
  function renderAuction(prev) {
    if (view !== 'auction') {
      view = 'auction';
      cardKey = null;
      $('#app').innerHTML = `
        ${topbar()}
        <div class="auction-strip">
          <div class="season-tag">IPL ${new Date().getFullYear() + 1} <i>•</i> Mega Auction</div>
          <div class="live-pill" id="livePill"><i></i><span>Live auction</span></div>
          <div class="strip-info"><span class="round-pill hidden" id="roundPill">⚡ Accelerated</span><span id="progTxt"></span><span class="sep">|</span><span id="setTxt"></span></div>
          <div class="strip-bar"><i id="progBar"></i></div>
        </div>
        <div class="pause-banner hidden" id="pauseBanner"></div>
        <div class="break-screen hidden" id="breakScreen">
          <div class="brk-card">
            <div class="brk-head">
              <div>
                <div class="eyebrow">Strategic timeout</div>
                <h2>Break time ☕</h2>
                <div class="brk-sub" id="brkSub"></div>
              </div>
              <div class="brk-right">
                <div class="brk-timer" id="brkTimer">2:00</div>
                <button class="btn primary sm hidden" id="brkEnd">▶ Resume now</button>
              </div>
            </div>
            <div class="brk-stats" id="brkStats"></div>
            <h3 class="brk-h">Sold so far</h3>
            <div class="brk-list" id="brkList"></div>
          </div>
        </div>
        <main class="auction">
          <aside class="panel gold-panel teams-col"><h3 id="teamsHead">Teams</h3><div id="teamList"></div></aside>
          <section class="stage">
            <div class="player-card gold-panel" id="playerCard"></div>
            <div class="panel gold-panel bid-zone">
              <div class="bid-top">
                <div class="cur">
                  <div class="eyebrow" id="bidLabel">Current highest bid</div>
                  <div class="amount" id="bidAmount">—</div>
                </div>
                <div class="leader-box">
                  <div class="eyebrow">Highest bidder</div>
                  <div class="leader" id="bidLeader"></div>
                </div>
                <div class="timer" id="timer">
                  <svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="52"/><circle class="prog" id="ring" cx="60" cy="60" r="52"/></svg>
                  <div class="tnum"><b id="tnum"></b><small>Seconds</small></div>
                  <div class="tcall" id="tcall"></div>
                </div>
              </div>
              <div class="bid-actions">
                <button class="bid-btn" id="bidBtn"></button>
                <div class="jumps" id="jumps"></div>
                <div class="kbd-hint">Press <kbd>Space</kbd> to bid</div>
              </div>
            </div>
            <div class="panel gold-panel recent">
              <h3><span class="bars">▮▮▮</span> Recent bids</h3>
              <div class="history" id="history"></div>
            </div>
            <div class="panel host-bar hidden" id="hostBar">
              <span class="lbl">👑 Host controls</span>
              <button class="btn sm" id="pauseBtn"></button>
              <button class="btn sm" id="hammerBtn" title="Close bidding on this player now">🔨 Hammer now</button>
              <button class="btn sm danger" id="endBtn">End auction</button>
            </div>
            <div class="panel pad"><h3>Up next</h3><div class="upcoming-list" id="upcoming"></div></div>
          </section>
          <aside class="panel side-col">
            <div class="tabs" id="tabs">
              <button data-tab="chat">Chat<i class="badge hidden" id="unreadDot"></i></button>
              <button data-tab="log">Sold</button>
              <button data-tab="squad">My squad</button>
            </div>
            <div class="tab-body" data-body="chat">${chatHTML()}</div>
            <div class="tab-body" data-body="log" id="logList"></div>
            <div class="tab-body" data-body="squad" id="mySquad"></div>
            <div class="reacts">${REACTS.map((r) => `<button data-react="${r}">${r}</button>`).join('')}</div>
          </aside>
        </main>`;
      bindTopbar();
      bindChat();
      $$('#tabs [data-tab]').forEach((b) => (b.onclick = () => { sideTab = b.dataset.tab; if (sideTab === 'chat') unread = false; renderTabs(); }));
      $$('[data-react]').forEach((b) => (b.onclick = () => emit('react', { emoji: b.dataset.react })));
      $('#bidBtn').onclick = () => placeBid();
      $('#pauseBtn').onclick = () => emit(S.paused ? 'resume' : 'pause');
      $('#hammerBtn').onclick = () => emit('hammer');
      $('#endBtn').onclick = () => confirm('End the auction now and show results?') && emit('end');
      $('#brkEnd').onclick = () => emit('break:end');
      renderTabs();
    }

    const c = S.current;
    const player = c && P.get(c.playerId);
    const mine = myTeamId();

    // progress
    const done = Math.max(0, S.qIndex + (c && c.status !== 'bidding' ? 1 : 0));
    $('#progBar').style.width = S.qLength ? (done / S.qLength) * 100 + '%' : '0';
    $('#progTxt').textContent = `Player ${Math.min(S.qIndex + 1, S.qLength)} of ${S.qLength} · ${S.sold.length} sold`;
    $('#setTxt').textContent = player ? SETNAME.get(player.set) || '' : '';
    $('#roundPill').classList.toggle('hidden', S.round !== 'accelerated');
    $('#livePill').classList.toggle('paused', !!S.paused);
    $('#livePill span').textContent = S.paused ? 'Paused' : 'Live auction';

    renderBreak();

    // pause banner
    $('#pauseBanner').classList.toggle('hidden', !S.paused);
    if (S.paused) $('#pauseBanner').textContent = `⏸ ${S.pauseReason || 'Paused'}${isHost() ? ' — press Resume to continue' : ''}`;

    // player card: only rebuild when player or status changes, so animations play once
    const key = c ? `${c.playerId}:${c.status}` : 'none';
    if (key !== cardKey) {
      const newPlayer = !cardKey || !c || cardKey.split(':')[0] !== String(c.playerId);
      cardKey = key;
      const card = $('#playerCard');
      if (!player) {
        card.innerHTML = '<div class="empty">Getting the next player ready…</div>';
      } else {
        const r = ROLE[player.role];
        const soldTeam = c.status === 'sold' && T.get(c.bidder);
        card.style.setProperty('--rc', r.color);
        const parts = player.name.trim().split(/\s+/);
        const last = parts.length > 1 ? parts.pop() : parts[0];
        const first = parts.length && parts[0] !== last ? parts.join(' ') : '';
        card.innerHTML = `
          <div class="pc-photo avatar ${player.photo ? 'has-photo' : ''}"><span class="pc-initials">${esc(initials(player.name))}</span>${photoImg(player)}</div>
          <div class="pc-info">
            <span class="pc-num">#${String(player.id).padStart(3, '0')}</span>
            <div class="pname">${first ? `<span class="first">${esc(first)}</span>` : ''}<span class="last">${esc(last)}</span></div>
            <div class="meta">
              <span class="tag">${r.icon} ${r.label}</span>
              <span class="tag">${esc(player.country)}${player.overseas ? '' : ' · Indian'}</span>
              ${player.overseas ? '<span class="tag os">✈ Overseas</span>' : ''}
            </div>
            ${player.iplMatches != null ? `<div class="pc-stats">
              <div class="st-h">IPL record</div>
              <div class="st"><span>Matches</span><b>${player.iplMatches}</b></div>
              <div class="st"><span>Teams</span><b>${(player.iplTeams || []).length}</b></div>
              <div class="st"><span>Seasons</span><b>${(player.iplSeasons || []).join('–')}</b></div>
              <div class="st"><span>Status</span><b>${player.capped ? 'Capped' : 'Uncapped'}</b></div>
            </div>` : ''}
            <div class="pc-set">${esc(SETNAME.get(player.set) || '')}${S.round === 'accelerated' ? ' · Accelerated round' : ''}</div>
            <div class="base"><span>Base price</span><b>${money(player.base)}</b></div>
          </div>
          ${c.status === 'sold' ? `<div class="stamp sold" style="color:${soldTeam.color === '#1B2133' ? soldTeam.text : 'var(--green)'}">SOLD<small>${soldTeam.id} · ${money(c.bid)}</small></div>` : ''}
          ${c.status === 'unsold' ? '<div class="stamp unsold">UNSOLD</div>' : ''}`;
        if (newPlayer) {
          card.classList.remove('enter');
          void card.offsetWidth;
          card.classList.add('enter');
        }
      }
    }

    // bid amount + leader
    if (c) {
      const leader = c.bidder && T.get(c.bidder);
      const leaderOwner = leader && memberById(teamState(leader.id).ownerId);
      $('#bidLabel').textContent = c.status === 'sold' ? 'Sold for' : c.bid == null ? 'Opening bid' : 'Current highest bid';
      $('#bidAmount').textContent = money(c.bid ?? player.base);
      $('#bidLeader').innerHTML = leader
        ? `${crest(leader.id, 'lg')}<span class="ld-t"><b>${leader.id}${leader.id === mine ? ' <i>(you)</i>' : ''}</b><small>${esc(ownerName(leaderOwner) || leader.name)}${c.status === 'sold' ? ' · won it' : ''}</small></span>`
        : `<span class="ld-none">${c.status === 'unsold' ? 'No bids' : 'No bids yet — be the first!'}</span>`;
      $('#history').innerHTML = c.history.length
        ? c.history.slice().reverse().map((h, i) => `<div class="h ${i === 0 ? 'top' : ''}">${crest(h.teamId, 'sm')}<span class="h-t"><b>${h.teamId}</b> placed a bid of <b>${money(h.amount)}</b></span><time>${clock(h.at)}</time></div>`).join('')
        : '<div class="empty">No bids on this player yet</div>';
    }

    renderBidButton();

    // host bar
    $('#hostBar').classList.toggle('hidden', !isHost());
    $('#pauseBtn').textContent = S.paused ? '▶ Resume' : '⏸ Pause';
    $('#hammerBtn').disabled = !c || c.status !== 'bidding';

    // teams
    const teams = activeTeams();
    $('#teamList').innerHTML = teams.map((t) => {
      const info = T.get(t.id);
      const owner = t.ownerId && memberById(t.ownerId);
      const spentPct = Math.min(100, ((S.settings.purse - t.purse) / S.settings.purse) * 100);
      return `
        <button class="team-row ${c && c.bidder === t.id ? 'lead' : ''} ${t.id === mine ? 'me' : ''}" data-team="${t.id}" style="--c:${info.color}">
          ${crest(t.id)}
          <span class="tr-mid">
            <span class="tr-name"><b>${t.id}</b>${t.id === mine ? '<i class="you">(You)</i>' : ''}<i class="dot ${owner?.online ? 'on' : ''}"></i><span class="own">${owner ? esc(ownerName(owner)) : 'vacant'}</span>${owner ? voiceIcon(owner) : ''}</span>
            <span class="sub"><span>👥 ${t.squad.length}/${S.settings.squadMax}</span><span>✈ ${overseasCount(t)}/${S.settings.overseasMax}</span></span>
          </span>
          <span class="purse">${money(t.purse)}</span>
          <span class="meter"><i style="width:${spentPct}%"></i></span>
        </button>`;
    }).join('') || '<div class="empty">No teams yet</div>';
    $('#teamsHead').textContent = `Teams (${teams.length})`;
    $$('#teamList [data-team]').forEach((b) => (b.onclick = () => openTeam(b.dataset.team)));

    // upcoming
    $('#upcoming').innerHTML = S.upcoming.length
      ? S.upcoming.map((id) => {
          const p = P.get(id);
          preloadPhoto(p);
          return `<div class="up">${p.photo ? `<img class="up-ph" src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<div class="up-t"><b>${ROLE[p.role].icon} ${esc(p.name)}</b><span>${money(p.base)} · ${p.overseas ? '✈ ' + esc(p.country) : 'IND'}</span></div></div>`;
        }).join('')
      : `<div class="empty">${S.round === 'main' && S.settings.accelerated ? 'Accelerated round comes next' : 'Last player!'}</div>`;

    // sold log
    $('#logList').innerHTML = S.sold.length
      ? S.sold.slice().reverse().map((s) => {
          const p = P.get(s.playerId);
          return `<div class="log-item"><span class="nm">${esc(p.name)}</span><span class="pr">${money(s.price)}</span><span class="sub">${chip(s.teamId)} ${ROLE[p.role].label}${s.round === 'accelerated' ? ' · ⚡' : ''}</span></div>`;
        }).join('') + (S.unsold.length ? `<div class="empty">${S.unsold.length} unsold so far</div>` : '')
      : '<div class="empty">Nobody sold yet</div>';

    // my squad
    $('#mySquad').innerHTML = mine ? squadHTML(teamState(mine)) : `<div class="empty">You're spectating.<br/><br/><button class="btn sm" id="claimBtn2">Grab a free team</button></div>`;
    if ($('#claimBtn2')) $('#claimBtn2').onclick = openClaim;
  }

  // Strategic break: a full-screen list of everyone sold so far, while the song plays.
  let breakKey = null;
  function renderBreak() {
    const on = !!S.breakUntil;
    $('#breakScreen').classList.toggle('hidden', !on);
    $('#brkEnd').classList.toggle('hidden', !isHost());
    if (!on) {
      breakKey = null;
      return;
    }
    if (breakKey === S.breakUntil) return; // build the list once per break so it can scroll smoothly
    breakKey = S.breakUntil;
    const sold = S.sold.slice().sort((a, b) => b.price - a.price);
    const spent = sold.reduce((a, s) => a + s.price, 0);
    const top = sold[0];
    $('#brkSub').textContent = `${S.done} players done · ${sold.length} sold · ${S.unsold.length} unsold · next player comes up after the break`;
    $('#brkStats').innerHTML = `
      <div class="stat"><b>${sold.length}</b><span>Sold</span></div>
      <div class="stat"><b>${money(spent)}</b><span>Spent</span></div>
      <div class="stat"><b>${top ? esc(P.get(top.playerId).name) : '—'}</b><span>Most expensive${top ? ' · ' + money(top.price) : ''}</span></div>`;
    $('#brkList').innerHTML = sold.length
      ? sold.map((s, i) => {
          const p = P.get(s.playerId);
          return `<div class="brk-item" style="--d:${Math.min(i, 30) * 40}ms">
            <span class="brk-ph ${p.photo ? 'has-photo' : ''}">${esc(initials(p.name))}${photoImg(p)}</span>
            <span class="brk-nm"><b>${esc(p.name)}</b><small>${ROLE[p.role].icon} ${ROLE[p.role].label} · ${esc(p.country)}</small></span>
            ${crest(s.teamId, 'sm')}
            <span class="brk-pr">${money(s.price)}</span>
          </div>`;
        }).join('')
      : '<div class="empty">Nobody has been sold yet</div>';
    $('#brkList').scrollTop = 0;
  }

  function renderTabs() {
    $$('#tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === sideTab));
    $$('.side-col .tab-body').forEach((b) => b.classList.toggle('on', b.dataset.body === sideTab));
    const dot = $('#unreadDot');
    if (dot) dot.classList.toggle('hidden', !unread);
    if (sideTab === 'chat') renderChat();
  }

  // Same buying limits as the server (src/room.js RULES): why `team` cannot bid `amount` on `p`, or null.
  function ruleBlock(team, p, amount) {
    const R = D.rules;
    if (!R || !S.settings.buyRules) return null;
    if (p.set === R.marqueeSet) {
      const m1 = team.squad.filter((s) => P.get(s.playerId)?.set === R.marqueeSet);
      if (m1.length >= R.marqueeMaxPlayers) return `Marquee Set 1 limit reached (${R.marqueeMaxPlayers} players)`;
      const spent = m1.reduce((a, s) => a + s.price, 0);
      if (spent + amount > R.marqueeMaxSpend) {
        const left = R.marqueeMaxSpend - spent;
        return left < p.base ? 'Marquee Set 1 budget of ₹80 Cr used up' : `Marquee Set 1 budget: only ${money(left)} left`;
      }
    }
    if (amount >= R.bigBuyPrice && team.squad.filter((s) => s.price >= R.bigBuyPrice).length >= R.bigBuyMax) {
      return 'You already have a ₹25 Cr+ player';
    }
    return null;
  }

  // Returns { amount, reason } for my next bid.
  function bidState() {
    const c = S.current;
    const mine = myTeamId();
    if (!mine) return { spectate: true };
    if (!c || c.status !== 'bidding') return { reason: c?.status === 'sold' ? 'Sold!' : c?.status === 'unsold' ? 'Unsold' : 'Waiting…' };
    if (S.paused) return { reason: 'Paused' };
    if (c.bidder === mine) return { leading: true, reason: "You're the highest bidder" };
    const team = teamState(mine);
    const p = P.get(c.playerId);
    const amount = c.nextBid;
    if (team.squad.length >= S.settings.squadMax) return { reason: 'Your squad is full' };
    if (p.overseas && overseasCount(team) >= S.settings.overseasMax) return { reason: 'Overseas slots full' };
    if (amount > team.purse) return { reason: `Not enough purse (${money(team.purse)} left)` };
    const rule = ruleBlock(team, p, amount);
    if (rule) return { reason: rule };
    return { amount, team, player: p };
  }

  function renderBidButton() {
    const btn = $('#bidBtn');
    if (!btn) return;
    const st = bidState();
    btn.className = 'bid-btn';
    if (st.spectate) {
      btn.disabled = false;
      btn.classList.add('spectate');
      btn.innerHTML = '👀 Spectating — tap to grab a free team';
      $('#jumps').innerHTML = '';
      return;
    }
    if (st.reason) {
      btn.disabled = true;
      if (st.leading) btn.classList.add('leading');
      btn.innerHTML = esc(st.reason) + (st.leading ? '<small>Hold tight…</small>' : '');
      $('#jumps').innerHTML = '';
      return;
    }
    btn.disabled = Date.now() < bidLock;
    btn.innerHTML = `<span class="bid-main">${GAVEL_SVG} BID ${money(st.amount)}</span><small>${S.current.bid == null ? 'Open at base price' : 'Raise by ' + money(st.amount - S.current.bid)}</small>`;
    const opts = [];
    let a = st.amount;
    a += increment(a);
    opts.push(a);
    opts.push(st.amount + 50);
    opts.push(st.amount + 100);
    const uniq = [...new Set(opts)].filter((v) => v > st.amount && v <= st.team.purse && !ruleBlock(st.team, st.player, v)).sort((x, y) => x - y);
    $('#jumps').innerHTML = uniq.map((v) => `<button data-amt="${v}">${money(v)}</button>`).join('');
    $$('#jumps [data-amt]').forEach((b) => (b.onclick = () => placeBid(Number(b.dataset.amt))));
  }

  async function placeBid(amount) {
    const st = bidState();
    if (st.spectate) return openClaim();
    if (st.reason || Date.now() < bidLock) return;
    bidLock = Date.now() + 350;
    $('#bidBtn').disabled = true;
    await emit('bid', { amount: amount || st.amount });
    bidLock = 0;
    renderBidButton();
  }

  document.addEventListener('keydown', (e) => {
    if (view !== 'auction') return;
    if (e.target.matches('input, textarea, select')) return;
    if (e.code === 'Space' || e.key === 'b' || e.key === 'B') {
      e.preventDefault();
      placeBid();
    }
  });

  // countdown ring, driven by the server's endsAt
  const CIRC = 2 * Math.PI * 52;
  function tick() {
    requestAnimationFrame(tick);
    if (view === 'lobby' && S && S.autoStartAt) {
      const el = $('#autoSec');
      const s = String(Math.max(0, Math.ceil((S.autoStartAt - (Date.now() + offset)) / 1000)));
      if (el && el.textContent !== s) el.textContent = s;
    }
    if (view === 'auction' && S && S.breakUntil) {
      const left = Math.max(0, S.breakUntil - (Date.now() + offset));
      const s = Math.ceil(left / 1000);
      const txt = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      const el = $('#brkTimer');
      if (el && el.textContent !== txt) el.textContent = txt;
      // scroll through the whole list during the break: hold 5 s at the top, reach the end 10 s before the bell
      const list = $('#brkList');
      const total = Math.max(1, S.breakUntil - (S.breakStartedAt || S.breakUntil - 120000));
      if (list && !list.matches(':hover')) {
        const frac = Math.min(1, Math.max(0, (total - left - 5000) / Math.max(1, total - 15000)));
        list.scrollTop = (list.scrollHeight - list.clientHeight) * frac;
      }
    }
    if (view !== 'auction' || !S || !S.current) return;
    const c = S.current;
    const ring = $('#ring');
    if (!ring) return;
    let left;
    if (c.status !== 'bidding') left = 0;
    else if (S.paused) left = c.remaining ?? 0;
    else left = Math.max(0, c.endsAt - (Date.now() + offset));
    const base = S.settings.bidTimer * 1000;
    const total = c.bid == null ? base + 5000 : base;
    const frac = Math.max(0, Math.min(1, left / total));
    ring.style.strokeDashoffset = String(CIRC * (1 - frac));
    ring.style.stroke = frac > 0.25 ? 'var(--gold)' : 'var(--red)';
    const sec = Math.ceil(left / 1000);
    const tnum = $('#tnum');
    const txt = c.status === 'bidding' ? String(sec) : c.status === 'sold' ? '✓' : '✕';
    if (tnum.textContent !== txt) tnum.textContent = txt;
    const urgent = c.status === 'bidding' && !S.paused && sec <= 3;
    $('#timer').classList.toggle('urgent', urgent);
    const call = c.status !== 'bidding' || S.paused || c.bid == null ? '' : sec <= 2 ? 'Going twice…' : sec <= 4 ? 'Going once…' : '';
    const tc = $('#tcall');
    if (tc.textContent !== call) tc.textContent = call;
    if (urgent && sec !== lastSec && sec > 0) sfx.tick();
    // Last 5 seconds (3 with the 5-second timer, or it would fire on every bid): the auctioneer's
    // last call, once per bid (a new bid resets the clock and the call).
    const callAt = S.settings.bidTimer <= 5 ? 3 : 5;
    const callKey = `${c.playerId}:${c.bid ?? 'base'}`;
    if (c.status === 'bidding' && !S.paused && sec <= callAt && sec > 0 && left > 0 && lastCallKey !== callKey) {
      lastCallKey = callKey;
      const lead = c.bidder && T.get(c.bidder);
      say(lead ? `Last call! ${spokenMoney(c.bid)}, ${lead.name}!` : 'Last call, everyone!', { interrupt: true });
    }
    lastSec = sec;
    // re-enable the bid button after the local anti-double-click lock expires
    if (bidLock && Date.now() > bidLock) {
      bidLock = 0;
      renderBidButton();
    }
  }
  requestAnimationFrame(tick);

  function squadHTML(team) {
    const spent = team.squad.reduce((a, s) => a + s.price, 0);
    const groups = ROLE_ORDER.map((r) => {
      const list = team.squad.filter((s) => P.get(s.playerId).role === r);
      if (!list.length) return '';
      return `<div class="role-group"><div class="rg-h">${ROLE[r].icon} ${ROLE[r].label}s · ${list.length}</div>
        ${list.map((s) => {
          const p = P.get(s.playerId);
          return `<div class="sq"><span>${esc(p.name)}${p.overseas ? `<span class="os">✈ ${esc(p.country)}</span>` : ''}</span><b>${money(s.price)}</b></div>`;
        }).join('')}</div>`;
    }).join('');
    return `
      <div class="squad-summary">
        <div class="stat"><b>${money(team.purse)}</b><span>Left</span></div>
        <div class="stat"><b>${team.squad.length}/${S.settings.squadMax}</b><span>Players</span></div>
        <div class="stat"><b>${overseasCount(team)}/${S.settings.overseasMax}</b><span>Overseas</span></div>
      </div>
      ${D.rules && S.settings.buyRules ? (() => {
        const R = D.rules;
        const m1 = team.squad.filter((s) => P.get(s.playerId)?.set === R.marqueeSet);
        const big = team.squad.filter((s) => s.price >= R.bigBuyPrice).length;
        return `<div class="rule-line">Marquee Set 1: <b>${m1.length}/${R.marqueeMaxPlayers}</b> players · <b>${money(m1.reduce((a, s) => a + s.price, 0))}</b> of ${money(R.marqueeMaxSpend)} · ₹25 Cr+ buys: <b>${big}/${R.bigBuyMax}</b></div>`;
      })() : ''}
      ${groups || '<div class="empty">No players yet</div>'}
      ${team.squad.length ? `<div class="muted" style="font-size:12px;text-align:center">Spent ${money(spent)}</div>` : ''}`;
  }

  function openModal(html) {
    $('#modalBody').innerHTML = html;
    $('#modal').classList.remove('hidden');
  }
  function closeModal() {
    $('#modal').classList.add('hidden');
  }
  $('#modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal();
  });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModal());

  function openTeam(id) {
    const t = T.get(id);
    const st = teamState(id);
    const owner = st.ownerId && memberById(st.ownerId);
    openModal(`
      <div class="tr-head">${chip(id, 'lg')}<div class="nm"><b>${esc(t.name)}</b><span>${owner ? esc(ownerName(owner)) : 'Vacant'}</span></div></div>
      ${squadHTML(st)}`);
  }

  function openClaim() {
    const isBotTeam = (t) => t.ownerId && memberById(t.ownerId)?.bot;
    const free = S.teams.filter((t) => !t.ownerId || isBotTeam(t));
    if (!free.length) return toast('All 10 teams are taken — enjoy the show!', 'warn');
    openModal(`
      <h2>Grab a free team</h2>
      <p class="muted" style="font-size:14px;margin:0">Vacant teams keep any players already bought. New teams start with the full purse. 🤖 Bot teams: you take over the bot's squad and purse.</p>
      <div class="claim-grid">
        ${free.map((t) => {
          const info = T.get(t.id);
          return `<button class="team-card" data-claim="${t.id}" style="--c:${info.color}">
            ${chip(t.id, 'lg')}<span class="tname">${esc(info.name)}</span>
            <span class="owner">${isBotTeam(t) ? '🤖 Take over · ' : ''}${money(t.purse)} · ${t.squad.length} players</span></button>`;
        }).join('')}
      </div>`);
    $$('[data-claim]').forEach((b) => (b.onclick = async () => {
      const r = await emit('team:pick', { teamId: b.dataset.claim });
      if (r.ok) closeModal();
    }));
  }

  // ----- RESULTS -----
  function renderResults() {
    const first = view !== 'results';
    view = 'results';
    cardKey = null;
    const teams = activeTeams().slice().sort((a, b) => b.squad.length - a.squad.length || a.purse - b.purse);
    const total = S.sold.reduce((a, s) => a + s.price, 0);
    const top = S.sold.slice().sort((a, b) => b.price - a.price);
    const best = top[0];
    const steal = S.sold.filter((s) => s.price === P.get(s.playerId).base).sort((a, b) => P.get(b.playerId).base - P.get(a.playerId).base)[0];
    const biggestSpender = teams.slice().sort((a, b) => a.purse - b.purse)[0];
    const premium = S.sold.map((s) => ({ ...s, x: s.price / P.get(s.playerId).base })).sort((a, b) => b.x - a.x)[0];
    const teamOwnerName = (id) => ownerName(memberById(teamState(id).ownerId)) || T.get(id).name;

    $('#app').innerHTML = `
      ${topbar()}
      <main class="results">
        <section class="panel results-hero">
          <div>
            <div class="eyebrow">Auction complete</div>
            <h1>🏆 That's a wrap!</h1>
            <div class="muted">${S.sold.length} players sold for ${money(total)} · ${S.unsold.length} went unsold</div>
          </div>
          <div class="actions">
            <button class="btn" id="copySummary">📋 Copy summary</button>
            ${isHost() ? '<button class="btn primary" id="againBtn">🔁 New auction, same room</button>' : ''}
          </div>
        </section>
        <section class="highlights">
          ${best ? `<div class="hl"><div class="eyebrow">💰 Most expensive</div><div class="v">${esc(P.get(best.playerId).name)}</div><div class="s">${chip(best.teamId)} ${money(best.price)}</div></div>` : ''}
          ${premium && premium.x > 1 ? `<div class="hl"><div class="eyebrow">🔥 Biggest bidding war</div><div class="v">${esc(P.get(premium.playerId).name)}</div><div class="s">${chip(premium.teamId)} ${premium.x.toFixed(1)}× base price</div></div>` : ''}
          ${steal ? `<div class="hl"><div class="eyebrow">🕵️ Steal of the night</div><div class="v">${esc(P.get(steal.playerId).name)}</div><div class="s">${chip(steal.teamId)} at base ${money(steal.price)}</div></div>` : ''}
          ${biggestSpender ? `<div class="hl"><div class="eyebrow">💸 Big spender</div><div class="v">${esc(teamOwnerName(biggestSpender.id))}</div><div class="s">${chip(biggestSpender.id)} spent ${money(S.settings.purse - biggestSpender.purse)}</div></div>` : ''}
        </section>
        <section class="team-results">
          ${teams.map((t) => {
            const info = T.get(t.id);
            return `<div class="panel tr-card" style="--c:${info.color}">
              <div class="tr-head">${chip(t.id, 'lg')}<div class="nm"><b>${esc(info.name)}</b><span>${esc(teamOwnerName(t.id))}</span></div></div>
              ${squadHTML(t)}
            </div>`;
          }).join('') || '<div class="empty">No teams took part</div>'}
        </section>
      </main>`;
    bindTopbar();
    $('#copySummary').onclick = () => {
      const lines = [`🏏 IPL Mock Auction — Room ${S.code}`, ''];
      for (const t of teams) {
        lines.push(`${t.id} (${teamOwnerName(t.id)}) — ${t.squad.length} players, ${money(S.settings.purse - t.purse)} spent`);
        for (const s of t.squad.slice().sort((a, b) => b.price - a.price)) lines.push(`  • ${P.get(s.playerId).name} ${money(s.price)}`);
        lines.push('');
      }
      const text = lines.join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
        .then(() => toast('Summary copied — paste it in the group!', 'good'))
        .catch(() => prompt('Copy:', text));
    };
    if ($('#againBtn')) $('#againBtn').onclick = () => emit('lobby');
    if (first) confetti(T.get(teams[0]?.id));
  }

  // ---------- boot ----------
  fetch('/api/data')
    .then((r) => r.json())
    .then((data) => {
      D = data;
      D.players.forEach((p) => P.set(p.id, p));
      D.teams.forEach((t) => T.set(t.id, t));
      D.sets.forEach((s) => SETNAME.set(s.id, s.name));
      // start downloading the music now so it plays the instant the visitor taps
      if (D.audio) {
        track(D.audio.home);
        track(D.audio.lobby);
      }
      showSplash();
      const m = location.pathname.match(/^\/room\/([A-Za-z]{6})/);
      if (m && localStorage.gavelName) {
        roomCode = m[1].toUpperCase();
        $('#app').innerHTML = '<div class="boot">Joining room…</div>';
        if (socket.connected) joinRoom(roomCode, null, true);
      } else {
        renderHome();
      }
    })
    .catch(() => {
      $('#app').innerHTML = '<div class="boot">Could not reach the server. It may be waking up — refresh in a few seconds.</div>';
    });
})();
