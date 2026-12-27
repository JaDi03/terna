FROM node:24.24.0-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM node:24.24.0-bookworm-slim AS server
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir /data && chown node:node /data
USER node
WORKDIR /app/apps/server
ENV HOST=0.0.0.0 DATA_DIR=/data ENV_FILE=/data/server.env TRUST_PROXY=1
# the first start creates the server's keys in its volume
CMD ["sh", "-c", "node scripts/setup-testnet.ts && exec node --env-file=$ENV_FILE src/main.ts"]

FROM caddy:2.11.9-alpine AS entry
COPY deploy/Caddyfile /etc/caddy/Caddyfile

FROM entry AS web
COPY --from=build /app/apps/web/dist /srv

# The guided demo, only for whoever adds demo/compose.yaml. It and the app link to each other.
FROM build AS demo-build
ARG TERNA_DOMAIN DEMO_DOMAIN
RUN VITE_DEMO_URL="${DEMO_DOMAIN:+https://$DEMO_DOMAIN}" pnpm build
RUN VITE_TERNA_URL="${TERNA_DOMAIN:+https://$TERNA_DOMAIN}" pnpm build:demo

FROM entry AS web-with-demo
COPY demo/Caddyfile /etc/caddy/sites/demo.caddy
COPY --from=demo-build /app/apps/web/dist /srv
COPY --from=demo-build /app/demo/web/dist /srv-demo

FROM server AS demo
WORKDIR /app/demo/server
ENV DEMO_MODE=1 AUDITOR_FILE=/run/secrets/demo_auditor
CMD ["node", "--env-file=/run/secrets/demo_env", "src/main.ts"]
