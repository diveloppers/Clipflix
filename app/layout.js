import './globals.css';
import ErrorBoundary from './components/ErrorBoundary';
import HistoryGuard from './components/HistoryGuard';

export const metadata = {
  title: 'ClipFlix',
  description: 'Turn long videos into viral shorts',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#060606',
};

const themeInit = `(() => {
  try {
    var themes = {
      orange: ['#ff7a1a','#ff9a3d','rgba(255,122,26,.16)','rgba(255,122,26,.28)'],
      red: ['#e50914','#ff2a2a','rgba(229,9,20,.16)','rgba(229,9,20,.28)'],
      blue: ['#3b82f6','#60a5fa','rgba(59,130,246,.16)','rgba(59,130,246,.28)'],
      green: ['#22c55e','#4ade80','rgba(34,197,94,.16)','rgba(34,197,94,.28)'],
      purple: ['#a855f7','#c084fc','rgba(168,85,247,.16)','rgba(168,85,247,.28)']
    };
    var id = localStorage.getItem('clipflix-theme') || 'orange';
    var t = themes[id] || themes.orange;
    var r = document.documentElement;
    r.dataset.theme = themes[id] ? id : 'orange';
    r.style.setProperty('--accent', t[0]);
    r.style.setProperty('--accent2', t[1]);
    r.style.setProperty('--accent-glow', t[2]);
    r.style.setProperty('--accent-glow2', t[3]);
  } catch (e) {}
})();`;

export default function RootLayout({ children }) {
  return (
    <html lang='en' suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body><ErrorBoundary><HistoryGuard />{children}</ErrorBoundary></body>
    </html>
  );
}
