FROM node:24.22.1-trixie-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build
# npm omits devDependencies when NODE_ENV is production; set here only, or the build above would lack them.
RUN NODE_ENV=production npm prune

FROM node:24.22.1-trixie-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# The runtime never calls npm, npx, corepack or yarn.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Root-owned on purpose: the process can read its code but not change it.
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
RUN rm -rf node_modules/@node-rs/argon2-linux-arm64-*
COPY knexfile.cjs ./
COPY db ./db
COPY --from=build /app/dist ./dist

USER node
EXPOSE 3000
CMD ["node", "dist/api.js"]
