export function titleBarBackground(style) {
  // Native controls need one solid color; use the first rendered gradient stop.
  const gradientStart = style.backgroundImage !== 'none' && style.getPropertyValue('--tw-gradient-from').trim();
  return gradientStart || style.backgroundColor;
}

export function sampleMainTitleBarColor(sample, surface) {
  if (!sample || !surface) return null;
  const document = sample.ownerDocument, view = document.defaultView;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) return null;
  // Canvas converts computed CSS colors (including Tailwind's oklch) to sRGB.
  for (const color of ['#ffffff', view.getComputedStyle(surface).backgroundColor, titleBarBackground(view.getComputedStyle(sample))]) {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
  }
  return '#' + Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3)
    .map(channel => channel.toString(16).padStart(2, '0')).join('');
}
