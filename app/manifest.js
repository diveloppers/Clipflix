export default function manifest() {
  return {
    name: 'ClipFlix',
    short_name: 'ClipFlix',
    start_url: '/',
    display: 'standalone',
    background_color: '#060606',
    theme_color: '#e50914',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
