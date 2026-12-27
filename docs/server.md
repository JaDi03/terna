# Run it on a server

Docker Compose starts four services: the web app with HTTPS, Terna's server, a
[bootnode](https://github.com/NethermindEth/stellar-private-payments/blob/main/docs/src/bootnode.md) and its database.
The bootnode keeps the pool's history after the public network nodes drop it, about 7 days later. Without it, a browser
that opens a private balance for the first time, or after a week or more, could not bring it up to date.

You need:

- A Linux server with 20 GB of free disk and [Docker Engine](https://docs.docker.com/engine/install/) with Compose.
- 4 GB of memory, or 2 GB with 2 GB of [swap](#add-swap). Terna runs in much less, but the bootnode is compiled on the
  server, and 2 GB alone is not enough for that.
- Ports 80 and 443 open to everyone. No other port has to be open for Terna.
- A domain whose DNS A record points to the server.
- A pool deployed less than 7 days ago, because the bootnode can only copy what the public nodes still have. The one in
  this repository dates from 2026-12-23 (UTC). To start a server later than that,
  [deploy your own contracts](deploy.md) first.

## Add swap

Only for a server with less than 4 GB of memory:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## Start it

```bash
git clone https://github.com/JaDi03/terna.git
cd terna
cp .env.example .env
```

Write your domain in `TERNA_DOMAIN` of `.env`, for example `TERNA_DOMAIN=your-domain.com`. Leave the other variables
empty: the server creates its own keys on its first start and keeps them in its volume. Then, as root or as a user of the
`docker` group:

```bash
docker compose up -d --build
```

To see that it works:

1. `docker compose ps` shows the four services running.
2. `https://your-domain.com` opens Terna, and **RFQs** loads the list from the contract.
3. `curl https://your-domain.com/api/events` answers from Terna's server, with the date its copy of the contract's events
   starts in `since`.
4. `curl https://your-domain.com/bootnode/healthz` answers `ok` once the bootnode has copied the pool's history. Until
   then it answers `warming up`. If that lasts more than a few minutes, the pool is probably older than 7 days.

If something does not answer, `docker compose logs` says why.

## Keep it running

- **Keep the domain.** A company's passkey only works on the domain where it was created. On another one it needs its
  [recovery key](recovery.md).
- **After deploying a new pool, update the server within 7 days**, so that the bootnode and Terna's server copy it from the
  start, and put the new pool's ID and your server's address in `deployments/testnet/bootnode.json`.
- **Keep the volumes.** They hold the server's keys, the suppliers' requests and the pool's history.
  `docker compose down` keeps them, `docker compose down -v` deletes them.

To update:

```bash
git pull
docker compose up -d --build
docker image prune -f   # removes the images of the previous version
```

## Add the guided demo

The demo is Terna's own app with a bar on top that runs a whole purchase by itself. It needs a second domain, three test
companies that it lends to one visitor at a time, and the `auditor.json` of your contract, because it signs the audits of
its own RFQs. It only runs on Testnet, and without the steps below none of it runs on your server.

It needs a contract that [you deployed](deploy.md): only whoever deployed the one in this repository has its auditor's file.

On your computer, in your clone:

1. `pnpm setup:demo` creates the companies and an account with test USDC, and keeps their keys in `demo/.env`. It prints
   the ID and the name of the two suppliers.
2. [Approve both suppliers](deploy.md#approve-suppliers) with those IDs and names.

On the server:

1. Copy `demo/.env` to the same place in the clone there, and `auditor.json` to a folder outside the clone. The demo reads
   both as user 1000, so give them to that user and to nobody else:

   ```bash
   sudo chown 1000 demo/.env /path/to/auditor.json
   sudo chmod 600 demo/.env /path/to/auditor.json
   ```

2. Point the second domain to the server, and add three lines to the `.env` with your first domain:

   ```bash
   COMPOSE_FILE=compose.yaml:demo/compose.yaml
   DEMO_DOMAIN=demo.your-domain.com
   DEMO_AUDITOR_FILE=/path/to/auditor.json
   ```

3. Run `docker compose up -d --build`.

To see that it works, open `https://demo.your-domain.com` and choose **Run live demo**. About five minutes later the bar
says that your purchase is paid and audited. Terna's home page and the demo also link to each other. If the demo does
not start, `docker compose logs demo` names the key that is missing or wrong. The rest of Terna keeps running.

Whoever takes the demo gets the keys of its companies, so anyone could leave one unusable. To replace it, empty its line in
`demo/.env` on your computer and run `pnpm setup:demo` again. If it is a supplier, approve the new one. Then copy the file
to the server and run `docker compose up -d --force-recreate demo`.

## If accounts stop opening

If companies can no longer open accounts, the server's own Testnet account may have run out of XLM. This gives it a new
one, with the rest of its data as it was:

```bash
docker compose exec server sed -i 's/^SPONSOR_SECRET=.*/SPONSOR_SECRET=/' /data/server.env
docker compose restart server
```
