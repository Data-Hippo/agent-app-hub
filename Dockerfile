FROM oven/bun:1.2-debian

RUN apt-get update -qq && \
    apt-get install -y -qq git python3 ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /opt/agent-app-hub
COPY hub ./hub
COPY bin ./bin
COPY templates ./templates
COPY examples ./examples

RUN chmod +x /opt/agent-app-hub/bin/agent-app-hub /opt/agent-app-hub/bin/agent-app-hub-release && \
    ln -sf /opt/agent-app-hub/bin/agent-app-hub /usr/local/bin/agent-app-hub && \
    ln -sf /opt/agent-app-hub/bin/agent-app-hub-release /usr/local/bin/agent-app-hub-release && \
    cd /opt/agent-app-hub/hub && bun install --no-progress

RUN mkdir -p /srv/agent-app-hub/repo/apps /srv/agent-app-hub/projects /srv/agent-app-hub/data /srv/agent-app-hub/.env/apps && \
    cp -a /opt/agent-app-hub/templates /srv/agent-app-hub/repo/templates && \
    cp -a /opt/agent-app-hub/examples/catalog/apps/. /srv/agent-app-hub/repo/apps/ && \
    cd /srv/agent-app-hub/repo && git init -b main && git add . && \
    git -c "user.name=Agent App Hub" -c "user.email=agent-app-hub@localhost" commit -m "Seed local preview catalog"

ENV AGENT_APP_HUB_ROOT=/srv/agent-app-hub \
    AGENT_APP_HUB_HOST=0.0.0.0 \
    AGENT_APP_HUB_PORT=3000 \
    AGENT_APP_HUB_DOMAIN=localhost:3000 \
    AGENT_APP_HUB_ROUTING_MODE=path \
    AGENT_APP_HUB_SCHEME=http \
    AGENT_APP_HUB_AUTH_MODE=dev \
    AGENT_APP_HUB_DB_BACKEND=none \
    AGENT_APP_HUB_HERDR_BIN=/bin/bash \
    AGENT_APP_HUB_FEATURE_HERDR=true \
    AGENT_APP_HUB_FEATURE_TURSO=false \
    AGENT_APP_HUB_FEATURE_SHARE=false \
    AGENT_APP_HUB_FEATURE_AGENT_API=true

EXPOSE 3000
CMD ["bun", "run", "/opt/agent-app-hub/hub/src/index.ts"]
