# syntax=docker/dockerfile:1

# ---- 构建：编译 Server（tsc）和 Dashboard（vite） ----
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY dashboard/package.json dashboard/
RUN npm ci
COPY . .
RUN npm run build

# ---- 运行：只带 Server 的生产依赖 + 两份构建产物 ----
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY dashboard/package.json dashboard/
RUN npm ci --omit=dev --workspace server && npm cache clean --force
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/dashboard/dist dashboard/dist

ENV PORT=8082 \
    HOST=0.0.0.0 \
    DATABASE_PATH=/data/observe.db
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8082
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8082)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/dist/src/main.js"]
