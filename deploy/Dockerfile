# Standalone image for hosts outside Vercel. Build after:
#   VITE_GA_MEASUREMENT_ID=... pnpm build && pnpm build:server
# The context only needs build/, dist/, data/ and vercel.json (see deploy/release.sh).
FROM node:26.12.1-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY --chown=node:node build/server.mjs build/server.mjs
COPY --chown=node:node dist dist
COPY --chown=node:node data data
COPY --chown=node:node vercel.json vercel.json
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=8s --start-period=40s --retries=3 \
  CMD node --max-old-space-size=32 -e "require('node:http').get('http://127.0.0.1:3000/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "--max-old-space-size=256", "build/server.mjs"]
