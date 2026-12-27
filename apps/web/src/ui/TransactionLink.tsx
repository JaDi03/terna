import { transactionUrl } from "../chain.ts";

/** A link to a transaction, whose text says which one. Anything that is not a transaction hash is left out. */
export function TransactionLink({ hash, of }: { hash: string; of: string }) {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  return (
    <a href={transactionUrl(hash)} target="_blank" rel="noreferrer">
      View transaction<span className="visually-hidden"> of {of}</span>
    </a>
  );
}
