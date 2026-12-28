FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
USER node
ENV HOST=0.0.0.0 PORT=4310
EXPOSE 4310
CMD ["node", "server/index.js"]
