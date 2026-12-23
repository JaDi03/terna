import type { RequestDocument } from "@terna/client";
import { Fact } from "./Fact.tsx";

/** What the buyer asks for, once decrypted. */
export function RequestDetails({ document }: { document: RequestDocument }) {
  return (
    <dl className="facts facts--text">
      <Fact label="Quantity">{document.quantity}</Fact>
      <Fact label="Delivery">{document.delivery}</Fact>
      <Fact label="Specifications">{document.specifications}</Fact>
    </dl>
  );
}
