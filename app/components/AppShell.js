'use client';

const NAV = [
  { id: 'home', label: 'Dashboard', icon: '⌂' },
  { id: 'create', label: 'Create', icon: '＋' },
  { id: 'processing', label: 'Processing', icon: '◔' },
  { id: 'projects', label: 'Projects', icon: '▦' },
  { id: 'templates', label: 'Templates', icon: '✦' },
  { id: 'tools', label: 'AI Tools', icon: '⚡' },
  { id: 'analytics', label: 'Analytics', icon: '◔' },
  { id: 'notifications', label: 'Notifications', icon: '◌' },
  { id: 'plans', label: 'Plans', icon: '◈' },
  { id: 'account', label: 'Account', icon: '◉' },
];

const MOBILE = [
  { id: 'home', label: 'Home', icon: '⌂' },
  { id: 'create', label: 'Create', icon: '＋' },
  { id: 'processing', label: 'Processing', icon: '◔' },
  { id: 'projects', label: 'Projects', icon: '▦' },
  { id: 'tools', label: 'Tools', icon: '⚡' },
  { id: 'account', label: 'Account', icon: '◉' },
];

export function AppShell({ tab, onTab, activeCount = 0, notifCount = 0, children, topRight }) {
  return (
    <div className='app-shell'>
      <aside className='sidebar'>
        <div className='sidebar-brand'>
          <div className='logo'>CLIPFLIX</div>
        </div>
        <nav className='sidebar-nav' aria-label='Main navigation'>
          {NAV.map((item) => (
            <button key={item.id} className={'side-item' + (tab === item.id ? ' active' : '')} onClick={() => onTab(item.id)}>
              <span className='side-ico'>{item.icon}</span>
              <span>{item.label}</span>
              {item.id === 'projects' && activeCount > 0 ? <span className='side-badge'>{activeCount}</span> : null}
              {item.id === 'notifications' && notifCount > 0 ? <span className='side-badge'>{notifCount}</span> : null}
            </button>
          ))}
        </nav>
        <div className='sidebar-foot'>
          <div className='tiny'>Long Video to Viral Shorts</div>
          <div className='tiny' style={{ opacity: .7 }}>Premium AI video workspace</div>
        </div>
      </aside>

      <div className='main-col'>
        <div className='topbar'>
          <div className='brand'>
            <div className='mobile-only logo' style={{ fontSize: 24 }}>CLIPFLIX</div>
            <div className='top-title' style={{ display: 'none' }} />
            <div className='logo-sub mobile-only' style={{ display: 'none' }} />
          </div>
          <div className='top-actions'>
            {topRight}
          </div>
        </div>

        <main className='content'>
          {children}
        </main>

        <nav className='bottom-nav' aria-label='Mobile navigation'>
          {MOBILE.map((item) => (
            <button key={item.id} className={'nav-btn' + (tab === item.id ? ' active' : '')} onClick={() => onTab(item.id)}>
              <span className='ico'>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
