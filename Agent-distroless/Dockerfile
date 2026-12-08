FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
# Bypass SSL verification for restricted proxy/network environments
RUN npm config set strict-ssl false && npm install --strict-ssl=false --production
COPY . .

ARG BUILD_VERSION=""
RUN node -e 'const fs=require("fs");const now=new Date();const kst=new Date(now.getTime()+9*3600000);const p=n=>String(n).padStart(2,"0");const v=process.env.BUILD_VERSION||("v"+kst.getUTCFullYear()+"."+p(kst.getUTCMonth()+1)+"."+p(kst.getUTCDate())+"-"+p(kst.getUTCHours())+p(kst.getUTCMinutes()));fs.writeFileSync("/app/build-info.json",JSON.stringify({version:v,builtAt:now.toISOString(),variant:"distroless"})+"\n");'

FROM gcr.io/distroless/nodejs20-debian11
WORKDIR /app
COPY --from=builder /app ./
COPY docker-compose.yml /example/docker-compose.yml
EXPOSE 9000
ENV NODE_ENV=production
ENV PORT=9000
ENV AGENT_SECRET_TOKEN="1"
CMD ["src/index.js"]
