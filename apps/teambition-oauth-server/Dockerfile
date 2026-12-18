FROM node:24-alpine

WORKDIR /app

COPY dist/server.bundle.js dist/tokenCli.js dist/package.json ./dist/

EXPOSE 3001

CMD ["node", "dist/server.bundle.js"]
