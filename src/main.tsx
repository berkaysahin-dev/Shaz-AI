import React, { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';

// Code-split Dynamic Island from the heavy 3D App so background boot never loads Three.js or MediaPipe
const App = lazy(() => import('./App.tsx'));
const DynamicIsland = lazy(() => import('./hud/DynamicIsland.tsx'));

interface Props {
  children?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div style={{ background: '#1c1c1e', color: 'rgba(255,255,255,0.92)', height: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-sans)', textAlign: 'center', padding: '20px', boxSizing: 'border-box' }}>
          <h2 style={{ fontSize: '17px', fontWeight: 600, letterSpacing: '-0.02em', marginBottom: '8px' }}>Shaz başlatılamadı</h2>
          <p style={{ fontSize: '13px', color: 'rgba(255,255,255,0.7)', maxWidth: '400px', wordBreak: 'break-word', marginBottom: '20px' }}>
            {this.state.error?.message || 'Bilinmeyen bir arayüz hatası oluştu.'}
          </p>
          <button
            onClick={() => window.location.reload()}
            className="btn btn-primary btn-lg"
          >
            Yeniden Başlat
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

if (typeof window !== 'undefined' && /Electron/i.test(navigator.userAgent)) {
  document.documentElement.classList.add('is-electron');
}

const isMini = window.location.hash === '#mini';
if (isMini) document.documentElement.classList.add('is-mini');

ReactDOM.createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Suspense fallback={null}>
        {isMini ? <DynamicIsland /> : <App />}
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>,
);
