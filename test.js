// Prueba de flujo completo con docente y alumnos simulados.
const assert = require('assert');
const { io } = require('socket.io-client');
const { server, games } = require('./server');

const emit = (s, ev, d) => new Promise((r) => s.emit(ev, d, r));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

server.listen(0, async () => {
  const url = 'http://localhost:' + server.address().port;
  const host = io(url), mk = () => io(url);
  const [a, b, c] = [mk(), mk(), mk()];
  let hv = null; host.on('host:update', (v) => (hv = v));
  const pv = {}; [['a', a], ['b', b], ['c', c]].forEach(([k, s]) => s.on('player:update', (v) => (pv[k] = v)));
  await wait(200);

  const r = await emit(host, 'host:create', { ejes: ['Números', 'Álgebra'], n: 3, limit: 10 });
  assert(r.ok && /^\d{6}$/.test(r.pin)); const g = games.get(r.pin);
  assert.equal(g.qs.length, 3);
  g.qs.forEach((q) => { assert.equal(q.opts.length, 4); assert(q.correct >= 0 && q.correct < 4); assert(['Números', 'Álgebra'].includes(q.eje)); });

  assert((await emit(a, 'player:join', { pin: r.pin, name: 'Ana' })).ok);
  assert(!(await emit(b, 'player:join', { pin: r.pin, name: 'ana' })).ok, 'nombre duplicado debe fallar');
  assert(!(await emit(b, 'player:join', { pin: '000000', name: 'Beto' })).ok, 'pin inválido debe fallar');
  const jb = await emit(b, 'player:join', { pin: r.pin, name: 'Beto' });
  const jc = await emit(c, 'player:join', { pin: r.pin, name: 'Caro' });
  await wait(100);
  assert.equal(hv.players.length, 3);
  assert(!JSON.stringify(pv.a).includes('"correct"') || pv.a.state !== 'question');

  // Alumno no puede iniciar
  a.emit('host:next'); await wait(100); assert.equal(hv.state, 'lobby');

  host.emit('host:next'); await wait(150);
  assert.equal(hv.state, 'question'); assert.equal(pv.a.state, 'question');
  assert(pv.a.question && pv.a.reveal === undefined, 'el alumno no debe recibir la clave durante la pregunta');
  assert(!('correct' in pv.a.question));
  let q = g.qs[0];
  const wrong = (q.correct + 1) % 4;
  a.emit('player:answer', { choice: q.correct }); await wait(300);
  b.emit('player:answer', { choice: wrong });
  b.emit('player:answer', { choice: q.correct }); // segundo intento ignorado
  await wait(100);
  assert.equal(hv.state, 'question'); // Caro no respondió
  host.emit('host:skip'); await wait(150);
  assert.equal(hv.state, 'reveal');
  assert.deepEqual(hv.reveal.counts.reduce((x, y) => x + y), 2);
  assert(pv.a.last.ok && pv.a.last.pts > 900 && pv.a.last.pts <= 1000, 'puntos Ana: ' + pv.a.last.pts);
  assert(!pv.b.last.ok && pv.b.last.pts === 0);
  assert.equal(pv.c.last.choice, null);
  assert.equal(pv.a.rank, 1);

  // Pregunta 2: todos responden -> cierra solo
  host.emit('host:next'); await wait(150); q = g.qs[1];
  [a, b, c].forEach((s) => s.emit('player:answer', { choice: q.correct })); await wait(200);
  assert.equal(hv.state, 'reveal', 'debe cerrar al responder todos');
  assert.equal(pv.a.last.streak, 2);
  assert(pv.a.last.pts >= 1000 + 0 && pv.a.last.pts > 950);

  // Reconexión de Beto
  b.disconnect(); await wait(100);
  const b2 = mk(); b2.on('player:update', (v) => (pv.b = v)); await wait(100);
  assert((await emit(b2, 'player:join', { pin: r.pin, name: 'Beto', token: jb.token })).ok);
  await wait(100); assert.equal(pv.b.name, 'Beto'); assert(pv.b.score > 0);

  // Pregunta 3 y final
  host.emit('host:next'); await wait(150);
  host.emit('host:skip'); await wait(100);
  host.emit('host:next'); await wait(150);
  assert.equal(hv.state, 'final');
  assert.equal(hv.results.questions.length, 3);
  assert(hv.results.rows.every((r) => r.log.length === 3), 'cada alumno debe tener 3 registros');
  assert.equal(hv.ranking[0].name, 'Ana');
  assert.equal(pv.a.state, 'final'); assert.equal(pv.a.correctCount, 2);
  console.log('OK · puntajes:', hv.ranking.map((r) => r.name + ' ' + r.score).join(' | '));
  process.exit(0);
});
