# Munster U16 Cup - single always-on Node process.
# Build:  docker build -t u16cup .
# Run:    docker run -p 3000:3000 -v u16cup-data:/data --env-file .env -e NODE_ENV=production u16cup

FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    TZ=Europe/Dublin

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js competition.json ./
COPY src ./src
COPY views ./views
COPY public ./public
COPY scripts ./scripts

# Persistent data lives in /data - mount a volume/persistent disk here.
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
