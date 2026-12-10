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
  const chip = (id, cls = '') => {
    const t = T.get(id);
    return t ? `<span class="chip ${cls}" style="--c:${t.color};--t:${t.text}">${t.id}</span>` : '';
  };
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
    });
  }

  function leaveLocal() {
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
      sfx.sold();
      if (e.teamId === mine) {
        toast(`You signed ${P.get(e.playerId).name} for ${money(e.amount)} 🎉`, 'good');
        confetti(T.get(e.teamId));
      }
    } else if (e.type === 'unsold') {
      sfx.unsold();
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

  const credits = (cls = '') => `<div class="credit-pill ${cls}"><span class="spark">✦</span> Made by <b>Vansh Tiwari</b> and <b>Ashutosh Pandey</b></div>`;

  // ---------- views ----------
  function render(prev) {
    if (!S) return renderHome();
    if (S.phase === 'lobby') renderLobby();
    else if (S.phase === 'auction') renderAuction(prev);
    else renderResults();
    syncTune();
  }

  function topbar(extra = '') {
    return `
      <header class="topbar">
        <a class="logo" href="/" data-home>GAVEL<span>.</span></a>
        ${credits('in-bar')}
        ${extra || '<div class="spacer"></div>'}
        <button class="code-pill" id="codePill" title="Copy invite link">${esc(S.code)} <span>⧉</span></button>
        <button class="icon-btn" id="muteBtn" title="Sound on/off">${muted ? '🔇' : '🔊'}</button>
        <button class="icon-btn" id="leaveBtn" title="Leave room">⎋</button>
      </header>`;
  }

  function bindTopbar() {
    $('#codePill').onclick = copyInvite;
    $('#muteBtn').onclick = () => {
      muted = !muted;
      localStorage.gavelMuted = muted ? '1' : '0';
      $('#muteBtn').textContent = muted ? '🔇' : '🔊';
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
    const path = location.pathname.match(/^\/room\/([A-Za-z]{6})/);
    const code = prefillCode || (path ? path[1].toUpperCase() : '');
    const last = localStorage.gavelRoom;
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
               <button type="button" class="btn big" id="createBtn">Create a new room</button>`
            : `<button type="button" class="btn primary big" id="createBtn">Create a room</button>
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
      socket.emit('room:create', { name: n, token }, (res) => {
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
        <input id="chatIn" maxlength="240" placeholder="Trash talk here…" />
        <button class="btn sm">Send</button>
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
          if (m.system) return `<div class="msg sys">${esc(m.text)}</div>`;
          const t = T.get(m.teamId);
          const color = t ? (t.color === '#1B2133' ? t.text : t.color) : 'var(--gold)';
          return `<div class="msg"><span class="who" style="color:${color}">${esc(m.name)}</span>${esc(m.text)}</div>`;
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
      const quickN = D.players.filter((p) => D.sets.find((s) => s.id === p.set)?.quick).length;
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
                <label>Player pool<select class="field" data-set="pool"><option value="quick">Quick · ${quickN} stars</option><option value="full">Full · ${D.players.length} players</option></select></label>
                <label>Accelerated round<select class="field" data-set="accelerated"><option value="true">On — unsold return</option><option value="false">Off</option></select></label>
              </div>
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
          if (k === 'accelerated') v = v === 'true';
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
          <span class="owner">${owner ? `<i class="dot ${owner.online ? 'on' : ''}"></i>${esc(owner.name)}` : 'Available — tap to pick'}</span>
        </button>`;
    }).join('');
    $$('#teamGrid [data-team]').forEach((b) => {
      b.onclick = () => (b.dataset.team === mine ? emit('team:release') : emit('team:pick', { teamId: b.dataset.team }));
    });

    $('#memCount').textContent = `(${S.members.length})`;
    $('#memberList').innerHTML = S.members.map((m) => `
      <li>
        <i class="dot ${m.online ? 'on' : ''}"></i>
        <span class="nm">${esc(m.name)}${m.id === you ? ' <span class="muted">(you)</span>' : ''}${m.id === S.hostId ? ' 👑' : ''}</span>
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

    const owners = S.members.filter((m) => m.teamId).length;
    const total = D.teams.length;
    const need = S.minTeams || total;
    const ready = owners >= need;
    const auto = S.autoStartAt
      ? `<div class="autostart">🔥 All ${total} teams are in! Auction starts in <b id="autoSec">${Math.max(0, Math.ceil((S.autoStartAt - (Date.now() + offset)) / 1000))}</b>s</div>`
      : `<div class="team-count"><b>${owners}/${total}</b> teams joined${ready ? '' : ` · waiting for ${need - owners} more`}<div class="bar"><i style="width:${(owners / total) * 100}%"></i></div></div>`;
    $('#startBox').innerHTML = host
      ? `${auto}<button class="btn primary big" id="startBtn" ${ready ? '' : 'disabled'}>🔨 ${S.autoStartAt ? 'Start now' : 'Start auction'}</button>
         <div class="hint">${ready ? 'Everyone is in — start whenever you are ready.' : `The auction can start once all ${need} teams have joined. Share the invite link!`}</div>`
      : `${auto}${S.autoStartAt ? '' : `<div class="hint">⏳ The auction starts when all ${need} teams have joined.</div>`}`;
    if ($('#startBtn')) $('#startBtn').onclick = () => emit('start');
  }

  // ----- AUCTION -----
  function renderAuction(prev) {
    if (view !== 'auction') {
      view = 'auction';
      cardKey = null;
      $('#app').innerHTML = `
        ${topbar(`<div class="progress"><span class="round-pill hidden" id="roundPill">Accelerated</span><div class="bar"><i id="progBar"></i></div><span id="progTxt"></span></div><div class="spacer"></div>`)}
        <div class="pause-banner hidden" id="pauseBanner"></div>
        <main class="auction">
          <aside class="panel teams-col"><h3>Teams</h3><div id="teamList"></div></aside>
          <section class="stage">
            <div class="player-card" id="playerCard"></div>
            <div class="panel bid-zone">
              <div class="bid-top">
                <div class="cur">
                  <div class="eyebrow" id="bidLabel">Current bid</div>
                  <div class="amount" id="bidAmount">—</div>
                  <div class="leader" id="bidLeader"></div>
                </div>
                <div class="timer" id="timer">
                  <svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="52"/><circle class="prog" id="ring" cx="60" cy="60" r="52"/></svg>
                  <div class="tnum" id="tnum"></div>
                  <div class="tcall" id="tcall"></div>
                </div>
              </div>
              <div class="bid-actions">
                <button class="bid-btn" id="bidBtn"></button>
                <div class="jumps" id="jumps"></div>
                <div class="kbd-hint">Press <kbd>Space</kbd> to bid</div>
              </div>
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
      renderTabs();
    }

    const c = S.current;
    const player = c && P.get(c.playerId);
    const mine = myTeamId();

    // progress
    const done = Math.max(0, S.qIndex + (c && c.status !== 'bidding' ? 1 : 0));
    $('#progBar').style.width = S.qLength ? (done / S.qLength) * 100 + '%' : '0';
    $('#progTxt').textContent = `Player ${Math.min(S.qIndex + 1, S.qLength)} of ${S.qLength} · ${S.sold.length} sold`;
    $('#roundPill').classList.toggle('hidden', S.round !== 'accelerated');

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
        card.innerHTML = `
          <div class="pc-top">
            <span class="eyebrow">${esc(SETNAME.get(player.set) || '')}${S.round === 'accelerated' ? ' · Accelerated round' : ''}</span>
            <span class="eyebrow">#${player.id}</span>
          </div>
          <div class="pc-body">
            <div class="avatar ${player.photo ? 'has-photo' : ''}">${esc(initials(player.name))}${photoImg(player)}<span class="ri">${r.icon}</span></div>
            <div>
              <div class="pname">${esc(player.name)}</div>
              <div class="meta">
                <span class="tag">${r.icon} ${r.label}</span>
                <span class="tag ${player.overseas ? 'os' : ''}">${esc(player.country)}${player.overseas ? ' · ✈ Overseas' : ' · Indian'}</span>
              </div>
              <div class="base">Base price <b>${money(player.base)}</b></div>
            </div>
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
      $('#bidLabel').textContent = c.status === 'sold' ? 'Sold for' : c.bid == null ? 'Opening bid' : 'Current bid';
      $('#bidAmount').textContent = money(c.bid ?? player.base);
      $('#bidLeader').innerHTML = leader
        ? `${chip(leader.id, 'lg')} <span><b>${esc(leaderOwner?.name || leader.name)}</b>${leader.id === mine ? ' (you)' : ''} ${c.status === 'sold' ? 'won it' : 'leads'}</span>`
        : c.status === 'unsold' ? '<span>No bids</span>' : '<span>No bids yet — be the first!</span>';
      $('#history').innerHTML = c.history.slice().reverse().map((h) => `<span class="h">${chip(h.teamId)}${money(h.amount)}</span>`).join('');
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
          ${chip(t.id)}
          <span class="who"><i class="dot ${owner?.online ? 'on' : ''}"></i><span>${owner ? esc(owner.name) : '<i class="muted">vacant</i>'}</span></span>
          <span class="purse">${money(t.purse)}</span>
          <span class="sub"><span>👥 ${t.squad.length}/${S.settings.squadMax}</span><span>✈ ${overseasCount(t)}/${S.settings.overseasMax}</span></span>
          <span class="meter"><i style="width:${spentPct}%"></i></span>
        </button>`;
    }).join('') || '<div class="empty">No teams yet</div>';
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

  function renderTabs() {
    $$('#tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === sideTab));
    $$('.side-col .tab-body').forEach((b) => b.classList.toggle('on', b.dataset.body === sideTab));
    const dot = $('#unreadDot');
    if (dot) dot.classList.toggle('hidden', !unread);
    if (sideTab === 'chat') renderChat();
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
    return { amount, team };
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
    btn.innerHTML = `BID ${money(st.amount)}<small>${S.current.bid == null ? 'Open at base price' : 'Raise by ' + money(st.amount - S.current.bid)}</small>`;
    const opts = [];
    let a = st.amount;
    a += increment(a);
    opts.push(a);
    opts.push(st.amount + 50);
    opts.push(st.amount + 100);
    const uniq = [...new Set(opts)].filter((v) => v > st.amount && v <= st.team.purse).sort((x, y) => x - y);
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
    ring.style.stroke = frac > 0.5 ? 'var(--green)' : frac > 0.25 ? 'var(--gold)' : 'var(--red)';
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
      <div class="tr-head">${chip(id, 'lg')}<div class="nm"><b>${esc(t.name)}</b><span>${owner ? esc(owner.name) : 'Vacant'}</span></div></div>
      ${squadHTML(st)}`);
  }

  function openClaim() {
    const free = S.teams.filter((t) => !t.ownerId);
    if (!free.length) return toast('All 10 teams are taken — enjoy the show!', 'warn');
    openModal(`
      <h2>Grab a free team</h2>
      <p class="muted" style="font-size:14px;margin:0">Vacant teams keep any players already bought. New teams start with the full purse.</p>
      <div class="claim-grid">
        ${free.map((t) => {
          const info = T.get(t.id);
          return `<button class="team-card" data-claim="${t.id}" style="--c:${info.color}">
            ${chip(t.id, 'lg')}<span class="tname">${esc(info.name)}</span>
            <span class="owner">${money(t.purse)} · ${t.squad.length} players</span></button>`;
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
    const ownerName = (id) => memberById(teamState(id).ownerId)?.name || T.get(id).name;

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
          ${biggestSpender ? `<div class="hl"><div class="eyebrow">💸 Big spender</div><div class="v">${esc(ownerName(biggestSpender.id))}</div><div class="s">${chip(biggestSpender.id)} spent ${money(S.settings.purse - biggestSpender.purse)}</div></div>` : ''}
        </section>
        <section class="team-results">
          ${teams.map((t) => {
            const info = T.get(t.id);
            return `<div class="panel tr-card" style="--c:${info.color}">
              <div class="tr-head">${chip(t.id, 'lg')}<div class="nm"><b>${esc(info.name)}</b><span>${esc(ownerName(t.id))}</span></div></div>
              ${squadHTML(t)}
            </div>`;
          }).join('') || '<div class="empty">No teams took part</div>'}
        </section>
      </main>`;
    bindTopbar();
    $('#copySummary').onclick = () => {
      const lines = [`🏏 IPL Mock Auction — Room ${S.code}`, ''];
      for (const t of teams) {
        lines.push(`${t.id} (${ownerName(t.id)}) — ${t.squad.length} players, ${money(S.settings.purse - t.purse)} spent`);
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
