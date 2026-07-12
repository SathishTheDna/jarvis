# Slim Node base — unlike web-search this server needs no browser. TypeScript is
# run directly via tsx (no build step); pnpm is provided by corepack.
FROM node:24-bookworm-slim

ENV NODE_ENV=production
ENV PNPM_HOME=/root/.local/share/pnpm
ENV PATH=$PNPM_HOME:$PATH

WORKDIR /app

# Enable pnpm via corepack (bundled with Node in the base image).
RUN corepack enable

# Install dependencies first for better layer caching. pnpm-workspace.yaml
# carries the allowBuilds settings needed for a non-interactive install.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod=false --frozen-lockfile

# Copy source (TypeScript run directly via tsx — no build step).
COPY . .

EXPOSE 3020

# Run node DIRECTLY (tsx as a loader, not the tsx CLI wrapper, and no `pnpm`
# wrapper) so this process receives SIGTERM as its own signal. Combined with the
# compose `init: true` (tini as PID 1) this yields a clean, prompt graceful
# shutdown — the src/index.ts SIGTERM handler closes the watcher, transports and
# DB pool and exits 0, instead of pnpm/tsx swallowing the signal until SIGKILL.
CMD ["node", "--import", "tsx", "src/index.ts"]
