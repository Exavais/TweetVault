import { Link, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import ArchiveDetail from "./pages/ArchiveDetail";
import Gallery from "./pages/Gallery";
import ImportPage from "./pages/Import";
import Library from "./pages/Library";
import Search from "./pages/Search";
import Timeline from "./pages/Timeline";

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Timeline />} />
        <Route path="/gallery" element={<Gallery />} />
        <Route path="/archives/:id" element={<ArchiveDetail />} />
        <Route path="/search" element={<Search />} />
        <Route path="/library" element={<Library />} />
        <Route path="/import" element={<ImportPage />} />
        <Route
          path="*"
          element={
            <div className="status-box">
              <div style={{ fontWeight: 700, marginBottom: 8, color: "var(--text)" }}>
                Page not found
              </div>
              <Link to="/" className="btn btn-primary" style={{ textDecoration: "none" }}>
                Back to Timeline
              </Link>
            </div>
          }
        />
      </Routes>
    </Layout>
  );
}
