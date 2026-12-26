import { companyId, isCompanyName, type CompanyKeys } from "@terna/client";
import { useCallback, useState, type ReactNode, type SyntheticEvent } from "react";
import { reader, server } from "../chain.ts";
import { createPasskey, PasskeyError, signIn, type PasskeyProblem } from "../session/passkey.ts";
import { useSession } from "../session/session.ts";
import { CompanyName, NAME_PROBLEM } from "./CompanyName.tsx";
import { CopyButton } from "../ui/CopyButton.tsx";
import { Fact } from "../ui/Fact.tsx";
import { explain } from "../ui/problems.ts";
import { RecoveryKeyField } from "../ui/RecoveryKeyField.tsx";
import { supplierStatus, type SupplierStatus } from "../ui/roles.ts";
import { useLoad } from "../ui/useLoad.ts";

const PROBLEMS: Record<PasskeyProblem, string> = {
  unsupported: "This browser does not support passkeys. Open Terna in an up-to-date Chrome, Edge, Safari or Firefox.",
  "no-secret":
    "That passkey cannot protect your company's keys. Create another one and save it somewhere else, such as your phone or a password manager. You can delete the one that did not work.",
  dismissed: "No passkey was used. Try again, or create one if this is your first time.",
  failed: "The passkey could not be read. Nothing was changed. Try again.",
};

const SUPPLIER: Record<SupplierStatus, { label: string; meaning: (name: string) => string }> = {
  approved: { label: "Approved", meaning: (name) => `Buyers can invite ${name}.` },
  "contact-missing": {
    label: "Approved",
    meaning: (name) => `This copy of Terna does not have the contact of ${name} yet. Send it below so that buyers can invite you.`,
  },
  waiting: {
    label: "Waiting for approval",
    meaning: (name) => `${name} applied. Terna's operator has to approve it before buyers can invite you.`,
  },
  "not-applied": { label: "Not applied yet", meaning: () => "Apply below. Once you are approved, buyers can invite you to quote." },
  removed: { label: "No longer approved", meaning: (name) => `Buyers cannot invite ${name}. Ask Terna's operator why.` },
};

export function Company() {
  const { session } = useSession();
  return session ? <Details keys={session} /> : <Enter />;
}

function Enter() {
  const { start } = useSession();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<PasskeyProblem | null>(null);

  const enter = async (getSecret: () => Promise<Uint8Array<ArrayBuffer>>, name?: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await start(await getSecret(), name);
    } catch (error) {
      setProblem(error instanceof PasskeyError ? error.problem : "failed");
      setBusy(false);
    }
  };

  return (
    <section className="page">
      <h1>Sign in with a passkey</h1>
      <p className="lead">
        Your fingerprint, face or PIN is all you need. There is no wallet to install.
      </p>
      <div className="actions">
        <button type="button" className="button button--primary" disabled={busy} onClick={() => void enter(() => signIn())}>
          Sign in
        </button>
      </div>
      <p className="problem" role="alert">
        {problem && PROBLEMS[problem]}
      </p>
      <div className="form">
        <h2>First time here?</h2>
        <CompanyName
          action="Create a passkey"
          note="It names your passkey, this page and your recovery file. It stays on this device unless you apply as a supplier."
          busy={busy}
          onName={(name) => void enter(() => createPasskey(name), name)}
        />
        <p>Your company's account lives in that passkey: use the same one every time, and do not delete it.</p>
      </div>
      <div className="form">
        <h2>Lost your passkey?</h2>
        <p>Open the same account with the recovery key you saved. Only use it on this website or on a copy of Terna you run.</p>
        <RecoveryKeyField
          action="Sign in with the key"
          onKey={async (secret) => {
            await start(secret);
            return undefined;
          }}
        />
      </div>
    </section>
  );
}

function Details({ keys }: { keys: CompanyKeys }) {
  const { name, rename, end } = useSession();
  const id = companyId(keys);
  return (
    <section className="page">
      <h1>{name ?? "Your company"}</h1>
      <p className="lead">Sign in with the same passkey and you will always find this same company.</p>
      <dl className="facts facts--long">
        <Fact label="Company ID">
          {id}
          <small>How others identify your company. It is not an address: money cannot be sent to it.</small>
          <CopyButton text={id} label="Copy ID" otherwise="Select it and copy it by hand." />
        </Fact>
      </dl>
      {name === null && (
        <div className="form">
          <h2>Name your company</h2>
          <CompanyName
            action="Save name"
            note="It names this page and your recovery file. It stays on this device unless you apply as a supplier."
            onName={rename}
          />
        </div>
      )}
      <Supply key={name} keys={keys} />
      <button type="button" className="button" onClick={end}>
        Sign out
      </button>
    </section>
  );
}

function Roles({ supplier }: { supplier: ReactNode }) {
  return (
    <>
      <h2>What you can do</h2>
      <dl className="facts facts--text">
        <Fact label="Buyer">You can create RFQs</Fact>
        <Fact label="Supplier">{supplier}</Fact>
      </dl>
    </>
  );
}

function Supply({ keys }: { keys: CompanyKeys }) {
  const { name: ownName } = useSession();
  const id = companyId(keys);
  const load = useCallback(async () => {
    const [approved, contacts, approvedName] = await Promise.all([
      reader.approvedSuppliers(),
      server.suppliers(),
      reader.supplierName(id),
    ]);
    return { approved: approved.includes(id), approvedName, askedName: contacts.get(id)?.name ?? null };
  }, [id]);
  const [supplier, reload] = useLoad(load);
  /** The name the server just accepted, before the status is read again. */
  const [sentName, setSentName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const ask = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("name");
    const name = typeof value === "string" ? value.trim() : "";
    if (!isCompanyName(name)) {
      setProblem(NAME_PROBLEM);
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      await server.askToSupply(keys, name);
      setSentName(name);
      reload();
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  };

  if (supplier.state === "loading") return <Roles supplier="Checking…" />;
  if (supplier.state === "failed") {
    return (
      <>
        <Roles supplier="Unknown" />
        <div className="notice" role="alert">
          <p>Your supplier status could not be read.</p>
          <button type="button" className="button" onClick={reload}>
            Try again
          </button>
        </div>
      </>
    );
  }
  const { approved, approvedName } = supplier.value;
  const askedName = supplier.value.askedName ?? sentName;
  const status = supplierStatus({ approved, approvedName, askedName });
  const { label, meaning } = SUPPLIER[status];
  const roles = (
    <Roles
      supplier={
        <>
          {label}
          <small>{meaning(approvedName ?? askedName ?? "your company")}</small>
        </>
      }
    />
  );
  if (status !== "not-applied" && status !== "contact-missing") return roles;
  return (
    <>
      {roles}
      <form className="form" onSubmit={(event) => void ask(event)}>
        <h3>{approved ? "Let buyers invite you" : "Become a supplier"}</h3>
        <fieldset disabled={busy}>
          <label>
            Company name
            <input name="name" required maxLength={64} autoComplete="organization" defaultValue={approvedName ?? ownName ?? ""} />
            <small>Buyers see it, and it will be public once you are approved.</small>
          </label>
          <button type="submit" className="button">
            {busy ? "Sending…" : approved ? "Send contact" : "Apply as a supplier"}
          </button>
        </fieldset>
        <p className="problem" role="alert">
          {problem}
        </p>
      </form>
    </>
  );
}
