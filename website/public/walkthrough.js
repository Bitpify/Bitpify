// Adds "Pause animation" and "Enlarge" buttons to each animated walkthrough. Without JavaScript the animation just plays.
document.addEventListener('DOMContentLoaded', () => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches; // those visitors already see the still picture
  const button = (text, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'walkthrough-toggle';
    b.textContent = text;
    b.addEventListener('click', () => onClick(b));
    return b;
  };

  let dialog;
  const enlarge = (img) => {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'walkthrough-dialog';
      dialog.setAttribute('aria-label', 'Enlarged picture');
      dialog.append(document.createElement('img'), button('Close', () => dialog.close()));
      // A click outside the picture (the frame around it, or the backdrop) closes it too.
      dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
      dialog.addEventListener('close', () => dialog.querySelector('img').removeAttribute('src'));
      document.body.append(dialog);
    }
    const big = dialog.querySelector('img');
    big.alt = img.alt;
    big.src = img.currentSrc || img.src;
    dialog.showModal();
  };

  for (const figure of document.querySelectorAll('.walkthrough')) {
    const img = figure.querySelector('img');
    const source = figure.querySelector('source');
    if (!img || !source) continue;
    const bar = document.createElement('div');
    bar.className = 'walkthrough-buttons';
    if (!still) {
      const moving = img.getAttribute('src');
      const paused = source.getAttribute('srcset');
      bar.append(button('Pause animation', (b) => {
        const isPaused = img.getAttribute('src') === paused;
        img.src = isPaused ? moving : paused;
        b.textContent = isPaused ? 'Pause animation' : 'Play animation';
      }));
    }
    if (typeof HTMLDialogElement === 'function') bar.append(button('Enlarge', () => enlarge(img)));
    if (bar.childElementCount) figure.append(bar);
  }
});
