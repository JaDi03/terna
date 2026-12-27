import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createVite } from "vite";
import { expect, it } from "vitest";
import { demoProxy, demoServer } from "../demo-proxy.ts";

const hosted = { server: "https://demo.example", contract: "ours" };

it("borrows from the public demo only for its own contract", () => {
  expect(demoServer(hosted, "ours")).toBe("https://demo.example");
  expect(demoServer(hosted, "another")).toBe("http://127.0.0.1:8788");
  expect(demoServer(hosted, "ours", "http://127.0.0.1:9999")).toBe("http://127.0.0.1:9999");
});

it("sends the demo's server the loan's token, and none of the browser's cookies", async () => {
  const seen: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    seen.push(request.headers);
    response.end("{}");
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const target = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const vite = await createVite({ configFile: false, logLevel: "silent", server: { host: "127.0.0.1", port: 0, ws: false, proxy: demoProxy(target) } });
  try {
    await vite.listen();
    const port = (vite.httpServer?.address() as AddressInfo).port;
    await fetch(`http://127.0.0.1:${String(port)}/demo/runs/renew`, { method: "POST", headers: { Authorization: "Bearer token", Cookie: "session=secret" } });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ authorization: "Bearer token" });
    expect(seen[0]).not.toHaveProperty("cookie");
  } finally {
    await vite.close();
    server.close();
  }
});
