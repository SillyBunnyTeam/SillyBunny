# SillyBunny: multi-stage build installs devDependencies (including terser) only in the builder stage so the final runtime image stays production-only.
ARG APP_HOME=/home/bun/app

FROM oven/bun:1.4.5-alpine AS builder

ARG APP_HOME

# Node.js runs Webpack and Terser asset builds; gcompat covers glibc-linked helpers.
RUN apk add --no-cache gcompat nodejs

WORKDIR ${APP_HOME}
RUN chown bun:bun ${APP_HOME}

# SillyBunny: copy manifests before app source so code edits reuse the cached layer, and omit --production so devDependencies (terser) install here.
COPY --chown=bun:bun package.json bun.lock .npmrc ./

RUN \
  echo "*** Install Bun build packages ***" && \
  bun install --frozen-lockfile

COPY --chown=bun:bun . ./

# SillyBunny: pre-compile Node-minified public libraries (falling back to docker/build-lib.js) and hashed dist/frontend assets; require terser so a missing package triggers the fallback instead of shipping unminified JS.
# A failed frontend build does not fail the image: dist/frontend is removed so that the server serves public/, and one line names the exit code.
RUN \
  echo "*** Build prebuilt lib.js and dist/frontend assets ***" && \
  if [ -f "./scripts/build-prebuilt-lib.js" ]; then node "./scripts/build-prebuilt-lib.js"; else bun "./docker/build-lib.js"; fi && \
  if [ -f "./scripts/build-frontend-assets.js" ]; then \
    node "./scripts/build-frontend-assets.js" --require-terser || { rc=$?; rm -rf dist/frontend; echo "*** Frontend asset build (node ./scripts/build-frontend-assets.js --require-terser) failed with exit code ${rc}; dist/frontend was removed and the server will serve public/. ***"; }; \
  fi && \
  mkdir -p dist && \
  chown -R bun:bun dist

FROM oven/bun:1.4.5-alpine

# Arguments
# SillyBunny: inherits default from the global ARG APP_HOME above.
ARG APP_HOME

# Install system dependencies
# "Don't rely on the base image for tools; if you call it, you install it." ;)
# SillyBunny: bash runs scripts/sync-quick-image-gen.sh for the manual extension sync, and the Alpine base has none.
RUN apk add --no-cache gcompat tini git git-lfs nodejs npm su-exec shadow dos2unix bash

# Create app directory and set ownership
WORKDIR ${APP_HOME}
RUN chown bun:bun ${APP_HOME}

# Set NODE_ENV to production
ENV NODE_ENV=production
# SillyBunny: lets the Server panel show the Docker install state even when /.dockerenv is absent (e.g. Podman).
ENV SILLYBUNNY_DOCKER=1

# SillyBunny: install dependencies in a dedicated layer before copying app source so code edits reuse the cached layer.
COPY --chown=bun:bun package.json bun.lock .npmrc ./

RUN \
  echo "*** Install Bun packages ***" && \
  bun install --frozen-lockfile --production

# Bundle app source and set ownership
COPY --chown=bun:bun . ./

# SillyBunny: copy prebuilt lib.js and minified dist/frontend assets from the builder stage without shipping devDependencies.
COPY --from=builder --chown=bun:bun ${APP_HOME}/dist ./dist

# Create config directory and link config.yaml. Added hardcoded dirs(constants.js?)
# that must be present for Non-Root Mode and volumeless docker runs.
RUN \
  rm -f "config.yaml" || true && \
  mkdir -p config data plugins public/scripts/extensions/third-party backups && \
  chown -R bun:bun config data plugins public/scripts/extensions/third-party backups && \
  ln -s "./config/config.yaml" "config.yaml"

# Set the entrypoint script and cleanup
RUN \
  echo "*** Cleanup ***" && \
  mv "./docker/docker-entrypoint.sh" "./" && \
  echo "*** Make docker-entrypoint.sh executable ***" && \
  chmod +x "./docker-entrypoint.sh" && \
  echo "*** Convert line endings to Unix format ***" && \
  dos2unix "./docker-entrypoint.sh" && \
  rm -rf "./docker"

# Fix extension repos permissions
RUN git config --global --add safe.directory "*"

EXPOSE 4444

# Ensure proper handling of kernel signals
ENTRYPOINT ["tini", "--", "./docker-entrypoint.sh"]
