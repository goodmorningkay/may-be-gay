FROM node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90
WORKDIR /service
COPY server.mts ./
ENV LASTFM_HOST=0.0.0.0
USER node
EXPOSE 8080
CMD ["node", "server.mts"]
