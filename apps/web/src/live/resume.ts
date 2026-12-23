import { trustedSeconds } from "../../session-policy";
// The HttpOnly cookie spans loopback ports. Keep its independent CSRF proof
// scoped to this browser origin, and require both on every resume.
const key = "nibbles.dashboard";
const lifetime = trustedSeconds * 1000;

export function remembered() {
  try {
    const entry = localStorage.getItem(key);
    if (!entry) return;
    const [proof, expires] = entry.split(":");
    if (/^[a-f0-9]{64}$/.test(proof) && Number(expires) > Date.now())
      return proof;
    localStorage.removeItem(key);
  } catch {
    // Restricted browsers can still pair and use the current tab.
  }
}

export function remember(proof: string) {
  try {
    localStorage.setItem(key, proof + ":" + (Date.now() + lifetime));
  } catch {
    // Storage is optional.
  }
}

export function forget(proof: string) {
  try {
    // An older tab must not clear a newer pairing.
    if (remembered() === proof) localStorage.removeItem(key);
  } catch {
    // Server-side expiry and sign-out remain authoritative.
  }
}
