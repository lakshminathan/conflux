import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { Navigate, Outlet, RouterProvider, createBrowserRouter } from 'react-router-dom';
import './styles.css';
import { Shell } from './components/Shell.tsx';

const OverviewPage = lazy(() => import('./pages/OverviewPage.tsx'));
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage.tsx'));
const ModelsPage = lazy(() => import('./pages/ModelsPage.tsx'));
const PipelinesPage = lazy(() => import('./pages/PipelinesPage.tsx'));
const PipelineBuilderPage = lazy(() => import('./builder/PipelineBuilderPage.tsx'));
const TraceabilityPage = lazy(() => import('./trace/TraceabilityPage.tsx'));
const AlertsPage = lazy(() => import('./quality/AlertsPage.tsx'));
const DomainPage = lazy(() => import('./domain/DomainPage.tsx'));
const TrackingPage = lazy(() => import('./tracking/TrackingPage.tsx'));

function Layout() {
  return (
    <Shell>
      <Suspense fallback={<div className="page-loading">Loading…</div>}>
        <Outlet />
      </Suspense>
    </Shell>
  );
}

// A data router (not <BrowserRouter>) so pages can block navigation with useBlocker —
// the pipeline builder guards its unsaved edits against every in-app link and browser Back.
const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <OverviewPage /> },
      { path: '/connections', element: <ConnectionsPage /> },
      { path: '/models', element: <ModelsPage /> },
      { path: '/pipelines', element: <PipelinesPage /> },
      { path: '/pipelines/:id', element: <PipelineBuilderPage /> },
      { path: '/traceability', element: <TraceabilityPage /> },
      { path: '/traceability/:integrationId', element: <TraceabilityPage /> },
      { path: '/alerts', element: <AlertsPage /> },
      { path: '/configure', element: <DomainPage /> },
      { path: '/tracking', element: <TrackingPage /> },
      { path: '/tracking/place/:siteModelId/:siteKey', element: <TrackingPage /> },
      { path: '/tracking/:modelId/:recordKey', element: <TrackingPage /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
