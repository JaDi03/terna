import { companyId, deriveCompanyKeys } from "@terna/client";
import { markRecoverySaved } from "../session/recovery.ts";
import { CopyButton } from "../ui/CopyButton.tsx";
import { RecoveryKeyField } from "../ui/RecoveryKeyField.tsx";
import { save } from "../ui/save.ts";

interface Props {
  company: string;
  name: string | null;
  recoveryKey: string;
}

const fileFor = ({ company, name, recoveryKey }: Props) => `Terna recovery key
${name === null ? "" : `Company: ${name}\n`}Company ID: ${company}

${recoveryKey}

Whoever has this key can take your company's money. Keep it in a password manager or a safe.
Nobody from Terna will ever ask you for it.

Use it if you lose your passkey, or if Terna's website no longer exists: choose "Lost your passkey?" when
you sign in, on Terna's website or on a copy of Terna that you run from its public code.
`;

const download = (of: Props) => {
  // Only what every system takes in a file name
  const prefix = (of.name ?? "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase();
  save(`${prefix && `${prefix}-`}terna-recovery-key.txt`, fileFor(of), "text/plain");
};

/** Asked once, before any money comes in: without this key a lost passkey is lost money. */
export function SaveRecoveryKey({ company, name, recoveryKey, onSaved }: Props & { onSaved: () => void }) {
  const check = async (secret: Uint8Array<ArrayBuffer>) => {
    if (companyId(await deriveCompanyKeys(secret)) !== company) return "That recovery key belongs to another company.";
    markRecoverySaved(company);
    onSaved();
    return undefined;
  };

  return (
    <div className="form">
      <h2>Save your recovery key before you add money</h2>
      <p>
        Your passkey only works on this website. If you lose it, or this website closes, this key is the only way to your
        money. Whoever has it can take your money: keep it in a password manager or a safe. Terna does not keep a copy.
      </p>
      <div className="actions">
        <button type="button" className="button button--primary" onClick={() => { download({ company, name, recoveryKey }); }}>
          Download recovery key
        </button>
        <CopyButton text={recoveryKey} label="Copy it" otherwise="Download it instead." />
      </div>
      <h3>Then check that you have it</h3>
      <RecoveryKeyField action="Check the key" onKey={check} />
    </div>
  );
}

export function RecoveryKeyAgain(company: Props) {
  return (
    <div className="form">
      <h2>Recovery key</h2>
      <p>The only way to your money without your passkey. Whoever has it can take your money.</p>
      <button type="button" className="button" onClick={() => { download(company); }}>
        Download it again
      </button>
    </div>
  );
}
