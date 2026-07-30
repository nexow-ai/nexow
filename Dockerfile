# syntax=docker/dockerfile:1

# Nuxt/Nitro production image running on Bun.
# Build with the Bun preset (not cloudflare_module):
#   docker build \
#     --build-arg NUXT_PUBLIC_SUPABASE_URL=… \
#     --build-arg NUXT_PUBLIC_SUPABASE_KEY=… \
#     -t nexow .
# Run (server secrets via -e / --env-file; public Supabase is inlined at build):
#   docker run --rm -p 3000:3000 --env-file .env nexow

FROM oven/bun:1-alpine AS build
WORKDIR /app

# Public Supabase config is inlined into the client bundle (ssr:false routes).
# Empty values fail the production build on purpose — see nuxt.config.ts.
ARG NUXT_PUBLIC_SUPABASE_URL
ARG NUXT_PUBLIC_SUPABASE_KEY
ENV NUXT_PUBLIC_SUPABASE_URL=$NUXT_PUBLIC_SUPABASE_URL \
    NUXT_PUBLIC_SUPABASE_KEY=$NUXT_PUBLIC_SUPABASE_KEY

COPY package.json bun.lock ./
# Skip lifecycle scripts: husky needs .git; nuxt prepare needs the full tree.
RUN bun install --frozen-lockfile --ignore-scripts

COPY . .
RUN bunx nuxt prepare \
 && bun run build:bun

FROM oven/bun:1-alpine AS production
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    NITRO_HOST=0.0.0.0 \
    NITRO_PORT=3000

COPY --from=build --chown=bun:bun /app/.output ./.output

USER bun
EXPOSE 3000
CMD ["bun", "--bun", "run", ".output/server/index.mjs"]
