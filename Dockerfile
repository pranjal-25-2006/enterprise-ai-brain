FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p var && chown node var
USER node
ENV HOST=0.0.0.0 PORT=4310
EXPOSE 4310
VOLUME /app/var
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
