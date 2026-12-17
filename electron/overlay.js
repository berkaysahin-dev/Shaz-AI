const { ipcRenderer } = require('electron');

const inside = (val, max) => Math.max(8, Math.min(val, max - 8));

function place(el, left, top, width, height) {
  Object.assign(el.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
}

function addMark(action) {
  const el = document.createElement('div');
  el.className = `mark ${action}`;
  document.body.append(el);
  return el;
}

function drawBox(el, x, y, w, h) {
  const edge = 4;
  const left = Math.max(edge, x - 8);
  const top = Math.max(edge, y - 8);
  const right = Math.min(innerWidth - edge, x + w + 8);
  const bottom = Math.min(innerHeight - edge, y + h + 8);
  place(el, left, top, Math.max(12, right - left), Math.max(12, bottom - top));
}

function placeCaption(el, text) {
  const label = document.createElement('span');
  label.textContent = text;
  el.append(label);
  const { offsetLeft: x, offsetTop: y, offsetWidth: wBox, offsetHeight: hBox } = el;
  const w = label.offsetWidth;
  const h = label.offsetHeight;
  const gap = 10;
  const under = y + hBox + gap;
  const top = under + h <= innerHeight - 8 ? under : y - gap - h;
  const left = x + (wBox - w) / 2;
  label.style.left = `${inside(left, innerWidth - w)}px`;
  label.style.top = `${inside(top, innerHeight - h)}px`;
}

function placePointLabel(el, normX, normY, text) {
  const x = (normX * innerWidth) / 1000;
  const y = (normY * innerHeight) / 1000;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '14 22 108 84');
  svg.innerHTML = '<path d="M18 87 65 29q4-5 7 1l37 57-38-24z"/>';
  svg.style.left = `${x}px`;
  svg.style.top = `${y}px`;
  el.append(svg);

  if (text) {
    const label = document.createElement('span');
    label.textContent = text;
    el.append(label);
    const w = label.offsetWidth;
    const h = label.offsetHeight;
    const offset = 34;
    const below = y < h + offset + 8 && y < innerHeight / 2;
    label.style.left = `${inside(x - w / 2, innerWidth - w)}px`;
    label.style.top = `${inside(below ? y + offset : y - offset - h, innerHeight - h)}px`;
  }
}

let pointerEl = null;
function movePointer(normX, normY) {
  const x = (normX * innerWidth) / 1000;
  const y = (normY * innerHeight) / 1000;
  const at = `translate(${x}px, ${y}px)`;
  if (!pointerEl || !pointerEl.isConnected) {
    pointerEl = document.createElement('div');
    pointerEl.className = 'pointer';
    pointerEl.innerHTML = '<svg viewBox="12 20 102 80"><path d="M18 87 65 29q4-5 7 1l37 57-38-24z"/></svg>';
    document.body.append(pointerEl);
    pointerEl.style.transform = `${at} translate(24px, 40px)`;
    void pointerEl.offsetWidth;
  }
  pointerEl.style.transform = at;
}

function tapPointer() {
  if (!pointerEl || !pointerEl.isConnected) return;
  pointerEl.classList.remove('tap');
  void pointerEl.offsetWidth;
  pointerEl.classList.add('tap');
}

ipcRenderer.on('overlay-clear', () => {
  document.body.replaceChildren();
  pointerEl = null;
});

ipcRenderer.on('overlay-mark', (_e, s) => {
  if (!s) return;
  if (s.action === 'pointer') {
    movePointer(s.x, s.y);
    return;
  }
  if (s.action === 'tap') {
    tapPointer();
    return;
  }
  if (s.action === 'numbers') {
    document.body.replaceChildren();
    pointerEl = null;
    for (const [i, pt] of (s.points || []).entries()) {
      const badge = addMark('number');
      badge.style.left = `${pt.x}px`;
      badge.style.top = `${pt.y}px`;
      badge.textContent = String(i + 1);
    }
    return;
  }
  if (s.action === 'box') {
    const el = addMark('box');
    const x = (s.x * innerWidth) / 1000;
    const y = (s.y * innerHeight) / 1000;
    const w = ((s.w || 40) * innerWidth) / 1000;
    const h = ((s.h || 24) * innerHeight) / 1000;
    drawBox(el, x, y, w, h);
    if (s.text) placeCaption(el, s.text);
    return;
  }
  if (s.action === 'label') {
    const el = addMark('label');
    placePointLabel(el, s.x, s.y, s.text || '');
  }
});
