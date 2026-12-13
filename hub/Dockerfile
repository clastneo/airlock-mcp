FROM node:24-alpine

WORKDIR /app

COPY package.json ./
COPY src ./src

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production
ENV PORT=8787
ENV DB_PATH=/data/hub.sqlite

EXPOSE 8787

CMD ["node", "src/server.mjs"]
