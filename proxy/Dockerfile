# Built from the repository root: docker build -f proxy/Dockerfile .
# Dependencies are JavaScript. Install them on the builder platform, then
# copy them into the target image so ARM64 cross-builds need no emulator.
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
WORKDIR /app
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY proxy/*.ts proxy/
COPY shared shared/
COPY pipeline/lib/railpath.ts pipeline/lib/mercator.ts pipeline/lib/
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "proxy/server.ts"]
