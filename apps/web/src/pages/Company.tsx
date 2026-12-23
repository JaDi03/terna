import { companyId, isCompanyName, type CompanyKeys } from "@terna/client";
import { useCallback, useState, type SyntheticEvent } from "react";
import { reader, server } from "../chain.ts";
import { createPasskey, PasskeyError, signIn, type PasskeyProblem } from "../session/passkey.ts";
import { useSession } from "../session/session.ts";
import { explain } from "../ui/problems.ts";
import { RecoveryKeyField } from "../ui/RecoveryKeyField.tsx";
import { useLoad } from "../ui/useLoad.ts";

const PROBLEMS: Record<PasskeyProblem, string> = {
  unsupported: "This browser does not support passkeys. Open Terna in an up-to-date Chrome, Edge, Safari or Firefox.",
  "no-secret":
    "That passkey cannot protect your company's keys. Create another one and save it somewhere else, such as your phone or a password manager. You can delete the one that did not work.",
  dismissed: "No passkey was used. Try again, or create one if this is your first time.",
  failed: "The passkey could not be read. Nothing was changed. Try again.",
};

export function Company() {
  const { session } = useSession();
  return session ? <Details keys={session} /> : <Enter />;
}

function Enter() {
  const { start } = useSession();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<PasskeyProblem | null>(null);

  const enter = async (getSecret: () => Promise<Uint8Array<ArrayBuffer>>) => {
    setBusy(true);
    setProblem(null);
    try {
      await start(await getSecret());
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
        <button type="button" className="button" disabled={busy} onClick={() => void enter(createPasskey)}>
          Create a passkey
        </button>
      </div>
      <p className="problem" role="alert">
        {problem && PROBLEMS[problem]}
      </p>
      <p className="lead">
        First time here? Create one. Your company's account lives in that passkey: use the same one every time, and do
        not delete it.
      </p>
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
  const { end } = useSession();
  return (
    <section className="page">
      <h1>Your company</h1>
      <p className="lead">Sign in with the same passkey and you will always find this same account.</p>
      <dl className="facts facts--long">
        <div>
          <dt>Company ID</dt>
          <dd>{companyId(keys)}</dd>
        </div>
        <div>
          <dt>Stellar account</dt>
          <dd>{keys.account.publicKey()}</dd>
        </div>
      </dl>
      <Supply keys={keys} />
      <button type="button" className="button" onClick={end}>
        Sign out
      </button>
    </section>
  );
}

function Supply({ keys }: { keys: CompanyKeys }) {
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
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const ask = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("name");
    const name = typeof value === "string" ? value.trim() : "";
    if (!isCompanyName(name)) {
      setProblem("Write your company's name with letters, numbers and spaces, up to 64 characters.");
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      await server.askToSupply(keys, name);
      reload();
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  };

  if (supplier.state === "loading") return <p className="lead">Checking if you are a supplier…</p>;
  if (supplier.state === "failed") {
    return (
      <div className="notice" role="alert">
        <p>Your supplier status could not be read.</p>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }
  const { approved, approvedName, askedName } = supplier.value;
  if (approvedName !== null && !approved) {
    return <p className="lead">{approvedName} is no longer an approved supplier. Ask Terna's operator why.</p>;
  }
  if (askedName !== null) {
    return (
      <p className="lead">
        {approved
          ? `${approvedName ?? askedName} is an approved supplier. Buyers can invite you.`
          : `${askedName} applied as a supplier. Terna's operator has to approve it before buyers can invite you.`}
      </p>
    );
  }
  return (
    <form className="form" onSubmit={(event) => void ask(event)}>
      <h2>{approved ? "Let buyers invite you" : "Become a supplier"}</h2>
      {approved && <p>{approvedName} is already approved, but this copy of Terna does not have its contact yet.</p>}
      <fieldset disabled={busy}>
        <label>
          Company name
          <input name="name" required maxLength={64} autoComplete="organization" defaultValue={approvedName ?? ""} />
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
  );
}
