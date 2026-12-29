# The published ComplyOS relay image (ghcr.io/<owner>/complyos-relay). Built from the repository root:
#   docker build -f relay/image/Dockerfile -t complyos-relay .
# It holds only the relay, the connectors and the four database drivers they need. Settings come from
# relay.env at run time; nothing customer-specific is baked in.
FROM node:24-bookworm-slim
WORKDIR /relay
COPY package.json /tmp/full-package.json
RUN node -e 'const all=require("/tmp/full-package.json").dependencies; const want=["csv-parse","mssql","mysql2","pg"]; require("fs").writeFileSync("package.json", JSON.stringify({name:"complyos-relay",private:true,type:"module",dependencies:Object.fromEntries(want.map(d=>[d,all[d]]))},null,2))' \
 && npm install --omit=dev --no-audit --no-fund && npm cache clean --force && rm /tmp/full-package.json
COPY relay ./relay
COPY connectors ./connectors
COPY lib ./lib
COPY packages ./packages
COPY collectors/content_scan.py ./collectors/content_scan.py
RUN mkdir -p /state && chown node:node /state
USER node
LABEL org.opencontainers.image.title="ComplyOS relay" org.opencontainers.image.description="Read-only checks inside your network; uploads counts and settings, never data values."
CMD ["node", "relay/scheduled.mjs"]
