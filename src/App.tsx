import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { ActivityView } from './views/ActivityView';
import { BoardView } from './views/BoardView';
import { HubView } from './views/HubView';
import { ShelterView } from './views/ShelterView';
import { VolunteerView } from './views/VolunteerView';

export function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/board" element={<BoardView />} />
        <Route path="/hub" element={<HubView />} />
        <Route path="/shelter" element={<ShelterView />} />
        <Route path="/volunteer" element={<VolunteerView />} />
        <Route path="/activity" element={<ActivityView />} />
        <Route path="*" element={<Navigate to="/board" replace />} />
      </Routes>
    </AppShell>
  );
}
