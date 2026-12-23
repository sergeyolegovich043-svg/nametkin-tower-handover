FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
ENV NODE_ENV=production BIND_ADDRESS=0.0.0.0 PORT=18766
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json config.cjs queue.cjs queue-admin.cjs mail.cjs server.cjs upload.cjs check-smtp.cjs ./
COPY public/ ./public/
RUN install -d -o 10001 -g 10001 -m 0700 /data
USER 10001:10001
EXPOSE 18766
HEALTHCHECK --interval=20s --timeout=4s --start-period=5s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:18766/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","server.cjs"]
