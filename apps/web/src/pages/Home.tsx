import { Link } from "react-router";

const STEPS = [
  ["Suppliers seal their quotes", "Each price is locked until the quote deadline. Not even the buyer can open one early."],
  ["The quotes open on time", "At the deadline, a public signature opens every quote at once, for the buyer and the auditor only."],
  ["The lowest quote wins", "The buyer proves it to the contract without showing any price. The auditor opens every quote the buyer left out as invalid."],
  ["The winner is paid in full", "The payment is private too. The contract only accepts the exact amount, to the exact winner."],
] as const;

export function Home() {
  return (
    <>
      <section className="hero">
        <div>
          <h1>Buy at the lowest price, and prove it.</h1>
          <p className="lead">
            Terna runs sealed-bid purchases on Stellar. No price is ever public. The contract only lets the lowest
            quote win, among those the buyer did not mark invalid, and an auditor checks every mark.
          </p>
          <Link className="button button--primary" to="/rfqs">
            See live RFQs
          </Link>
        </div>
        <table className="contrast">
          <caption>One purchase, two readers</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">Public</th>
              <th scope="col">Auditor</th>
            </tr>
          </thead>
          <tbody>
            {["Every quote", "Amount paid"].map((row) => (
              <tr key={row}>
                <th scope="row">{row}</th>
                <td>
                  <span className="sealed">Sealed</span>
                </td>
                <td>Readable</td>
              </tr>
            ))}
            {["Who won", "Proof of the award"].map((row) => (
              <tr key={row}>
                <th scope="row">{row}</th>
                <td>Readable</td>
                <td>Readable</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="steps" aria-labelledby="steps">
        <h2 id="steps">How a purchase runs</h2>
        <ol>
          {STEPS.map(([title, text]) => (
            <li key={title}>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
