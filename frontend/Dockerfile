FROM node:24.22.1-trixie-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts playwright.config.ts ./
COPY public ./public
COPY e2e ./e2e
COPY src ./src
RUN npm run build

# Only the built files. Nothing serves them before Phase 11, which copies them into Nginx.
FROM scratch AS dist
COPY --from=build /app/dist /
