import { expect, it } from "vitest";
import { clientKey } from "../src/client-key.ts";

it("counts every address of an IPv6 home network as one client", () => {
  const home = "2001:db8:1:2::/64";
  for (const address of ["2001:db8:1:2::1", "2001:0DB8:1:2:ffff:1:2:3", "2001:db8:1:2:a:b:c:d", "2001:db8:1:2::192.0.2.1"]) {
    expect(clientKey(address)).toBe(home);
  }
  expect(clientKey("2001:db8:1:3::1")).not.toBe(home);
  expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(clientKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
});

it("keeps an IPv4 address whole, also when it comes inside an IPv6 one", () => {
  expect(clientKey("192.0.2.7")).toBe("192.0.2.7");
  expect(clientKey("::ffff:192.0.2.7")).toBe("192.0.2.7");
  expect(clientKey("unknown")).toBe("unknown");
});
