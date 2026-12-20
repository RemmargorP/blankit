import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { ActivityView } from './views/ActivityView';
import { AdminView } from './views/AdminView';
import { useSession } from './state/session';
import { HubView } from './views/HubView';
import { LoginView } from './views/LoginView';
import { ShelterView } from './views/ShelterView';
import { VolunteerView } from './views/VolunteerView';

export function App() {
  const { loginOpen } = useSession();
  if (loginOpen) {
    return (
      <AppShell>
        <LoginView />
      </AppShell>
    );
  }
  return (
    <AppShell>
      <Routes>
        <Route path="/admin" element={<AdminView />} />
        <Route path="/admin/stock" element={<AdminView page="stock" />} />
        <Route path="/admin/log" element={<AdminView page="log" />} />
        <Route path="/hub" element={<HubView />} />
        <Route path="/shelter" element={<ShelterView />} />
        <Route path="/volunteer" element={<VolunteerView />} />
        <Route path="/activity" element={<ActivityView />} />
        <Route path="*" element={<Navigate to="/hub" replace />} />
      </Routes>
    </AppShell>
  );
}
