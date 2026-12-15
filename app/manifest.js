export default function manifest() {
  return {
    name: 'ClipFlix',
    short_name: 'ClipFlix',
    start_url: '/',
    display: 'standalone',
    background_color: '#0b0b0f',
    theme_color: '#e50914',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
