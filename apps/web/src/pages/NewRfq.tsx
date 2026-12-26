import { companyId, CreateError, formatUsdc, parseUsdc, type CreatedRfq, type CreateStage, type SupplierContact } from "@terna/client";
import { useState, type SyntheticEvent } from "react";
import { Link } from "react-router";
import { creator, network, reader, server, transactionUrl } from "../chain.ts";
import { usePool } from "../session/pool.ts";
import { useSession } from "../session/session.ts";
import { namesOf } from "../ui/names.ts";
import { explain } from "../ui/problems.ts";
import { Stages } from "../ui/Stages.tsx";
import { useDraft } from "../ui/useDraft.ts";
import { useLoad } from "../ui/useLoad.ts";

const MAX_INVITED = 10;
/** The contract asks for one minute; the rest covers signing and sending. */
const MIN_OPEN_MS = 2 * 60_000;
/** The longest the contract accepts. */
const MAX_OPEN_MS = 90 * 24 * 3600_000;
const DEFAULT_OPEN_MS = 24 * 3600_000;

/** Marks a draft whose RFQ was already on its way to Stellar. */
const SENT = "sent";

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
  const { draft, save, note, drop } = useDraft(
    `${session ? companyId(session) : ""}/new-rfq`,
    suppliers.state === "ready" ? [SENT] : [SENT, "supplier"],
  );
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
    const ceiling = text("ceiling") === "" ? null : parseUsdc(text("ceiling"));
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
    if (text("ceiling") !== "" && (ceiling === null || ceiling < minAmount || ceiling > maxAmount)) {
      setProblem(`The maximum budget must be between ${formatUsdc(minAmount)} and ${formatUsdc(maxAmount)} USDC, or empty.`);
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
    save(event.currentTarget);
    const onStage = (now: CreateStage) => {
      setStage(now);
      if (now === "sending") note(SENT, ["1"]);
    };
    try {
      setCreated(await creator.create(session, { document, suppliers: invited, closesAt, bond, ceiling }, onStage));
      drop();
    } catch (error) {
      setProblem(explain(error));
      if (error instanceof CreateError && error.problem !== "unconfirmed") note(SENT, []);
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
          <Link to="/wallet">add it now</Link>: a deposit made just before a payment lets others connect the two.
        </p>
      )}
      {draft?.[SENT]?.length ? (
        <div className="notice">
          <p>
            You left this page while this RFQ was being sent, so it may already exist.{" "}
            <Link to="/rfqs">Check your RFQs</Link> before you create it again.
          </p>
        </div>
      ) : null}
      {draft && (
        <form
          className="form"
          onSubmit={(event) => void submit(event)}
          onChange={(event) => {
            save(event.currentTarget);
          }}
        >
          <fieldset disabled={stage !== null}>
            <label>
              Item or service
              <input name="title" defaultValue={draft.title?.[0]} required maxLength={120} placeholder="Metered rack PDUs" />
            </label>
            <label>
              Quantity
              <input name="quantity" defaultValue={draft.quantity?.[0]} required maxLength={120} placeholder="12 units" />
            </label>
            <label>
              Specifications
              <textarea name="specifications" defaultValue={draft.specifications?.[0]} required maxLength={8000} rows={5} />
            </label>
            <label>
              Delivery
              <input name="delivery" defaultValue={draft.delivery?.[0]} required maxLength={400} placeholder="Where and by when" />
            </label>
            <label>
              Quote deadline
              <input name="closesAt" type="datetime-local" required defaultValue={draft.closesAt?.[0] ?? defaultClose} />
            </label>
            <label>
              Security deposit, in USDC
              <input name="bond" required inputMode="decimal" defaultValue={draft.bond?.[0] ?? "1"} />
              <small>Each supplier pays it to send a quote, and gets it back unless its quote cannot be opened.</small>
            </label>
            <label>
              Maximum budget, in USDC (optional)
              <input name="ceiling" inputMode="decimal" autoComplete="off" defaultValue={draft.ceiling?.[0]} />
              <small>
                Suppliers see that you set one, never how much. If every quote is above it, the RFQ ends without a winner. You
                cannot change it later.
              </small>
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
                    <input type="checkbox" name="supplier" value={supplier.identity} defaultChecked={draft.supplier?.includes(supplier.identity)} />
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
      )}
    </section>
  );
}
