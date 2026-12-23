# If a passkey is lost, or Terna closes

A company's money belongs to its keys, not to Terna. All of them come from one secret, which its passkey gives
only on the website where it was created. So before its first deposit the app has the company save a **recovery
key**, that same secret as text, and checks that it was saved. Terna never receives it.

To use it, choose "Lost your passkey?" when signing in, on Terna's website or on your own copy: follow
[How to run](../README.md#how-to-run) and open http://localhost:5173. Your copy reads the same contracts, its own Testnet account pays the
network fees, and from there the company withdraws its balance and takes its security deposits back once their
RFQs are decided. The balance is rebuilt from the pool's history, which the public RPC keeps for about 7
days. After that, a copy on your own computer gets it from Terna's public server, for as long as that server runs and
keeps this pool. Without it, only a copy [on a server](server.md) that was started while the public RPC still had the
whole history can open the balance.
