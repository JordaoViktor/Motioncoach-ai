FROM node:22.12.0-alpine AS deps
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/motion-engine/package.json packages/motion-engine/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile

FROM node:22.12.0-alpine AS builder
WORKDIR /repo
RUN corepack enable
ARG API_ORIGIN=http://api:8000
ENV API_ORIGIN=${API_ORIGIN}
COPY --from=deps /repo/node_modules ./node_modules
COPY . .
RUN pnpm install --frozen-lockfile --offline || pnpm install --frozen-lockfile
RUN node tools/setup-assets.mjs
RUN pnpm --filter @motioncoach/web build

FROM node:22.12.0-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S motioncoach && adduser -S motioncoach -G motioncoach
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/apps/web/package.json ./package.json
COPY --from=builder /repo/apps/web/next.config.ts ./next.config.ts
COPY --from=builder /repo/apps/web/.next ./.next
COPY --from=builder /repo/apps/web/public ./public
COPY --from=builder /repo/packages ./packages
USER motioncoach
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
