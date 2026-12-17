'use client';

export function PageHeader({ eyebrow, title, lead, actions, back }) {
  return (
    <div className='page-header'>
      <div style={{ minWidth: 0 }}>
        {back}
        {eyebrow ? <div className='tiny' style={{ fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--accent2)', marginBottom: 6 }}>{eyebrow}</div> : null}
        <h1>{title}</h1>
        {lead ? <p>{lead}</p> : null}
      </div>
      {actions ? <div className='page-header-actions'>{actions}</div> : null}
    </div>
  );
}

export function StatCard({ icon, label, value, meta }) {
  return (
    <div className='card stat-card' style={{ marginBottom: 0 }}>
      {icon ? <div className='stat-icon'>{icon}</div> : null}
      <div className='stat-label'>{label}</div>
      <div className='stat-value'>{value}</div>
      {meta ? <div className='stat-meta'>{meta}</div> : null}
    </div>
  );
}

export function EmptyState({ icon = '✦', title, body, action }) {
  return (
    <div className='empty'>
      <div className='big'>{icon}</div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action ? <div style={{ marginTop: 14, display: 'flex', justifyContent: 'center' }}>{action}</div> : null}
    </div>
  );
}

export function SkeletonCards({ count = 4 }) {
  return (
    <div className='grid'>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className='skel-card'>
          <div className='skel skel-thumb' />
          <div className='skel skel-line' style={{ width: '70%' }} />
          <div className='skel skel-line sm' />
        </div>
      ))}
    </div>
  );
}

export function SectionHead({ title, sub, action }) {
  return (
    <div className='section-head'>
      <div>
        <h2 className='section-title'>{title}</h2>
        {sub ? <div className='muted'>{sub}</div> : null}
      </div>
      {action}
    </div>
  );
}

export function Badge({ status }) {
  const s = String(status || 'queued');
  const label = s === 'fetched' ? 'Ready' : s.replace(/_/g, ' ');
  return <span className={'badge ' + s}>{label}</span>;
}

export function ProgressBar({ value }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return <div className='bar'><div style={{ width: v + '%' }} /></div>;
}

export function DemoTag() {
  return <span className='label-demo'>Demo</span>;
}
