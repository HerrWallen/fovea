# --- Steg 1: Bygg frontend (React/Vite) och backend (TypeScript/Fastify) ---
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/

RUN npm ci

COPY CHANGELOG.md ./
COPY server ./server
COPY web ./web

RUN npm run build

# --- Steg 2: Lättviktig produktionsimage ---
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
ENV STATIC_DIR=/app/web/dist

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/

RUN npm ci --omit=dev --workspace server && npm cache clean --force

COPY LICENSE THIRD-PARTY-NOTICES ./
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/web/dist ./web/dist

# Kör aldrig som root som standard (kan överstyras med user: "<UID>:<GID>" i compose.yaml)
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/dist/index.js"]
