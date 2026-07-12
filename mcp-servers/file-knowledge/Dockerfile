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

CMD ["pnpm", "start"]
