import { companyId, formatUsdc, parseUsdc, type CreatedRfq, type CreateStage, type SupplierContact } from "@terna/client";
import { useState, type SyntheticEvent } from "react";
import { Link } from "react-router";
import { creator, network, reader, server, transactionUrl } from "../chain.ts";
import { usePool } from "../session/pool.ts";
import { useSession } from "../session/session.ts";
import { namesOf } from "../ui/names.ts";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";
import { useLoad } from "../ui/useLoad.ts";

const MAX_INVITED = 10;
/** The contract asks for one minute; the rest covers signing and sending. */
const MIN_OPEN_MS = 2 * 60_000;
/** The longest the contract accepts. */
const MAX_OPEN_MS = 90 * 24 * 3600_000;
const DEFAULT_OPEN_MS = 24 * 3600_000;

const STAGES: Record<CreateStage, string> = {
  sealing: "Encrypting the RFQ for your suppliers",
  "opening-account": "Opening an account for this purchase",
  signing: "Signing",
  sending: "Sending to Stellar",
  confirming: "Waiting for Stellar to confirm",
};

/** The approved suppliers with the name the contract gives them. The server only adds the key to write to each one. */
const loadSuppliers = async () => {
  const [approved, contacts] = await Promise.all([reader.approvedSuppliers(), server.suppliers()]);
  const names = await reader.supplierNames(approved);
  const suppliers = approved.flatMap((id): SupplierContact[] => {
    const contact = contacts.get(id);
    const name = names.get(id);
    return contact && name !== undefined ? [{ ...contact, name }] : [];
  });
  return { suppliers, label: namesOf(names), unreachable: approved.filter((id) => !suppliers.some(({ identity }) => identity === id)) };
};

/** The value a datetime-local field takes, in the person's own time zone. */
const localTime = (date: Date): string =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function NewRfq() {
  const { session } = useSession();
  const { pool } = usePool();
  const [suppliers, reload] = useLoad(loadSuppliers);
  const [defaultClose] = useState(() => localTime(new Date(Date.now() + DEFAULT_OPEN_MS)));
  const [stage, setStage] = useState<CreateStage | null>(null);
  const [problem, setProblem] = useState("");
  const [created, setCreated] = useState<CreatedRfq | null>(null);

  if (!session) {
    return (
      <section className="page">
        <h1>Create RFQ</h1>
        <p className="lead">Sign in first, so the RFQ belongs to your company.</p>
        <Link className="button button--primary" to="/company">
          Sign in
        </Link>
      </section>
    );
  }

  if (created) {
    return (
      <section className="page">
        <h1>RFQ {created.id} is live</h1>
        <p className="lead">Only your invited suppliers and the auditor can read it. Quotes stay sealed until it closes.</p>
        <div className="actions">
          <Link className="button button--primary" to={`/rfqs/${String(created.id)}`}>
            View RFQ
          </Link>
          {created.transaction && (
            <a className="button" href={transactionUrl(created.transaction)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          )}
        </div>
      </section>
    );
  }

  const own = companyId(session);
  const available = suppliers.state === "ready" ? suppliers.value.suppliers.filter(({ identity }) => identity !== own) : [];
  const unreachable = suppliers.state === "ready" ? suppliers.value.unreachable.filter((id) => id !== own).length : 0;

  const submit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stage || suppliers.state !== "ready") return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    const invited = available.filter((supplier) => form.getAll("supplier").includes(supplier.identity));
    const bond = parseUsdc(text("bond"));
    const closesAt = new Date(text("closesAt"));
    const { minAmount, maxAmount } = network;
    if (invited.length === 0 || invited.length > MAX_INVITED) {
      setProblem(`Choose between 1 and ${String(MAX_INVITED)} suppliers.`);
      return;
    }
    if (bond === null || bond < minAmount || bond > maxAmount) {
      setProblem(`The security deposit must be between ${formatUsdc(minAmount)} and ${formatUsdc(maxAmount)} USDC.`);
      return;
    }
    if (!(closesAt.getTime() >= Date.now() + MIN_OPEN_MS)) {
      setProblem("The quote deadline must be at least two minutes from now.");
      return;
    }
    if (closesAt.getTime() > Date.now() + MAX_OPEN_MS) {
      setProblem("The quote deadline can be at most 90 days from now.");
      return;
    }
    const document = {
      title: text("title"),
      quantity: text("quantity"),
      specifications: text("specifications"),
      delivery: text("delivery"),
    };
    if (Object.values(document).includes("")) {
      setProblem("Fill in the item, the quantity, the specifications and the delivery.");
      return;
    }
    setProblem("");
    setStage("sealing");
    try {
      setCreated(await creator.create(session, { document, suppliers: invited, closesAt, bond }, setStage));
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setStage(null);
    }
  };

  return (
    <section className="page">
      <h1>Create RFQ</h1>
      {pool.state === "ready" && (
        <p className="lead">
          You will pay the winner from your private balance, now {formatUsdc(pool.balance)} USDC. If you expect to need more,{" "}
          <Link to="/balance">add it now</Link>: a deposit made just before a payment lets others connect the two.
        </p>
      )}
      <form className="form" onSubmit={(event) => void submit(event)}>
        <fieldset disabled={stage !== null}>
          <label>
            Item or service
            <input name="title" required maxLength={120} placeholder="Metered rack PDUs" />
          </label>
          <label>
            Quantity
            <input name="quantity" required maxLength={120} placeholder="12 units" />
          </label>
          <label>
            Specifications
            <textarea name="specifications" required maxLength={8000} rows={5} />
          </label>
          <label>
            Delivery
            <input name="delivery" required maxLength={400} placeholder="Where and by when" />
          </label>
          <label>
            Quote deadline
            <input name="closesAt" type="datetime-local" required defaultValue={defaultClose} />
          </label>
          <label>
            Security deposit, in USDC
            <input name="bond" required inputMode="decimal" defaultValue="1" />
            <small>Each supplier pays it to send a quote, and gets it back unless its quote cannot be opened.</small>
          </label>
          <div role="group" aria-labelledby="invited">
            <p id="invited">Invite suppliers</p>
            {suppliers.state === "loading" && <p>Reading the approved suppliers…</p>}
            {suppliers.state === "failed" && (
              <p>
                The list could not be read.{" "}
                <button type="button" className="link" onClick={reload}>
                  Try again
                </button>
              </p>
            )}
            {suppliers.state === "ready" && available.length === 0 && unreachable === 0 && (
              <p>There is no approved supplier to invite yet.</p>
            )}
            {unreachable > 0 && (
              <p>
                {unreachable} approved{" "}
                {unreachable === 1 ? "supplier has" : "suppliers have"} not left their contact on this copy
                of Terna, so you cannot invite them here yet.
              </p>
            )}
            {suppliers.state === "ready" &&
              available.map((supplier) => (
                <label key={supplier.identity} className="check">
                  <input type="checkbox" name="supplier" value={supplier.identity} />
                  {suppliers.value.label(supplier.identity)}
                </label>
              ))}
          </div>
          <button type="submit" className="button button--primary">
            {stage ? "Creating…" : "Create RFQ"}
          </button>
        </fieldset>
        {stage && <Stages labels={STAGES} now={stage} />}
        <p className="problem" role="alert">
          {problem}
        </p>
      </form>
    </section>
  );
}
