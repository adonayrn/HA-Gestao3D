FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-slim
ENV NODE_ENV=production HOST=0.0.0.0 DB_PATH=/app/dados/gestao3d.sqlite
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY compartilhado ./compartilhado
COPY servidor ./servidor
COPY scripts/link-acesso.ts ./scripts/
RUN mkdir dados && chown node:node dados
USER node
VOLUME /app/dados
EXPOSE 3000
HEALTHCHECK CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/saude').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "servidor/index.ts"]
