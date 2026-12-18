import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { SessionProvider } from './state/session';
import './styles.css';

// Rehearsal links (mock only): /volunteer?scenario=detour&as=act-v-asha
const params = new URLSearchParams(location.search);
const scenario = params.get('scenario') as 'fresh' | 'surplus' | 'detour' | null;
if (params.get('as')) localStorage.setItem('blankit.actor', params.get('as')!);
if (scenario && api.demo.loadScenario) await api.demo.loadScenario(scenario);
if (scenario || params.get('as')) history.replaceState(null, '', location.pathname);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
