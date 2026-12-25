FROM node:20-alpine
WORKDIR /app
COPY package.json server.js index.html ./
COPY data ./data
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
