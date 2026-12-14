// Adds a pause button to each animated walkthrough. Without JavaScript the animation just plays.
document.addEventListener('DOMContentLoaded', () => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; // those visitors already see the still
  for (const figure of document.querySelectorAll('.walkthrough')) {
    const img = figure.querySelector('img');
    const source = figure.querySelector('source');
    if (!img || !source) continue;
    const moving = img.getAttribute('src');
    const still = source.getAttribute('srcset');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'walkthrough-toggle';
    button.textContent = 'Pause animation';
    button.addEventListener('click', () => {
      const paused = img.getAttribute('src') === still;
      img.src = paused ? moving : still;
      button.textContent = paused ? 'Pause animation' : 'Play animation';
    });
    figure.append(button);
  }
});
