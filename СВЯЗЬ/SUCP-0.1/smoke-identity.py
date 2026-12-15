"""Быстрый смоук Ed25519 (identity.py) против RFC 8032 TEST 1 и node:crypto.

Запуск:  python3 smoke-identity.py
"""
import subprocess
import sys

sys.path.insert(0, ".")
from identity import ed25519_public_key, ed25519_sign, ed25519_verify

RFC_TEST1_SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
RFC_TEST1_PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
RFC_TEST1_SIG = (
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
    "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
)

seed = bytes.fromhex(RFC_TEST1_SEED)
pub = bytes.fromhex(RFC_TEST1_PUB)
sig = bytes.fromhex(RFC_TEST1_SIG)

assert ed25519_public_key(seed) == pub, "pub FAIL"
assert ed25519_sign(seed, b"") == sig, "sig FAIL"
assert ed25519_verify(pub, b"", sig), "verify FAIL"
assert not ed25519_verify(pub, b"x", sig), "verify must reject wrong message"
print("RFC 8032 TEST1: PASS (pub + sig + verify + negative)")

node_code = r"""
const { createPublicKey, verify } = require("crypto");
const pub = Buffer.from(process.argv[1], "hex");
const sig = Buffer.from(process.argv[2], "hex");
const pk = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pub.toString("base64url") }, format: "jwk" });
console.log(verify(null, Buffer.alloc(0), pk, sig));
console.log(verify(null, Buffer.from("x"), pk, sig));
"""
out = subprocess.run(["node", "-e", node_code, RFC_TEST1_PUB, RFC_TEST1_SIG],
                     capture_output=True, text=True, check=True).stdout.split()
assert out == ["true", "false"], f"node cross-check FAIL: {out}"
print("node:crypto cross-check: PASS (OpenSSL подтверждает python-подпись)")
print("SMOKE OK")
