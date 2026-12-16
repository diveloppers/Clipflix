export default function manifest() {
  return {
    name: 'ClipFlix',
    short_name: 'ClipFlix',
    start_url: '/',
    display: 'standalone',
    background_color: '#060606',
    theme_color: '#ff7a1a',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
