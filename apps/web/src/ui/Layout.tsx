import { useEffect } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { contractUrl, network } from "../chain.ts";
import { useAuditor } from "../session/auditor.ts";
import { useSession } from "../session/session.ts";
import { Wordmark } from "./Wordmark.tsx";

export function Layout() {
  const { session, name } = useSession();
  const { desk: auditor } = useAuditor();
  const title = name ?? (auditor ? "Auditor" : null);

  // Tells apart the tabs of several companies
  useEffect(() => {
    document.title = title === null ? "Terna: sealed-bid purchasing on Stellar" : `${title} | Terna`;
  }, [title]);

  return (
    <>
      <header className="topbar">
        <Link to="/" className="topbar__brand">
          <Wordmark />
        </Link>
        <nav aria-label="Main">
          {/* An auditor's list opens every quote; the public one would show it less */}
          {(session ?? !auditor) && <NavLink to="/rfqs">RFQs</NavLink>}
          <NavLink to="/auditor">{auditor ? "RFQs to audit" : "Auditor"}</NavLink>
          {session && <NavLink to="/wallet">Wallet</NavLink>}
          <NavLink to="/company" className="topbar__company">
            {session ? (name ?? "Your company") : "Sign in"}
          </NavLink>
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
      <footer className="footer">
        <span>{network.name}</span>
        <Link to="/verify">Verify a record or a receipt</Link>
        <a href={contractUrl} target="_blank" rel="noreferrer">
          View the contract on Stellar Expert
        </a>
      </footer>
    </>
  );
}
