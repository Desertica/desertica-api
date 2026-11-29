# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app /app
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npx prisma generate && npm run build

FROM node:22-bookworm-slim AS runner
ARG TARGETARCH
WORKDIR /app
ENV NODE_ENV=production
# Tectonic compone los PDF de los documentos legales (LaTeX). Binario estático; su caché de paquetes va
# en la imagen (se llena abajo) y en ejecución compila sin red (`--only-cached`). Suma unos 85 MB.
ENV XDG_CACHE_HOME=/opt/tectonic-cache
ARG TECTONIC_VERSION=0.17.0
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && case "$TARGETARCH" in arm64) arch=aarch64 ;; *) arch=x86_64 ;; esac \
 && curl -fsSL "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/tectonic-${TECTONIC_VERSION}-${arch}-unknown-linux-musl.tar.gz" \
    | tar -xz -C /usr/local/bin tectonic \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY --chown=node:node package.json package-lock.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node assets ./assets
# Descarga y guarda los paquetes LaTeX que usa la plantilla (mismo código que en ejecución).
RUN node dist/modules/compliance/legal-pdf/warm-tectonic.js && chown -R node:node /opt/tectonic-cache
# `npm run prisma:seed` (first deploy) runs prisma/seed.ts with tsx, which imports the generated client and the roles from src.
COPY --from=build --chown=node:node /app/src ./src
# Sin devDependencies; `prisma`, `dotenv` y `tsx` son dependencias porque el despliegue corre `prisma migrate deploy` y el seed.
RUN npm prune --omit=dev --ignore-scripts
# Directorio de los comprobantes (DOCUMENT_STORAGE_DIR por defecto): debe existir y ser del usuario `node`.
RUN mkdir -p /app/storage/documents && chown -R node:node /app/storage
# Sin root: la imagen corre como el usuario `node` (uid 1000).
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
