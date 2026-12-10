import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { useLayoutEffect } from "react";
import Editor from "./pages/Editor";
import BugReport from "./pages/BugReport";
import Templates from "./pages/Templates";
import LandingPage from "./pages/LandingPage";
import SettingsContextProvider from "./context/SettingsContext";
import NotFound from "./pages/NotFound";
import MigrationBanner, { isLegacyHost } from "./components/MigrationBanner";
import { isHosted, hostedExit } from "./host/hosted";

export default function App() {
  const hosted = isHosted();
  const basename = import.meta.env.BASE_URL.replace(/\/$/, "") || "/";
  const routes = hosted ? (
    <Routes>
      {/* Hosted mode is one board at a time: no landing, templates or gists. */}
      <Route path="/editor/diagrams/:id" element={<Editor />} />
      <Route path="*" element={<HostedOnly />} />
    </Routes>
  ) : (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/editor" element={<Editor />} />
      <Route path="/editor/diagrams/:id" element={<Editor />} />
      <Route path="/editor/templates/:id" element={<Editor />} />
      <Route path="/bug-report" element={<BugReport />} />
      <Route path="/templates" element={<Templates />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );

  return (
    <BrowserRouter basename={basename}>
      <SettingsContextProvider>
        <RestoreScroll />
        {!hosted && isLegacyHost() ? (
          <div className="h-full flex flex-col">
            <MigrationBanner />
            <div className="flex-1 min-h-0">{routes}</div>
          </div>
        ) : (
          routes
        )}
      </SettingsContextProvider>
    </BrowserRouter>
  );
}

function HostedOnly() {
  return (
    <div className="grid h-screen place-items-center bg-white p-8 text-center text-neutral-700">
      <div>
        <p className="mb-4">เปิดหน้านี้จากกระดาน drawDB ในแกลเลอรีเท่านั้น</p>
        <button
          type="button"
          onClick={hostedExit}
          className="rounded-md bg-[#4a5bd6] px-4 py-2 font-medium text-white"
        >
          กลับไปที่ห้อง
        </button>
      </div>
    </div>
  );
}

function RestoreScroll() {
  const location = useLocation();
  useLayoutEffect(() => {
    window.scroll(0, 0);
  }, [location.pathname]);
  return null;
}
