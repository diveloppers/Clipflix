import './globals.css';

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

export default function RootLayout({ children }) {
  return (
    <html lang='en'>
      <body>{children}</body>
    </html>
  );
}
