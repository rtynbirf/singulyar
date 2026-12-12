FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 EHC_DATA_DIR=/data
WORKDIR /app
COPY БИБЛИОТЕКИ/ehc/identity-authority/server.mjs ./server.mjs
RUN addgroup -S ehc && adduser -S ehc -G ehc && mkdir -p /data && chown -R ehc:ehc /app /data
USER ehc
EXPOSE 8080
CMD ["node","server.mjs"]
