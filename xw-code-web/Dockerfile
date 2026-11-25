# Build from the xw-code-web directory.
FROM node:22-alpine AS build
WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app/index.html app/vite.config.ts app/tsconfig.json ./
COPY app/LICENSE ./LICENSE
COPY app/THIRD-PARTY-LICENSES ./THIRD-PARTY-LICENSES
COPY app/public ./public
COPY app/src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY app/server ./server
ENV HOST=0.0.0.0 PORT=8080 STATIC_ROOT=/app/dist BACKEND=http://server-server-1:8080
EXPOSE 8080
CMD ["node", "server/serve.mjs"]
