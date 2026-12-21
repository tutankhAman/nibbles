import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";

export const ticket = z.string().regex(/^[a-f0-9]{64}$/);
const frame = z.strictObject({
  ticket: ticket.or(z.literal("")),
  payload: z.string(),
});
type Frame = z.infer<typeof frame>;

const nonceLength = 12;
const tagLength = 16;
const prefix = nonceLength + tagLength;

// Base64url omits padding. Include the nonce and tag before encoding.
export function payloadLimit(plaintextBytes: number) {
  return Math.ceil(((plaintextBytes + prefix) * 4) / 3);
}

// A fresh private descriptor supplies a 256-bit key. Only the nonce, the
// authentication tag and encrypted bytes travel over loopback.
export function channel(token: string, url: URL) {
  const key = Buffer.from(token, "hex");
  const context = (...fields: (string | number)[]) =>
    Buffer.from(JSON.stringify([url.href, ...fields]));
  function seal(text: string, aad: Buffer) {
    const iv = randomBytes(nonceLength);
    const cipher = createCipheriv("aes-256-gcm", key, iv, {
      authTagLength: tagLength,
    });
    cipher.setAAD(aad);
    const bytes = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString(
      "base64url",
    );
  }
  function open(value: unknown, aad: Buffer) {
    if (typeof value !== "string") throw Error();
    const bytes = Buffer.from(value, "base64url");
    if (bytes.length < prefix || bytes.toString("base64url") !== value)
      throw Error();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, nonceLength),
      { authTagLength: tagLength },
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(nonceLength, prefix));
    return Buffer.concat([
      decipher.update(bytes.subarray(prefix)),
      decipher.final(),
    ]).toString("utf8");
  }
  // A response is valid only for its exact request, including the random IV.
  const replyContext = (packet: Frame, status: number) =>
    context("reply", packet.ticket, packet.payload, status);
  return {
    request(body = "", ticket = ""): Frame {
      return { ticket, payload: seal(body, context("request", ticket)) };
    },
    receive(raw: unknown) {
      const packet = frame.parse(raw);
      const body = open(packet.payload, context("request", packet.ticket));
      return { packet, body };
    },
    respond(packet: Frame, status: number, body: string) {
      return seal(body, replyContext(packet, status));
    },
    verify(packet: Frame, status: number, value: unknown) {
      return open(value, replyContext(packet, status));
    },
  };
}

export function challenges(lifetime: number) {
  const issued = new Map<string, number>();
  return {
    issue() {
      const now = performance.now();
      for (const [token, expires] of issued) {
        if (expires > now) break;
        issued.delete(token);
      }
      if (issued.size >= 256) throw Error();
      const value = randomBytes(32).toString("hex");
      issued.set(value, now + lifetime);
      return value;
    },
    consume(value: string) {
      const expires = issued.get(value);
      issued.delete(value);
      return expires !== undefined && expires > performance.now();
    },
  };
}
