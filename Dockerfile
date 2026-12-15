FROM node:22-alpine
WORKDIR /app
COPY СВЯЗЬ/SINGULYAR-LINK-0.5.3/package*.json ./
RUN npm ci --omit=dev
COPY СВЯЗЬ/SINGULYAR-LINK-0.5.3/ ./
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "server/index.mjs"]
