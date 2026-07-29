# x86_64 Linux worker for the electron-linux field campaign. Pinned base, no
# desktop session of its own: the campaign supplies Xvfb and a loopback-only
# fixture server, and the container is always started with --network none.
# The platform is pinned in the file, not left to a build flag: the legacy
# builder silently ignores --platform and would produce a native arm64 worker.
FROM --platform=linux/amd64 node:20-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth dbus-x11 \
      libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 \
      libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxcomposite1 \
      libxdamage1 libxfixes3 libxrandr2 libpango-1.0-0 libcairo2 \
      fonts-liberation ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV ELECTRON_DISABLE_SANDBOX=1
WORKDIR /work
