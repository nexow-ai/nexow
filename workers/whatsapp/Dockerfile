# The WhatsApp socket host: a plain Node process (no Nuxt) that keeps the linked devices'
# sockets open. Node 24 runs the TypeScript directly (type stripping).
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY service ./service
EXPOSE 3000
CMD ["node", "--experimental-strip-types", "service/server.ts"]
