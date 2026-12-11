/* pm2 process for the Docsays API. `current` is a symlink to the live release, so a
   reload starts the API in whichever release deploy.sh just switched to.
   Bound to 127.0.0.1 (API_PORT in shared/api.env): only nginx talks to it.
   Settings and keys come from shared/api.env, linked into each release as .env.
   The web app is not here: it runs on Vercel and forwards /api/* to this server. */
module.exports = {
    apps: [
        {
            name: 'docsays-api',
            cwd: '/var/www/docsays/current/api',
            script: 'dist/server.js',
            env: { NODE_ENV: 'production' },
            // The local embedding and reranking models live in this process.
            max_memory_restart: '2G',
            // The API shuts down cleanly on SIGTERM; give it time before pm2 kills it.
            kill_timeout: 20000,
        },
    ],
};
