import type { ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";

interface LayoutProps {
  children: ReactNode;
}

export default function Layout({ children }: LayoutProps) {
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <Link to="/" className="app-brand">
            <span className="app-brand-mark">TV</span>
            <span>TweetVault</span>
          </Link>

          <nav className="app-nav" aria-label="Primary navigation">
            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                `app-nav-link${isActive ? " active" : ""}`
              }
            >
              Timeline
            </NavLink>
            <NavLink
              to="/gallery"
              className={({ isActive }) =>
                `app-nav-link${isActive ? " active" : ""}`
              }
            >
              Gallery
            </NavLink>
            <NavLink
              to="/search"
              className={({ isActive }) =>
                `app-nav-link${isActive ? " active" : ""}`
              }
            >
              Search
            </NavLink>
            <NavLink
              to="/library"
              className={({ isActive }) =>
                `app-nav-link${isActive ? " active" : ""}`
              }
            >
              Library
            </NavLink>
            <NavLink
              to="/import"
              className={({ isActive }) =>
                `app-nav-link${isActive ? " active" : ""}`
              }
            >
              Import
            </NavLink>
          </nav>
        </div>
      </header>

      <main className="page-container">{children}</main>
    </>
  );
}
