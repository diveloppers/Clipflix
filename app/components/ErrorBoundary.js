'use client';

import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: (error && error.message) || 'Unexpected error' };
  }

  componentDidCatch(error, info) {
    try { console.error('ClipFlix UI error:', error, info); } catch { /* ignore */ }
  }

  goBack = () => {
    try {
      if (window.history.length > 1) window.history.back();
      else window.location.href = '/';
    } catch {
      window.location.href = '/';
    }
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className='auth-wrap'>
        <div className='card'>
          <div className='logo' style={{ fontSize: 28 }}>CLIPFLIX</div>
          <h1 className='section-title' style={{ marginTop: 14 }}>Something went wrong</h1>
          <p className='muted' style={{ marginBottom: 10 }}>This screen hit an error. Go back and try again.</p>
          <p className='tiny' style={{ wordBreak: 'break-word' }}>{this.state.message}</p>
          <button type='button' className='btn ghost' style={{ marginTop: 12 }} onClick={this.goBack}>← Back</button>
          <button type='button' className='btn block' style={{ marginTop: 10 }} onClick={() => { this.setState({ hasError: false, message: '' }); if (this.props.onReset) this.props.onReset(); }}>Try again</button>
        </div>
      </main>
    );
  }
}
