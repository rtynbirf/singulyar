# SINGULYAR TURN relay: operator runbook

This is a deployment template, not a claim that a public relay is already running.
A working relay requires a routable host, firewall rules, DNS, secret injection and a live two-client acceptance test.

## 1. Prepare the host

- Allocate a public IPv4 address (or configure a tested IPv6 deployment).
- Create DNS name such as `turn.example.org`.
- Open UDP and TCP 3478, plus UDP 49160-49200 in the host firewall and cloud security group.
- Set `TURN_REALM`, `TURN_LISTENING_IP`, `TURN_RELAY_IP`, and `TURN_EXTERNAL_IP`.
- Inject a high-entropy `TURN_STATIC_AUTH_SECRET` from the deployment secret manager. It must be identical to LINK's `TURN_SECRET`; never place it in source control.

## 2. Start coturn

From this directory:

```sh
docker compose up -d
docker compose logs -f coturn
```

The compose service uses coturn REST authentication (`use-auth-secret`). LINK issues short-lived credentials through `/config`; configure LINK with:

```sh
TURN_URL=turn:turn.example.org:3478?transport=udp
TURN_SECRET=<same secret injected into coturn>
TURN_CREDENTIAL_TTL_MS=300000
```

Do not expose LINK's `TURN_SECRET` in browser code, logs, URLs, or client-visible static configuration. The client receives only short-lived username/credential pairs.

## 3. Prove relay use (not merely credential issuance)

1. Fetch LINK `/config` over the deployed HTTPS endpoint and confirm a TURN URL, username, credential and expiry metadata are present. Do not log the credential.
2. On two independent networks (for example, mobile data and a separate broadband connection), create a two-client session with `iceTransportPolicy: "relay"` in the acceptance harness.
3. Wait for a nominated ICE candidate pair and inspect `RTCPeerConnection.getStats()`. Both clients must report a selected pair whose local candidate type is `relay` (or the relevant remote candidate is relay, depending on which side is inspected).
4. Exchange a uniquely identifiable payload in both directions and verify the receiver acknowledges the exact message ID and content hash.
5. Interrupt one client's network, restore it, and verify ICE restart/reconnect followed by a fresh acknowledged payload.
6. Repeat with expired credentials; the relay allocation must fail clearly, then succeed after fetching fresh credentials.

A green signaling WebSocket, a valid HMAC, or an ICE connection over host/srflx candidates is NOT proof that TURN is carrying traffic. Record selected candidate-pair stats and the application-level acknowledgements.

## 4. Operational checks

- Monitor coturn allocation and authentication failures without recording credentials.
- Keep the relay port range aligned across coturn and firewalls.
- Rotate the shared secret as a coordinated coturn + LINK deployment; old credentials stop working.
- Use TLS/WSS for signaling. TURN/TLS is not enabled by this UDP-first template; add it only with certificates and a separate live acceptance run.
- Treat this deployment as unverified until the two-network relay acceptance above passes.
