FROM node:22-alpine
ENV NODE_ENV=production PORT=8081 \
    EHC_IDENTITY_REPLAY_DIR=/data/replay \
    EHC_CONSENT_JOURNAL_PATH=/data/consent.json \
    EHC_EXECUTION_JOURNAL_PATH=/data/execution.json
WORKDIR /app
COPY БИБЛИОТЕКИ/ehc/providers ./БИБЛИОТЕКИ/ehc/providers
COPY БИБЛИОТЕКИ/ehc/identity-authority/browser-client ./БИБЛИОТЕКИ/ehc/identity-authority/browser-client
RUN addgroup -S ehc && adduser -S ehc -G ehc && mkdir -p /data && chown -R ehc:ehc /app /data
USER ehc
EXPOSE 8081
CMD ["node","БИБЛИОТЕКИ/ehc/identity-authority/browser-client/gateway-server.mjs"]
