import { expect, it } from "vitest";
import { byRole, supplierStatus } from "../src/ui/roles.ts";

it.each([
  ["approved", { approved: true, approvedName: "Acme", askedName: "Acme" }],
  ["contact-missing", { approved: true, approvedName: "Acme", askedName: null }],
  ["waiting", { approved: false, approvedName: null, askedName: "Acme" }],
  ["not-applied", { approved: false, approvedName: null, askedName: null }],
  ["removed", { approved: false, approvedName: "Acme", askedName: "Acme" }],
  ["removed", { approved: false, approvedName: "Acme", askedName: null }],
])("tells a supplier it is %s", (status, supplier) => {
  expect(supplierStatus(supplier)).toBe(status);
});

const rfqs = [
  { id: 3, buyer: "me", invited: ["other"] },
  { id: 2, buyer: "other", invited: ["third", "me"] },
  { id: 1, buyer: "other", invited: ["third"] },
];
const ids = (company: string | null) => {
  const { buying, invited, others } = byRole(rfqs, company);
  return [buying, invited, others].map((group) => group.map(({ id }) => id));
};

it("separates what a company buys from what it is invited to", () => {
  expect(ids("me")).toEqual([[3], [2], [1]]);
});

it("gives no role to a visitor or to a company in none of them", () => {
  expect(ids(null)).toEqual([[], [], [3, 2, 1]]);
  expect(ids("stranger")).toEqual([[], [], [3, 2, 1]]);
});
