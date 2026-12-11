#!/usr/bin/env bash
# ============================================================================
# SERVER SETUP: one time, as root, on the VPS that already runs Astrylx and DocuneX
#
#     scp deploy/server-setup.sh root@200.97.185.104:/root/docsays-setup.sh
#     ssh -t root@200.97.185.104 bash /root/docsays-setup.sh
#
# Safe to re-run: every step checks before it changes anything. It pauses for
# you to add the GitHub deploy key and to type the Groq key, and prints the one
# secret GitHub Actions needs at the end.
#
# Only the Docsays API runs here; the web app is on Vercel
# (https://docsays-nu.vercel.app) and forwards /api/* to https://docsays-api.astrylx.com.
#
# It reuses the `deploy` user, Node, pm2, Docker, nginx and certbot that the
# Astrylx setup installed, and does not touch Astrylx, DocuneX or their databases.
# Docsays listens on 127.0.0.1:4310 (API) and 127.0.0.1:5442 (its own Postgres).
# ============================================================================
set -euo pipefail

REPO_SSH=git@github-docsays:MeczBoyOP/DocSays.git
DOMAIN=docsays-api.astrylx.com
WEB_ORIGIN=https://docsays-nu.vercel.app
SERVER_IP=200.97.185.104
ROOT=/var/www/docsays
DB_DIR=/opt/docsays-postgres
DEPLOY_HOME=/home/deploy
API_PORT=4310
DB_PORT=5442
PNPM_VERSION=12.26.0

step() { printf '\n\033[1;34m[%s]\033[0m %s\n' "$1" "$2"; }
as_deploy() { sudo -u deploy -H bash -lc "$*"; }

[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
id deploy >/dev/null 2>&1 || { echo "The deploy user is missing: run the Astrylx server setup first."; exit 1; }

# --------------------------------------------------------------------------
step 1 "Prerequisites"
# On a first run, Docsays's ports must be free (on a re-run they're Docsays's own).
if [ ! -f "$DB_DIR/docker-compose.yml" ]; then
    for port in $API_PORT $DB_PORT; do
        if ss -ltnH "sport = :$port" | grep -q .; then
            echo "Port $port is already in use:"; ss -ltnp "sport = :$port"; exit 1
        fi
    done
fi
docker compose version >/dev/null || { echo "Docker with the compose plugin is needed."; exit 1; }
as_deploy 'node -v && pm2 -v >/dev/null' ||
    { echo "Node and pm2 are needed for the deploy user: run the Astrylx server setup first."; exit 1; }
as_deploy 'node -e "process.exit(+process.versions.node.split(\".\")[0] >= 22 ? 0 : 1)"' ||
    { echo "Node 22 or newer is needed."; exit 1; }
if [ "$(as_deploy 'pnpm -v 2>/dev/null' || true)" != "$PNPM_VERSION" ]; then
    npm install -g "pnpm@$PNPM_VERSION" >/dev/null
fi
as_deploy 'echo "pnpm $(pnpm -v)"'
# The API keeps two small local models in memory, and each file is parsed in its own
# process with a 1 GB limit. About 2 GB free is comfortable.
free -h | head -2

# --------------------------------------------------------------------------
step 2 "GitHub access for the server (read-only deploy key)"
mkdir -p "$ROOT/shared/models" "$ROOT/releases"
chown -R deploy:deploy "$ROOT"
KEY="$DEPLOY_HOME/.ssh/github_docsays"
if [ ! -f "$KEY" ]; then
    # GitHub deploy keys are per repository, so Docsays gets its own key under a host alias.
    as_deploy "mkdir -p ~/.ssh && chmod 700 ~/.ssh && ssh-keygen -q -t ed25519 -N '' -C docsays-server -f $KEY"
    as_deploy "cat >> ~/.ssh/config <<CFG

Host github-docsays
    HostName github.com
    IdentityFile $KEY
    IdentitiesOnly yes
CFG
chmod 600 ~/.ssh/config && (grep -q '^github.com ' ~/.ssh/known_hosts 2>/dev/null || ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null)"
fi
if [ ! -d "$ROOT/repo/.git" ]; then
    echo
    echo "Add this key in GitHub: MeczBoyOP/DocSays → Settings → Deploy keys → Add deploy key"
    echo "Title: docsays-server    Allow write access: leave UNticked"
    echo
    cat "$KEY.pub"
    echo
    read -rp "Press Enter once the key is added… "
    as_deploy "git clone --quiet $REPO_SSH $ROOT/repo"
fi
as_deploy "git -C $ROOT/repo fetch --quiet origin main && git -C $ROOT/repo log --oneline -1 origin/main"

# --------------------------------------------------------------------------
step 3 "Postgres with pgvector, on 127.0.0.1:$DB_PORT only"
install -d -m 700 "$DB_DIR"
if [ ! -f "$DB_DIR/.env" ]; then
    install -m 600 /dev/null "$DB_DIR/.env"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >"$DB_DIR/.env"
fi
as_deploy "git -C $ROOT/repo show origin/main:deploy/postgres/docker-compose.yml" >"$DB_DIR/docker-compose.yml"
docker compose -f "$DB_DIR/docker-compose.yml" --env-file "$DB_DIR/.env" up -d
for _ in $(seq 1 60); do
    docker exec docsays-postgres pg_isready -U postgres -d docsays >/dev/null 2>&1 && break
    sleep 2
done
docker exec docsays-postgres psql -U postgres -d docsays -Atc \
    "SELECT 'database docsays ready, pgvector ' || default_version FROM pg_available_extensions WHERE name = 'vector'"

# --------------------------------------------------------------------------
step 4 "Production settings"
ENV_FILE="$ROOT/shared/api.env"
if [ ! -f "$ENV_FILE" ]; then
    PG_PW=$(grep '^POSTGRES_PASSWORD=' "$DB_DIR/.env" | cut -d= -f2-)
    APP_PW=$(openssl rand -hex 24)
    echo "Groq key (https://console.groq.com/keys). Paste it and press Enter; leave blank to add later (input is hidden)."
    read -rsp "GROQ_API_KEY: " GROQ; echo
    install -o deploy -g deploy -m 600 /dev/null "$ENV_FILE"
    cat >"$ENV_FILE" <<ENV
# Production settings for the Docsays API. Never commit this file.
# After editing, run /usr/local/bin/docsays-deploy (or push to main) to apply.
NODE_ENV=production
API_PORT=$API_PORT

# Owner connection: migrations only. The API drops it from its environment once they ran.
MIGRATION_DATABASE_URL=postgres://postgres:$PG_PW@127.0.0.1:$DB_PORT/docsays
# The API itself: docsays_app owns nothing and cannot bypass row-level security.
# The migration runner creates the role and sets this password.
DATABASE_URL=postgres://docsays_app:$APP_PW@127.0.0.1:$DB_PORT/docsays

# The web app on Vercel, exactly (no trailing slash). Add more with commas.
WEB_ORIGIN=$WEB_ORIGIN
COOKIE_SECURE=true
# nginx sets X-Forwarded-For to its caller (Vercel); trust that one hop. DECISIONS D55.
TRUST_PROXY=1

MODEL_CACHE_DIR=$ROOT/shared/models
GROQ_API_KEY=$GROQ
ENV
    unset PG_PW APP_PW GROQ
    echo "Created $ENV_FILE"
else
    echo "$ENV_FILE already exists: left as it is"
fi

# --------------------------------------------------------------------------
step 5 "Deploy wrapper"
# Always runs the deploy.sh from the newest commit, so changes to the deploy
# script ship with the push that makes them.
cat >/usr/local/bin/docsays-deploy <<'WRAP'
#!/usr/bin/env bash
set -euo pipefail
git -C /var/www/docsays/repo fetch --quiet origin main
git -C /var/www/docsays/repo show origin/main:deploy/deploy.sh > /tmp/docsays-deploy.sh
exec bash /tmp/docsays-deploy.sh
WRAP
chmod 755 /usr/local/bin/docsays-deploy

# --------------------------------------------------------------------------
step 6 "First deploy (downloads the local models: the first run takes a few minutes)"
as_deploy /usr/local/bin/docsays-deploy

# --------------------------------------------------------------------------
step 7 "nginx and HTTPS for $DOMAIN"
if [ ! -f /etc/nginx/sites-available/docsays-api ]; then
    install -m 644 "$ROOT/current/deploy/nginx/docsays-api.conf" /etc/nginx/sites-available/docsays-api
    ln -sfn /etc/nginx/sites-available/docsays-api /etc/nginx/sites-enabled/docsays-api
fi
nginx -t && systemctl reload nginx
if [ "$(getent hosts $DOMAIN | awk '{print $1}')" = "$SERVER_IP" ]; then
    certbot --nginx --non-interactive --redirect -d "$DOMAIN" --agree-tos --register-unsafely-without-email || true
else
    echo "$DOMAIN does not point here yet. Add an A record $DOMAIN → $SERVER_IP, then run:"
    echo "  certbot --nginx --redirect -d $DOMAIN"
fi

# --------------------------------------------------------------------------
step 8 "GitHub Actions key (can only run the Docsays deploy)"
GHA="$DEPLOY_HOME/.ssh/gha_docsays"
if [ ! -f "$GHA" ]; then
    as_deploy "ssh-keygen -q -t ed25519 -N '' -C github-actions-docsays -f $GHA"
    echo "command=\"/usr/local/bin/docsays-deploy\",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty $(cat "$GHA.pub")" \
        >>"$DEPLOY_HOME/.ssh/authorized_keys"
    chown deploy:deploy "$DEPLOY_HOME/.ssh/authorized_keys"
fi
echo
echo "Add this as a secret in GitHub: MeczBoyOP/DocSays → Settings → Secrets and variables → Actions"
echo "→ New repository secret. Name: DEPLOY_SSH_KEY   Value: everything between the lines below."
echo "----------------------------------------------------------------------"
cat "$GHA"
echo "----------------------------------------------------------------------"
echo "Then delete it from this terminal's scrollback."
echo
echo "Last step, in Vercel: the docsays project → Settings → Environment Variables:"
echo "  API_INTERNAL_URL = https://$DOMAIN"
echo "then redeploy (rewrites are fixed at build time)."
echo "Setup complete. Check: curl https://$DOMAIN/api/health"
