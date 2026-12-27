FROM node:26.15.1-alpine

RUN apk add --no-cache ffmpeg libstdc++ yt-dlp
RUN npm install --global npm@12.2.3 --no-audit --no-fund

WORKDIR /app
ENV NODE_ENV=production BOT_DB_PATH=/data/database.db

COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY --chown=node:node . .
RUN mkdir -p /data /app/Sessions && chown -R node:node /data /app/Sessions
USER node

VOLUME ["/data", "/app/Sessions"]
CMD ["npm", "start", "--", "--qr"]
