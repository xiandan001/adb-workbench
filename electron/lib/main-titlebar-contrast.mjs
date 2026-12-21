export function titleBarSymbolColor(color) {
  const [red, green, blue] = color.slice(1).match(/../g).map(hex => {
    const srgb = parseInt(hex, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
  return luminance >= 0.179 ? '#000000' : '#ffffff';
}
