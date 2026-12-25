FROM node:22-alpine
WORKDIR /app
COPY server.mjs store.mjs postiz.mjs admin.mjs ./
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_NO_WARNINGS=1 PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]
