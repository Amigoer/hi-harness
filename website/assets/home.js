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
    note.textContent = document.body.dataset.pendingHint;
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

const quietToggle = document.getElementById('quiet-toggle');
quietToggle.addEventListener('click', () => {
  const quiet = quietToggle.getAttribute('aria-pressed') === 'false';
  quietToggle.setAttribute('aria-pressed', String(quiet));
  quietToggle.querySelector('span').textContent = quiet
    ? quietToggle.dataset.resume
    : quietToggle.dataset.pause;
  document.getElementById('companion-content').hidden = quiet;
  document.getElementById('quiet-content').hidden = !quiet;
});
