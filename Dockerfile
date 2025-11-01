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

# Copy only the bits we need to run
COPY package.json pnpm-lock.yaml* ./
RUN corepack enable && pnpm install --prod --frozen-lockfile --ignore-scripts

COPY --from=build /app/dist ./dist

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/index.js"]
