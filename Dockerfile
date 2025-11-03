# ---- build stage ----
FROM node:22-alpine AS build
WORKDIR /app

# Enable corepack & pnpm (respects "packageManager" from package.json)
RUN corepack enable

# Copy only manifests first for better layer caching
COPY package.json pnpm-lock.yaml* ./

# Install deps (no scripts) using pnpm, fail if lock is out of sync
RUN pnpm install --frozen-lockfile --ignore-scripts

# Copy sources and build
COPY tsconfig.json ./
COPY src ./src
RUN pnpm run build

# ---- runtime stage ----
FROM node:22-alpine AS runtime
WORKDIR /app

# --- version/build metadata ---
ARG APP_VERSION=0.0.0
ARG GIT_SHA=dev
ARG BUILD_DATE=unknown

ENV APP_VERSION=${APP_VERSION}
ENV GIT_SHA=${GIT_SHA}
ENV BUILD_DATE=${BUILD_DATE}

# Helpful OCI labels
LABEL org.opencontainers.image.title="awx-ntfy-relay" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.created="${BUILD_DATE}"

# Copy only the bits we need to run
COPY package.json pnpm-lock.yaml* ./
RUN corepack enable && pnpm install --prod --frozen-lockfile --ignore-scripts

COPY --from=build /app/dist ./dist

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/index.js"]
