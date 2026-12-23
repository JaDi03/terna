import { Link, NavLink, Outlet } from "react-router";
import { contractUrl, network } from "../chain.ts";
import { useSession } from "../session/session.ts";
import { Wordmark } from "./Wordmark.tsx";

export function Layout() {
  const { session } = useSession();
  return (
    <>
      <header className="topbar">
        <Link to="/" className="topbar__brand">
          <Wordmark />
        </Link>
        <nav aria-label="Main">
          <NavLink to="/rfqs">RFQs</NavLink>
          <NavLink to="/auditor">Auditor</NavLink>
          {session && <NavLink to="/balance">Balance</NavLink>}
          <NavLink to="/company">{session ? "Your company" : "Sign in"}</NavLink>
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
      <footer className="footer">
        <span>{network.name}</span>
        <a href={contractUrl} target="_blank" rel="noreferrer">
          View the contract on Stellar Expert
        </a>
      </footer>
    </>
  );
}
