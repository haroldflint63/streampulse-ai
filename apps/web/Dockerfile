# Build from the repository root: docker build -f apps/web/Dockerfile .
# The addresses are written into the page when it is built, so they are build arguments.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages packages
RUN npm ci --workspace web --include-workspace-root
COPY apps/web apps/web
COPY bench/results bench/results
ARG NEXT_PUBLIC_API_BASE=http://localhost:8080
ARG NEXT_PUBLIC_WS_URL=ws://localhost:8080/ws
ARG NEXT_PUBLIC_MEDIA_API=http://localhost:8200
ENV NEXT_PUBLIC_API_BASE=$NEXT_PUBLIC_API_BASE NEXT_PUBLIC_WS_URL=$NEXT_PUBLIC_WS_URL NEXT_PUBLIC_MEDIA_API=$NEXT_PUBLIC_MEDIA_API NEXT_TELEMETRY_DISABLED=1
RUN npm run build:web && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node /app ./
USER node
WORKDIR /app/apps/web
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s CMD wget -qO- http://127.0.0.1:3000/icon.svg || exit 1
CMD ["npx", "next", "start", "-p", "3000"]
