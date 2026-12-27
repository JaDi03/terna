import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import example from "../../../deployments/testnet/example.json" with { type: "json" };
import type * as Chain from "../src/chain.ts";

// Each test loads the whole page again, which takes a slow computer more than the usual 5 seconds
vi.setConfig({ testTimeout: 30_000 });

const show = async () => {
  vi.resetModules();
  const { Home } = await import("../src/pages/Home.tsx");
  return renderToStaticMarkup(
    <MemoryRouter>
      <Home />
    </MemoryRouter>,
  );
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("../src/chain.ts");
});

it("offers the live demo first when the server runs one", async () => {
  vi.stubEnv("VITE_DEMO_URL", "https://demo.example.com");
  const page = await show();
  expect(page).toContain('<a class="button button--primary" href="https://demo.example.com">Try the live demo</a>');
  expect(page.match(/button--primary/g)).toHaveLength(1);
  expect(page).toContain("no wallet");
});

it.each([undefined, ""])("has no way to a demo that is not there (%j)", async (url) => {
  vi.stubEnv("VITE_DEMO_URL", url);
  const page = await show();
  expect(page).not.toContain("live demo");
  expect(page).not.toContain("no wallet");
  expect(page).toContain('class="button button--primary" href="/rfqs"');
});

it("shows the finished purchase with its own payment and audit", async () => {
  const page = await show();
  expect(page).toContain(`href="/rfqs/${String(example.rfq)}"`);
  expect(page).toContain(`href="/verify?rfq=${String(example.rfq)}"`);
  for (const what of ["paid", "signed"])
    expect(page).toContain(`/tx/${example.facts.find(({ kind }) => kind === what)?.transaction ?? "none"}"`);
});

it("does not show a purchase of another contract", async () => {
  vi.doMock("../src/chain.ts", async (original) => {
    const chain = await original<typeof Chain>();
    return { ...chain, network: { ...chain.network, rfqContract: "another contract" } };
  });
  expect(await show()).not.toContain("Verify a real purchase");
});
