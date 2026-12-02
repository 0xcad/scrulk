FROM node:22-bookworm-slim
WORKDIR /app

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
RUN mkdir /data && chown node:node /data

COPY --chown=node:node server/package.json server/main.js server/share-server.js ./server/
COPY --chown=node:node widget/package.json widget/widget-v1.js widget/widget-v1.css ./widget/

USER node
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s CMD node -e 'fetch("http://127.0.0.1:" + process.env.PORT + "/healthz").then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))'
CMD ["node", "server/main.js"]
