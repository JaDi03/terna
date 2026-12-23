import { Link } from "react-router";

export function NotFound() {
  return (
    <section className="page">
      <h1>This page does not exist</h1>
      <p className="lead">The link may be incomplete.</p>
      <Link className="button" to="/rfqs">
        See all RFQs
      </Link>
    </section>
  );
}
