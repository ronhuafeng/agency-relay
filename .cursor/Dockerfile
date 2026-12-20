# Development image for agency-relay: a Cloudflare Worker + D1/Durable Objects
# backend plus a React/Tailwind organization console with Playwright browser tests.
#
# Versions are read from the repository, never repeated here: Node from
# .node-version, pnpm from package.json "packageManager" and Playwright from the
# exact @playwright/test pin in package.json. environment.json sets the build
# context to the repository root so those two files can be copied.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

# System packages: build tooling (esbuild/native deps), git/curl, egress Python
# tests, and OpenSSL for the HTTPS browser fixture. Playwright's own OS libraries
# are installed by `playwright install --with-deps` below.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        xz-utils \
        unzip \
        build-essential \
        pkg-config \
        python3 \
        openssl \
    && rm -rf /var/lib/apt/lists/*

COPY .node-version package.json /opt/agency-relay-pins/

# The repository's Node under /usr/local/node. Cursor injects its own Node via
# /exec-daemon ahead of /usr/local/bin on PATH, so a /etc/profile.d prepend makes
# this Node win in the login shells that run install/start/terminals and agent
# commands. ENV PATH covers non-login contexts.
RUN NODE_VERSION="$(tr -d '[:space:]' < /opt/agency-relay-pins/.node-version)" \
    && mkdir -p /usr/local/node \
    && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
       | tar -xJ -C /usr/local/node --strip-components=1
ENV PATH=/usr/local/node/bin:$PATH
ENV PLAYWRIGHT_BROWSERS_PATH=/usr/local/ms-playwright
RUN printf 'export PATH=/usr/local/node/bin:$PATH\nexport PLAYWRIGHT_BROWSERS_PATH=/usr/local/ms-playwright\n' \
      > /etc/profile.d/zz-agency-relay.sh \
    && chmod 0755 /etc/profile.d/zz-agency-relay.sh

# pnpm, installed globally so every user resolves it without a per-user corepack
# cache.
RUN npm install -g "$(node -p "require('/opt/agency-relay-pins/package.json').packageManager.split('+')[0]")"

# Playwright browsers (chromium + webkit) and their OS dependencies, into a
# shared world-readable path.
RUN npx -y "playwright@$(node -p "require('/opt/agency-relay-pins/package.json').devDependencies['@playwright/test']")" \
      install --with-deps chromium webkit

USER ubuntu
