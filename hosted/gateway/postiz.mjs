// The few Postiz calls the sign-up service makes itself. Customers never see
// Postiz or its keys.
import { createHmac } from "node:crypto";

const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");

/** Postiz's /enterprise routes take their input as a token signed with its JWT_SECRET. */
export function sign(payload, secret) {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ ...payload, iat: Math.floor(Date.now() / 1000) })}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

export class Postiz {
  constructor({ url, jwtSecret }) {
    this.url = url.replace(/\/+$/, "");
    this.jwtSecret = jwtSecret;
  }

  async #enterprise(path, payload) {
    const res = await fetch(`${this.url}/enterprise/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ params: sign(payload, this.jwtSecret) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Postiz ${path}: ${res.status}`);
    return res.json();
  }

  /** A separate Postiz organisation for one group, with its own key. */
  async createOrganisation(groupId, name) {
    // An address that can't receive mail: Postiz would otherwise make one up at postiz.com.
    const org = await this.#enterprise("create-user", { id: groupId, name, saasName: "dailydose", email: `${groupId}@customers.invalid` });
    if (!org?.id || !org?.apiKey) throw new Error("Postiz didn't create the organisation");
    return { orgId: org.id, apiKey: org.apiKey };
  }

  async #public(apiKey, path, init = {}) {
    const res = await fetch(`${this.url}/public/v1/${path}`, {
      ...init,
      headers: { authorization: apiKey, "content-type": "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Postiz ${path}: ${res.status}`);
    return res.json();
  }

  /** A page where the owner signs in to Instagram, TikTok and so on. */
  async connectLink(apiKey, integration, redirectUrl) {
    return (await this.#public(apiKey, "integrations/connect", { method: "POST", body: JSON.stringify({ integration, redirectUrl }) })).url;
  }
  accounts(apiKey) {
    return this.#public(apiKey, "integrations");
  }
  deleteAccount(apiKey, id) {
    return this.#enterprise("delete-channel", { apiKey, id });
  }
}
