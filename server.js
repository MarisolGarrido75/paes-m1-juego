// Juego tipo Kahoot – PAES Matemática M1
// Servidor autoritativo: las respuestas correctas y los tiempos viven aquí.
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const BANK = require('./questions');

const PORT = process.env.PORT || 3000;
const HOST_PASSWORD = process.env.HOST_PASSWORD || '';
const EJES = BANK.EJES;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Solo se sirven estos archivos (nunca server.js ni questions.js, que contienen las respuestas)
const send = (f) => (_req, res) => res.sendFile(path.join(__dirname, f));
app.get('/', send('index.html'));
app.get('/host', send('host.html'));
app.get('/style.css', send('style.css'));
app.get('/common.js', send('common.js'));
app.use('/katex', express.static(path.join(__dirname, 'node_modules/katex/dist')));
app.get('/health', (_req, res) => res.send('ok'));
app.get('/api/config', (_req, res) => res.json({ needsPassword: !!HOST_PASSWORD }));

/** @type {Map<string, any>} */
const games = new Map();

const rid = () => crypto.randomBytes(8).toString('hex');
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
function newPin() {
  for (let i = 0; i < 50; i++) {
    const pin = String(crypto.randomInt(100000, 1000000));
    if (!games.has(pin)) return pin;
  }
  throw new Error('sin PIN libre');
}

// ---------- Construcción de un juego ----------
function buildQuestions(ejes, n) {
  const pool = BANK.filter((q) => ejes.includes(q.eje));
  const chosen = shuffle(pool).slice(0, n);
  return chosen.map((q) => {
    const opts = q.o.map((text, i) => ({ text, ok: i === 0 }));
    const mixed = shuffle(opts);
    return {
      eje: q.eje,
      text: q.text,
      ex: q.ex,
      opts: mixed.map((o) => o.text),
      correct: mixed.findIndex((o) => o.ok),
    };
  });
}

// ---------- Vistas ----------
const remaining = (g) => (g.state === 'question' ? Math.max(0, g.endsAt - Date.now()) : 0);
const qPublic = (g) => {
  const q = g.qs[g.idx];
  return { text: q.text, opts: q.opts, eje: q.eje };
};

function ranking(g) {
  const list = [...g.players.values()]
    .map((p) => ({ id: p.id, name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  let rank = 0;
  let prev = null;
  list.forEach((p, i) => {
    if (p.score !== prev) rank = i + 1;
    p.rank = rank;
    prev = p.score;
  });
  return list;
}

function results(g) {
  return {
    questions: g.qs.slice(0, g.idx + 1).map((q) => ({ eje: q.eje, text: q.text })),
    rows: ranking(g).map((r) => {
      const p = g.players.get(r.id);
      return { name: p.name, score: p.score, log: p.log };
    }),
  };
}

function hostView(g) {
  const players = [...g.players.values()];
  const v = {
    pin: g.pin,
    state: g.state,
    idx: g.idx,
    total: g.qs.length,
    limit: g.limit,
    joinUrl: g.joinUrl,
    qr: g.state === 'lobby' ? g.qr : undefined,
    ejes: g.ejes,
    players: players.map((p) => ({ name: p.name, score: p.score, connected: p.connected, answered: g.answers.has(p.id) })),
    answered: g.answers.size,
  };
  if (g.state === 'question' || g.state === 'reveal') {
    v.question = qPublic(g);
    v.remainingMs = remaining(g);
  }
  if (g.state === 'reveal') {
    v.reveal = { correct: g.qs[g.idx].correct, counts: g.counts, ex: g.qs[g.idx].ex };
    v.top = ranking(g).slice(0, 5).map(({ name, score, rank }) => ({ name, score, rank }));
  }
  if (g.state === 'final') {
    v.ranking = ranking(g).map(({ name, score, rank }) => ({ name, score, rank }));
    v.results = results(g);
  }
  return v;
}

function playerView(g, p) {
  const v = {
    pin: g.pin,
    state: g.state,
    name: p.name,
    score: p.score,
    idx: g.idx,
    total: g.qs.length,
    limit: g.limit,
    nPlayers: g.players.size,
  };
  if (g.state === 'question' || g.state === 'reveal') {
    v.question = qPublic(g);
    v.remainingMs = remaining(g);
    const a = g.answers.get(p.id);
    v.answered = !!a;
    v.choice = a ? a.choice : null;
  }
  if (g.state === 'reveal') {
    const rk = ranking(g);
    const me = rk.find((r) => r.id === p.id);
    v.reveal = { correct: g.qs[g.idx].correct, ex: g.qs[g.idx].ex };
    v.last = p.last;
    v.rank = me ? me.rank : null;
    v.top = rk.slice(0, 5).map(({ name, score, rank }) => ({ name, score, rank }));
  }
  if (g.state === 'final') {
    const rk = ranking(g);
    const me = rk.find((r) => r.id === p.id);
    v.rank = me ? me.rank : null;
    v.top = rk.slice(0, 5).map(({ name, score, rank }) => ({ name, score, rank }));
    v.correctCount = p.log.filter((l) => l.ok).length;
  }
  return v;
}

function broadcast(g) {
  g.touched = Date.now();
  io.to('host:' + g.pin).emit('host:update', hostView(g));
  for (const p of g.players.values()) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('player:update', playerView(g, p));
  }
}

// ---------- Flujo ----------
function startQuestion(g) {
  clearTimeout(g.timer);
  g.idx += 1;
  g.state = 'question';
  g.answers = new Map();
  g.counts = [0, 0, 0, 0];
  g.startedAt = Date.now();
  g.endsAt = g.startedAt + g.limit * 1000;
  g.timer = setTimeout(() => endQuestion(g), g.limit * 1000 + 600); // 600 ms de gracia por latencia
  broadcast(g);
}

function endQuestion(g) {
  if (g.state !== 'question') return;
  clearTimeout(g.timer);
  const q = g.qs[g.idx];
  const limitMs = g.limit * 1000;
  for (const p of g.players.values()) {
    const a = g.answers.get(p.id);
    let ok = false;
    let pts = 0;
    if (a) g.counts[a.choice] += 1;
    if (a && a.choice === q.correct) {
      ok = true;
      p.streak += 1;
      const base = Math.round(1000 * (1 - 0.5 * Math.min(a.ms, limitMs) / limitMs));
      const bonus = Math.min(p.streak - 1, 5) * 50; // racha: +50 por acierto seguido (máx. +250)
      pts = base + bonus;
    } else {
      p.streak = 0;
    }
    p.score += pts;
    p.last = { ok, pts, choice: a ? a.choice : null, streak: p.streak };
    p.log.push({ c: a ? a.choice : null, ok, pts, ms: a ? a.ms : null });
  }
  g.state = 'reveal';
  broadcast(g);
}

function allAnswered(g) {
  const live = [...g.players.values()].filter((p) => p.connected);
  return live.length > 0 && live.every((p) => g.answers.has(p.id));
}

// ---------- Sockets ----------
io.on('connection', (socket) => {
  const gameOf = () => games.get(socket.data.pin);
  const isHost = () => {
    const g = gameOf();
    return g && socket.data.role === 'host' && g.hostToken === socket.data.hostToken;
  };

  socket.on('host:create', async (cfg, cb) => {
    try {
      if (HOST_PASSWORD && (!cfg || cfg.password !== HOST_PASSWORD)) return cb({ ok: false, error: 'Contraseña incorrecta.' });
      const ejes = (Array.isArray(cfg.ejes) ? cfg.ejes : []).filter((e) => EJES.includes(e));
      if (!ejes.length) return cb({ ok: false, error: 'Elige al menos un eje.' });
      const limit = Math.min(120, Math.max(10, parseInt(cfg.limit, 10) || 30));
      const n = Math.min(40, Math.max(1, parseInt(cfg.n, 10) || 10));
      const qs = buildQuestions(ejes, n);
      if (!qs.length) return cb({ ok: false, error: 'No hay preguntas para esos ejes.' });
      const pin = newPin();
      const proto = socket.handshake.headers['x-forwarded-proto'] || 'http';
      const host = socket.handshake.headers.host;
      const joinUrl = `${proto}://${host}/?pin=${pin}`;
      const g = {
        pin, hostToken: rid(), state: 'lobby', qs, ejes, limit, idx: -1, joinUrl,
        qr: await QRCode.toDataURL(joinUrl, { margin: 1, width: 240 }),
        players: new Map(), answers: new Map(), counts: [0, 0, 0, 0],
        endsAt: 0, startedAt: 0, timer: null, touched: Date.now(),
      };
      games.set(pin, g);
      socket.data = { role: 'host', pin, hostToken: g.hostToken };
      socket.join('host:' + pin);
      cb({ ok: true, pin, hostToken: g.hostToken });
      broadcast(g);
    } catch (e) {
      console.error(e);
      cb({ ok: false, error: 'No se pudo crear el juego.' });
    }
  });

  socket.on('host:resume', ({ pin, hostToken } = {}, cb) => {
    const g = games.get(String(pin));
    if (!g || g.hostToken !== hostToken) return cb({ ok: false });
    socket.data = { role: 'host', pin: g.pin, hostToken };
    socket.join('host:' + g.pin);
    cb({ ok: true });
    socket.emit('host:update', hostView(g));
  });

  socket.on('host:next', () => {
    if (!isHost()) return;
    const g = gameOf();
    if (g.state === 'lobby') {
      if (g.players.size === 0) return;
      return startQuestion(g);
    }
    if (g.state === 'reveal') {
      if (g.idx + 1 < g.qs.length) return startQuestion(g);
      g.state = 'final';
      return broadcast(g);
    }
  });

  socket.on('host:skip', () => {
    if (isHost()) endQuestion(gameOf());
  });

  socket.on('host:end', () => {
    if (!isHost()) return;
    const g = gameOf();
    clearTimeout(g.timer);
    if (g.state === 'question') endQuestion(g);
    g.state = 'final';
    broadcast(g);
  });

  socket.on('player:join', ({ pin, name, token } = {}, cb) => {
    const g = games.get(String(pin || '').trim());
    if (!g) return cb({ ok: false, error: 'No existe un juego con ese PIN.' });
    // reconexión
    if (token) {
      const p = g.players.get(token);
      if (p) {
        p.socketId = socket.id;
        p.connected = true;
        socket.data = { role: 'player', pin: g.pin, pid: p.id };
        cb({ ok: true, token: p.id });
        return broadcast(g);
      }
    }
    let clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!clean) return cb({ ok: false, error: 'Escribe tu nombre o apodo.' });
    if ([...g.players.values()].some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      return cb({ ok: false, error: 'Ese nombre ya está en uso, agrega algo (ej. tu inicial).' });
    }
    if (g.players.size >= 200) return cb({ ok: false, error: 'El juego está lleno.' });
    const p = { id: rid(), name: clean, score: 0, streak: 0, log: [], last: null, connected: true, socketId: socket.id };
    // quien entra tarde parte con respuestas vacías en las preguntas ya jugadas
    for (let i = 0; i < g.idx + (g.state === 'reveal' || g.state === 'final' ? 1 : 0); i++) p.log.push({ c: null, ok: false, pts: 0, ms: null });
    g.players.set(p.id, p);
    socket.data = { role: 'player', pin: g.pin, pid: p.id };
    cb({ ok: true, token: p.id });
    broadcast(g);
  });

  socket.on('player:answer', ({ choice } = {}) => {
    const g = gameOf();
    if (!g || socket.data.role !== 'player' || g.state !== 'question') return;
    const p = g.players.get(socket.data.pid);
    if (!p || g.answers.has(p.id)) return;
    if (![0, 1, 2, 3].includes(choice)) return;
    const ms = Date.now() - g.startedAt;
    if (ms > g.limit * 1000 + 500) return;
    g.answers.set(p.id, { choice, ms });
    if (allAnswered(g)) return endQuestion(g);
    // solo el docente necesita el contador; el alumno ya lo sabe
    io.to('host:' + g.pin).emit('host:update', hostView(g));
    socket.emit('player:update', playerView(g, p));
  });

  socket.on('disconnect', () => {
    const g = gameOf();
    if (!g || socket.data.role !== 'player') return;
    const p = g.players.get(socket.data.pid);
    if (!p || p.socketId !== socket.id) return;
    p.connected = false;
    if (g.state === 'question' && allAnswered(g)) return endQuestion(g);
    broadcast(g);
  });
});

// Limpieza de juegos inactivos (6 horas)
setInterval(() => {
  const now = Date.now();
  for (const [pin, g] of games) {
    if (now - g.touched > 6 * 3600 * 1000) {
      clearTimeout(g.timer);
      games.delete(pin);
    }
  }
}, 10 * 60 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`PAES Kahoot en http://localhost:${PORT}  (docente: /host)`));
}
module.exports = { server, games };
