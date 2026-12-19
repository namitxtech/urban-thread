import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { Product, StoreSettings } from './types';
import { fetchStorefront } from './lib/api';
import { demoSettings } from './lib/demoData';
import Storefront from './components/Storefront';

const Dashboard = lazy(() => import('./components/Dashboard'));

type View = 'store' | 'dashboard';

function viewFromHash(): View {
  return window.location.hash.startsWith('#/dashboard') ? 'dashboard' : 'store';
}

export default function App() {
  const [view, setView] = useState<View>(viewFromHash);
  const [products, setProducts] = useState<Product[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(demoSettings);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [toastMsg, setToastMsg] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(''), 3400);
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await fetchStorefront();
      setProducts(data.products);
      setSettings(data.settings);
      setLoadError('');
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? `Could not load the store from Supabase: ${err.message}. ` +
            'Check VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY and that schema.sql + seed.sql ran.'
          : 'Could not load the store.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onHash = () => {
      setView(viewFromHash());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = `${settings.storeName} — Streetwear From The Future`;
  }, [settings.storeName]);

  const go = (v: View) => {
    window.location.hash = v === 'dashboard' ? '#/dashboard' : '#/';
    setView(v);
  };

  const [firstWord, ...rest] = settings.storeName.split(' ');

  return (
    <>
      <header className="header">
        <button className="logo" onClick={() => go('store')} aria-label="Home">
          {firstWord} <em>{rest.join(' ')}</em>
        </button>
        <nav className="nav" aria-label="Main">
          <button className={view === 'store' ? 'active' : ''} onClick={() => go('store')}>
            Store
          </button>
          <a href="#shop" onClick={() => go('store')} style={{ textDecoration: 'none' }}>
            <button type="button">The Drop</button>
          </a>
          <button
            className={view === 'dashboard' ? 'active' : ''}
            onClick={() => go('dashboard')}
          >
            Dashboard
          </button>
        </nav>
        <div className="header-actions">
          <button className="icon-btn" onClick={() => go('dashboard')}>
            {view === 'dashboard' ? '⚙ Admin' : 'Dashboard →'}
          </button>
        </div>
      </header>

      {loadError && (
        <div style={{ padding: '18px clamp(16px,4vw,44px) 0' }}>
          <div className="error-box">{loadError}</div>
        </div>
      )}

      {loading ? (
        <div className="loading">Entering the void…</div>
      ) : view === 'store' ? (
        <Storefront products={products} settings={settings} toast={toast} />
      ) : (
        <Suspense fallback={<div className="loading">Loading dashboard…</div>}>
          <Dashboard
            settings={settings}
            onSettingsSaved={setSettings}
            onCatalogueChanged={() => void load()}
            toast={toast}
          />
        </Suspense>
      )}

      {toastMsg && (
        <div className="toast" role="status">
          {toastMsg}
        </div>
      )}
    </>
  );
}
