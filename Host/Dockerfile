FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
# Bypass SSL verification for restricted proxy/network environments
RUN npm config set strict-ssl false && npm install --strict-ssl=false
COPY . .
RUN npm run build
ARG BUILD_VERSION=""
RUN node -e 'const fs=require("fs");const now=new Date();const kst=new Date(now.getTime()+9*3600000);const p=n=>String(n).padStart(2,"0");const v=process.env.BUILD_VERSION||("v"+kst.getUTCFullYear()+"."+p(kst.getUTCMonth()+1)+"."+p(kst.getUTCDate())+"-"+p(kst.getUTCHours())+p(kst.getUTCMinutes()));fs.writeFileSync("/app/build-info.json",JSON.stringify({version:v,builtAt:now.toISOString(),variant:"alpine"})+"\n");'

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOSTNAME="0.0.0.0"
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/entrypoint.sh ./entrypoint.sh
COPY --from=builder /app/build-info.json ./build-info.json
RUN chmod +x ./entrypoint.sh

COPY docker-compose.yml /example/docker-compose.yml

EXPOSE 3000
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node", "server.js"]
