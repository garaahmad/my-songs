FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY server.js index.html ./
ENV NODE_ENV=production DATA_DIR=/data
EXPOSE 10000
CMD ["node", "server.js"]
