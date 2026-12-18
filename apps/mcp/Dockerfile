FROM node:24-alpine

WORKDIR /app

# dist/index.js 构建时仅 external 这两个包（workspace 包已内联），版本由 deploy.sh 从
# package.json 读取后以 --build-arg 注入，避免 package.json 的 workspace:* 进容器
ARG SDK_VERSION=^1.32.0
ARG ZOD_VERSION=^3.25.76

COPY dist ./dist
RUN npm install --no-save --no-package-lock --ignore-scripts \
  @modelcontextprotocol/sdk@${SDK_VERSION} zod@${ZOD_VERSION}

EXPOSE 3002

# 传输与鉴权由 env 决定（stdio 容器无意义，远程部署固定 http）
ENV EASYWORK_TRANSPORT=http
CMD ["node", "dist/index.js"]
