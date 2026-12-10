# SUCP-enabled LINK deployment packaging

**Image definition:** `Dockerfile.sucp` (repository root)  
**Application:** `СВЯЗЬ/SINGULYAR-LINK-0.7.0`  
**Status:** packaging target; not a production approval.

The existing root `Dockerfile` still targets LINK 0.5.3. Do not use it to deploy the SUCP-enabled 0.7.0 package. Build the explicit image:

```sh
docker build -f Dockerfile.sucp -t singulyar-sucp:candidate .
```

Run it with a persistent host volume and the required store path:

```sh
docker run --detach --name singulyar-sucp \
  --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -e NODE_ENV=production \
  -e PORT=8787 \
  -e SUCP_STORE_PATH=/data/sucp/mailbox.json \
  -v /var/lib/singulyar-sucp:/data \
  singulyar-sucp:candidate
```

The application intentionally refuses to start in production mode when `SUCP_STORE_PATH` is absent. The path must reside on a persistent volume, not the container writable layer. The image exposes HTTP on port 8787; terminate HTTPS/WSS at a reverse proxy, keep the application port private to that proxy, and configure the proxy to forward WebSocket upgrades.

Configure TURN through `TURN_URL`, `TURN_USER`, and `TURN_PASS`. Keep credentials in the deployment secret manager; do not bake them into the image. Native client secrets such as identity seed and journal key are separate from server configuration.

## Known limitations

- The relay mailbox is a JSON snapshot containing opaque ciphertext envelopes and routing metadata. It is not application-layer encrypted.
- A persistent volume is required, but backup/restore, corruption recovery, multi-process locking, global storage quotas, TTL/retention and restore drills are not yet production-validated.
- The production startup guard, WSS-only CSP, HSTS and SUCP publish/sync rate limits are in PR #175; exact-head CI must pass before these are treated as accepted.
- The image health check verifies only `/health`; it does not prove TURN, DataChannel, media or store durability.
- This packaging target is not a substitute for live TLS certificate tests, independent cryptographic audit, real-device tests, load tests or production operations review.
