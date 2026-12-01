const $ = (id) => document.getElementById(id);
const SHAPES = ['▲', '◆', '●', '■'];
const LETTERS = ['A', 'B', 'C', 'D'];

function renderMath(el) {
  if (window.renderMathInElement) {
    renderMathInElement(el, {
      delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
      throwOnError: false,
    });
  }
}
function setMath(el, text) { el.textContent = text; renderMath(el); }   // el nunca recibe HTML, solo texto
function show(id, ids) { ids.forEach((i) => $(i).classList.toggle('on', i === id)); }

let _tick = null;
function countdown(barEl, labelEl, remainingMs, limitMs) {
  clearInterval(_tick);
  const end = performance.now() + remainingMs;
  const draw = () => {
    const left = Math.max(0, end - performance.now());
    barEl.style.transform = 'scaleX(' + (limitMs ? left / limitMs : 0) + ')';
    if (labelEl) labelEl.textContent = Math.ceil(left / 1000) + ' s';
    if (left <= 0) clearInterval(_tick);
  };
  draw();
  _tick = setInterval(draw, 100);
}
function stopCountdown() { clearInterval(_tick); }

function buildOptions(container, opts, onPick) {
  container.textContent = '';
  opts.forEach((t, i) => {
    const b = document.createElement(onPick ? 'button' : 'div');
    b.className = 'opt c' + i;
    const sh = document.createElement('span'); sh.className = 'sh'; sh.textContent = SHAPES[i];
    const tx = document.createElement('span'); tx.className = 'tx'; setMath(tx, t);
    b.append(sh, tx);
    if (onPick) b.addEventListener('click', () => onPick(i));
    container.appendChild(b);
  });
}
function boardRows(container, list, meName) {
  container.textContent = '';
  list.forEach((r) => {
    const d = document.createElement('div'); d.className = 'row' + (meName && r.name === meName ? ' me' : '');
    const n = document.createElement('span'); n.className = 'n'; n.textContent = r.rank + '.';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = r.name;
    const sc = document.createElement('span'); sc.className = 'sc'; sc.textContent = r.score.toLocaleString('es-CL');
    d.append(n, nm, sc); container.appendChild(d);
  });
}
