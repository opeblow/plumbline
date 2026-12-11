FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV PLUMBLINE_DB=/app/data/plumbline.sqlite
EXPOSE 8787
VOLUME ["/app/data"]
CMD ["node", "server.mjs"]
