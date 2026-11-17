# One image: the Fastify API with the built web app, and the Daily Episode
# command (same image, different command), which needs ffmpeg 6.1 or later.
# The official node image from AWS's mirror of Docker Hub: CodeBuild's shared addresses hit Docker Hub's pull limit.
FROM public.ecr.aws/docker/library/node:22-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY apps/api/package.json apps/api/
COPY apps/mission-control/package.json apps/mission-control/
COPY packages/domain/package.json packages/domain/
COPY packages/application/package.json packages/application/
COPY packages/postgres/package.json packages/postgres/
COPY packages/environment-gateway/package.json packages/environment-gateway/
COPY packages/episodes/package.json packages/episodes/
COPY packages/hardware-probes/package.json packages/hardware-probes/
COPY packages/test-support/package.json packages/test-support/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev && chmod -R a+rX artifacts packages apps

FROM public.ecr.aws/docker/library/node:22-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=3000 \
    NODE_EXTRA_CA_CERTS=/app/infra/supabase/prod-ca-2021.crt
WORKDIR /app
# Set the modes explicitly: CodeBuild's builder left the certificate unreadable to `node`
# ("Ignoring extra certs ... Permission denied"), so every database connection failed.
COPY infra/supabase/prod-ca-2021.crt infra/supabase/
RUN chmod 755 /app/infra /app/infra/supabase && chmod 444 /app/infra/supabase/prod-ca-2021.crt
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/artifacts artifacts
COPY --from=build /app/packages packages
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/mission-control/dist apps/mission-control/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/server.js"]
