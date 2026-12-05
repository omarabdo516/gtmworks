# The Plan board Add-on's image (ADR 0045, #1366): its own program, with Node and its database client alone (#1367), run
# as its own container on the install's network with no published port. Built from this folder alone.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
WORKDIR /addon
ENV NODE_ENV=production PORT=8080
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=node:node contract.mjs frames.mjs refused.mjs labels.mjs dates.mjs stickers.mjs files.mjs db.mjs app.mjs server.mjs ./
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node messages ./messages
COPY --chown=node:node public ./public
USER node
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=5s --retries=60 CMD ["node", "-e", "require('net').connect(8080,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"]
CMD ["node", "server.mjs"]
