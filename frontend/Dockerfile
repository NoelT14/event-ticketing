FROM node:24.22.1-trixie-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts playwright.config.ts ./
COPY public ./public
COPY e2e ./e2e
COPY src ./src
RUN npm run build

# Only the built files, for exporting with BuildKit's local output.
FROM scratch AS dist
COPY --from=build /app/dist /

# The edge: serves dist and proxies /api. The certificate is mounted at runtime, never baked in.
FROM nginxinc/nginx-unprivileged:1.30.6-alpine AS web
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
