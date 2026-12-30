# Digest do índice, que serve amd64 e arm64: docker buildx imagetools inspect node:26-slim
FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY servidor ./servidor
COPY compartilhado ./compartilhado
COPY dist ./dist
RUN chmod -R a+rX /app/servidor /app/compartilhado /app/dist
EXPOSE 3000
HEALTHCHECK --start-period=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/saude').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Sem USER: só o root lê as opções. O processo passa para `node` antes de abrir o banco e a porta.
CMD ["node", "servidor/ha.ts"]
