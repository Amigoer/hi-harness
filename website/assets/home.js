const scenes = [...document.querySelectorAll('.scene')];
const scenarioLinks = [...document.querySelectorAll('.scene-links a')];
const workspace = document.querySelector('#intro');

function selectScene(id) {
  const selected = scenes.find((scene) => scene.id === id);
  if (!selected) return;
  for (const scene of scenes) scene.hidden = scene !== selected;
  for (const link of scenarioLinks) {
    if (link.hash === '#' + id) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
}
function showLinkedScene() {
  const id = location.hash.slice(1);
  if (['', 'intro', 'cases', 'main'].includes(id)) selectScene('proactive');
  if (scenes.some((scene) => scene.id === id)) {
    selectScene(id);
    workspace.scrollIntoView({ block: 'start' });
  }
}
selectScene('proactive');
document.documentElement.classList.add('enhanced');
showLinkedScene();
window.addEventListener('hashchange', showLinkedScene);
for (const link of scenarioLinks) {
  link.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    selectScene(link.hash.slice(1));
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
  });
}

let activeHint;
function hideHint() {
  if (activeHint) activeHint.textContent = '';
  activeHint = null;
}
for (const button of document.querySelectorAll('button[data-pending]')) {
  const note = document.getElementById(button.getAttribute('aria-describedby'));
  const showHint = () => {
    hideHint();
    activeHint = note;
    note.textContent = 'coming soon...';
  };
  button.addEventListener('pointerenter', showHint);
  button.addEventListener('focus', showHint);
  button.addEventListener('click', showHint);
  button.addEventListener('blur', hideHint);
  button.addEventListener('pointerleave', () => {
    if (activeHint === note && document.activeElement !== button) hideHint();
  });
}
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('[data-pending]')) hideHint();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') hideHint();
});

const imageView = document.getElementById('image-view');
for (const trigger of document.querySelectorAll('.enlarge')) {
  trigger.addEventListener('click', () => {
    const image = trigger.querySelector('img:not([hidden])');
    const preview = imageView.querySelector('img');
    preview.src = image.src;
    preview.alt = image.alt;
    document.getElementById('image-title').textContent = trigger
      .closest('article')
      .querySelector('h3').textContent;
    imageView.showModal();
    imageView.querySelector('.image-scroll').scrollLeft = 0;
  });
}
imageView.querySelector('button').addEventListener('click', () => imageView.close());

const trialReplies = {
  invite:
    'I’ll prepare invitations for the eight eligible people and keep the other four on the follow-up list.',
  wait: 'I’ll hold the invitations and check back when the remaining four send their device details.',
};
const choices = document.querySelectorAll('[data-reply]');
for (const choice of choices) {
  choice.addEventListener('click', () => {
    for (const item of choices) item.setAttribute('aria-pressed', String(item === choice));
    document.getElementById('trial-reply').textContent = trialReplies[choice.dataset.reply];
  });
}
const quietToggle = document.getElementById('quiet-toggle');
quietToggle.addEventListener('click', () => {
  const quiet = quietToggle.getAttribute('aria-pressed') === 'false';
  quietToggle.setAttribute('aria-pressed', String(quiet));
  quietToggle.querySelector('span').textContent = quiet ? 'Resume updates' : 'Quiet for one hour';
  document.getElementById('companion-content').hidden = quiet;
  document.getElementById('quiet-content').hidden = !quiet;
});

// Static halftone ribbons. A redraw is needed only after a resize or theme change.
const canvases = document.querySelectorAll('.end-wave');
function drawRibbon(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);
  const colors = getComputedStyle(canvas);
  const blue = colors.getPropertyValue('--blue-9').trim();
  const dark = colors.getPropertyValue('--blue-11').trim();
  const pale = colors.getPropertyValue('--blue-6').trim();
  const unit = Math.min(width / 1.26, height / 1.55);
  // Project a gently twisted ring at an angle. Sampling the surface in rows
  // leaves enough white space between dots for the shape to read at a distance.
  const dots = [];
  for (let row = 0; row < 48; row++) {
    const v = (row / 48) * Math.PI * 2;
    for (let column = 0; column < 156; column++) {
      const u = (column / 156) * Math.PI * 2;
      const twist = v + 1.45 * u;
      const ring = 0.83 + 0.225 * Math.cos(twist);
      const x = ring * Math.cos(u);
      const y = ring * Math.sin(u);
      const z = 0.31 * Math.sin(twist) + 0.14 * Math.sin(2 * u - 0.65);
      const tiltedY = y * 0.51 - z * 0.86;
      const depth = y * 0.86 + z * 0.51;
      const screenX = width * 0.045 + unit * (x * 0.89 - tiltedY * 0.46);
      const screenY = height * 0.52 + unit * (x * 0.46 + tiltedY * 0.89);
      if (screenX < -3 || screenX > width + 3 || screenY < -3 || screenY > height + 3) continue;
      const light = (1 + Math.cos(v + 0.65 * u - 1.2)) / 2;
      dots.push({ x: screenX, y: screenY, depth, light });
    }
  }
  dots.sort((a, b) => a.depth - b.depth);
  for (const dot of dots) {
    ctx.fillStyle = dot.light > 0.69 ? dark : dot.light < 0.22 ? pale : blue;
    ctx.globalAlpha = 0.23 + 0.55 * dot.light;
    const radius = Math.max(0.4, (unit / 170) * (0.58 + 0.45 * dot.light));
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}
new MutationObserver(() => canvases.forEach(drawRibbon)).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-theme'],
});
const ribbonObserver = new ResizeObserver((entries) => {
  for (const entry of entries) drawRibbon(entry.target);
});
canvases.forEach((canvas) => ribbonObserver.observe(canvas));
