import { Link } from "react-router";
import example from "../../../../deployments/testnet/example.json" with { type: "json" };
import { network, transactionUrl } from "../chain.ts";

const GUIDES = "https://github.com/JaDi03/terna/blob/main";

const STEPS = [
  ["Suppliers seal their quotes", "Each price is locked until the quote deadline. Not even the buyer can open one early."],
  ["The quotes open on time", "At the deadline, a public signature opens every quote at once, for the buyer and the auditor only."],
  ["The lowest quote wins", "The buyer proves it to the contract without showing any price. The auditor opens every quote the buyer left out as invalid."],
  ["The winner is paid in full", "The payment is private too. The contract only accepts the exact amount, to the exact winner."],
] as const;

const REFUSALS = [
  ["Open a quote early", "TooEarly", "", "The key is a public drand signature that does not exist until the deadline, and the contract refuses to open anything before then."],
  ["Award to a higher quote", "InvalidAwardProof", "", "The buyer has to prove, in zero knowledge, that no other valid quote is lower. Without that proof there is no award."],
  ["Pay less, or pay someone else", "WrongPaymentNote", "", "The payment is private, but it has to match the exact amount and the supplier sealed in the winning quote."],
  ["Mark a good quote as invalid", "WrongBondState", "if claimed before ruling", "The contract cannot tell, so it holds that supplier's deposit until the auditor opens the quote. A false mark is reported as FRAUD DETECTED, and the supplier gets the deposit back."],
] as const;

/** A finished purchase, only when it belongs to the contract this app reads. */
const purchase = example.contract === network.rfqContract ? example : null;
const transactionOf = (what: string) => purchase?.facts.find(({ kind }) => kind === what)?.transaction;
const payment = transactionOf("paid");
const audit = transactionOf("signed");

export function Home() {
  // Only a server that also runs the guided demo sets it
  const demo = import.meta.env.VITE_DEMO_URL;
  return (
    <>
      <section className="hero">
        <div>
          <h1>Honest tenders, with proof.</h1>
          <p className="lead">
            Terna runs sealed-bid purchases on Stellar. No price is ever public. The contract only lets the lowest
            quote win, among those the buyer did not mark invalid, and an auditor checks every mark.
          </p>
          <div className="actions">
            {demo && (
              <a className="button button--primary" href={demo}>
                Try the live demo
              </a>
            )}
            <Link className={demo ? "button" : "button button--primary"} to="/rfqs">
              See live RFQs
            </Link>
          </div>
          {demo && <p className="hero__note">The demo takes about 5 minutes: no wallet, nothing to connect.</p>}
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
            {["Every quote", "Maximum budget", "Amount paid"].map((row) => (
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
      <section className="block" aria-labelledby="refusals">
        <h2 id="refusals">What the contract refuses</h2>
        <table className="contrast refusals">
          <thead>
            <tr>
              <th scope="col">Someone tries to</th>
              <th scope="col">What happens</th>
            </tr>
          </thead>
          <tbody>
            {REFUSALS.map(([attempt, error, when, answer]) => (
              <tr key={error}>
                <th scope="row">{attempt}</th>
                <td>
                  {answer}
                  <small>
                    <code>{error}</code> {when}
                  </small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="block" aria-labelledby="primitives">
        <h2 id="primitives">Two reusable primitives on Stellar</h2>
        <div className="cards">
          <article className="card">
            <h3>Committed Shielded Payment</h3>
            <p>
              A contract can demand a private payment of an exact amount to an exact recipient, and never learn the
              amount. An invoice or a salary contract could use it the same way.
            </p>
            <a href={`${GUIDES}/contracts/committed-payment/README.md`} target="_blank" rel="noreferrer">
              Read the committed-payment guide
            </a>
          </article>
          <article className="card">
            <h3>ZK Award Proof, with drand-quicknet</h3>
            <p>
              The proof shows that the winner has the lowest price of all the quotes that count, and reveals none of
              them. The drand-quicknet crate lets any Stellar contract open something at a set time, and not before.
            </p>
            <a href={`${GUIDES}/docs/how-it-works.md#the-award-proof`} target="_blank" rel="noreferrer">
              Read how the award proof works
            </a>
            <a href={`${GUIDES}/contracts/drand-quicknet/README.md`} target="_blank" rel="noreferrer">
              Read the drand-quicknet guide
            </a>
          </article>
        </div>
      </section>
      {purchase && payment && audit && (
        <section className="block" aria-labelledby="verify">
          <h2 id="verify">Verify a real purchase</h2>
          <article className="card card--purchase">
            <div>
              <h3>
                RFQ {purchase.rfq} <span className="phase phase--paid">Paid</span>{" "}
                <span className="phase phase--paid">Audit: PASS</span>
              </h3>
              <p>
                We played every part ourselves, with test USDC. The lowest of {purchase.suppliers.length} quotes was
                paid, and the auditor signed PASS:{" "}
                <a href={transactionUrl(audit)} target="_blank" rel="noreferrer">
                  the hash of its record is on Stellar
                </a>
                . Its public page shows who won, with every price sealed.
              </p>
            </div>
            <div className="actions">
              <Link className="button" to={`/rfqs/${String(purchase.rfq)}`}>
                See RFQ {purchase.rfq}
              </Link>
              <a className="button" href={transactionUrl(payment)} target="_blank" rel="noreferrer">
                See its payment on Stellar Expert
              </a>
            </div>
          </article>
        </section>
      )}
    </>
  );
}
