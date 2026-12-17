export const CAPTION_FONTS = [
  { id: 'anton', label: 'Anton', file: 'Anton-Regular.ttf', family: "'Anton', 'Noto Sans', sans-serif", weight: 400 },
  { id: 'montserrat', label: 'Montserrat', file: 'Montserrat-Bold.ttf', family: "'Montserrat', 'Noto Sans', sans-serif", weight: 700 },
  { id: 'poppins', label: 'Poppins', file: 'Poppins-Bold.ttf', family: "'Poppins', 'Noto Sans', sans-serif", weight: 700 },
  { id: 'bebas_neue', label: 'Bebas Neue', file: 'BebasNeue-Regular.ttf', family: "'Bebas Neue', 'Noto Sans', sans-serif", weight: 400 },
  { id: 'bangers', label: 'Bangers', file: 'Bangers-Regular.ttf', family: "'Bangers', 'Noto Sans', sans-serif", weight: 400 },
  { id: 'noto_sans', label: 'Noto Sans', file: 'NotoSans-Bold.ttf', family: "'Noto Sans', 'Noto Sans Arabic', sans-serif", weight: 700 },
];

export const DEFAULT_CAPTION_FONT = 'anton';

const ALIASES = {
  anton: 'anton',
  'anton-regular': 'anton',
  montserrat: 'montserrat',
  poppins: 'poppins',
  bebas: 'bebas_neue',
  bebas_neue: 'bebas_neue',
  'bebas neue': 'bebas_neue',
  bangers: 'bangers',
  noto: 'noto_sans',
  noto_sans: 'noto_sans',
  'noto sans': 'noto_sans',
};

export function normalizeCaptionFont(value) {
  const key = String(value || '').trim().toLowerCase();
  return ALIASES[key] || DEFAULT_CAPTION_FONT;
}

export function getCaptionFont(value) {
  const id = normalizeCaptionFont(value);
  return CAPTION_FONTS.find((f) => f.id === id) || CAPTION_FONTS[0];
}

export function captionFontLabel(value) {
  return getCaptionFont(value).label;
}

export function captionFontCss(value) {
  return getCaptionFont(value).family;
}

export function captionFontWeight(value) {
  return getCaptionFont(value).weight;
}

export const CAPTION_FONT_OPTIONS = CAPTION_FONTS.map((f) => [f.id, f.label]);

// Non-Latin scripts fall back to Noto in the renderer. Mirror that in previews.
export function resolvePreviewFont(value, sampleText) {
  const id = normalizeCaptionFont(value);
  const text = String(sampleText || '');
  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)) return 'noto_sans';
  if (/[^\u0000-\u024F\u1E00-\u1EFF\u2C60-\u2C7F\s\d\p{P}\p{S}]/u.test(text)) return 'noto_sans';
  return id;
}
