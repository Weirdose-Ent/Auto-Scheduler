// Who the customers are: groups, the people in them, and one-time codes.
// Tokens and codes are kept only as hashes; each group's Postiz key is encrypted.
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

/** No 0/O or 1/I/L, so a code read out loud or retyped can't be mistaken. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const DAY = 86_400_000;

export const hash = (s) => createHash("sha256").update(s).digest("hex");
export const newToken = () => "dd_" + randomBytes(32).toString("base64url");

/** e.g. HOST-ABCD-EFGH-JKMN-PQRS (about 79 bits). */
export function newCode(kind) {
  const chars = Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${kind === "beta" ? "HOST" : "JOIN"}-${chars.match(/.{4}/g).join("-")}`;
}
export const cleanCode = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "group";
}

export class Store {
  constructor(file, secretKey) {
    if (secretKey?.length !== 32) throw new Error("GATEWAY_KEY must be 32 bytes, base64 (openssl rand -base64 32)");
    this.secretKey = secretKey;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL,
        org_id TEXT NOT NULL UNIQUE, api_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        name TEXT NOT NULL, email TEXT, role TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS people_group ON people(group_id);
      CREATE TABLE IF NOT EXISTS codes (
        hash TEXT PRIMARY KEY, kind TEXT NOT NULL,
        group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
        note TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
    `);
  }

  seal(text) {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.secretKey, iv);
    const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
  }
  unseal(sealed) {
    const b = Buffer.from(sealed, "base64");
    const d = createDecipheriv("aes-256-gcm", this.secretKey, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  }

  createCode(kind, { groupId = null, note = null, days = 7 } = {}) {
    const code = newCode(kind);
    const now = Date.now();
    this.db.prepare("INSERT INTO codes (hash, kind, group_id, note, created_at, expires_at) VALUES (?,?,?,?,?,?)")
      .run(hash(cleanCode(code)), kind, groupId, note, now, now + days * DAY);
    return { code, expiresAt: now + days * DAY };
  }

  /** Uses up a code. One UPDATE, so two people can't both use it. */
  takeCode(kind, code) {
    const h = hash(cleanCode(code));
    const now = Date.now();
    const r = this.db.prepare("UPDATE codes SET used_at = ? WHERE hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?").run(now, h, kind, now);
    return r.changes === 1 ? this.db.prepare("SELECT * FROM codes WHERE hash = ?").get(h) : null;
  }
  /** Gives a code back when what it was for didn't work out. */
  releaseCode(code) {
    this.db.prepare("UPDATE codes SET used_at = NULL WHERE hash = ?").run(hash(cleanCode(code)));
  }

  createGroup({ id, name, orgId, apiKey }) {
    this.db.prepare("INSERT INTO groups (id, name, slug, org_id, api_key, created_at) VALUES (?,?,?,?,?,?)")
      .run(id, name, slug(name), orgId, this.seal(apiKey), Date.now());
    return this.group(id);
  }
  group(id) {
    return this.db.prepare("SELECT * FROM groups WHERE id = ?").get(id) ?? null;
  }
  groups() {
    return this.db.prepare("SELECT g.*, (SELECT count(*) FROM people p WHERE p.group_id = g.id) AS people FROM groups g ORDER BY created_at").all();
  }
  setStatus(id, status) {
    return this.db.prepare("UPDATE groups SET status = ? WHERE id = ?").run(status, id).changes === 1;
  }
  deleteGroup(id) {
    return this.db.prepare("DELETE FROM groups WHERE id = ?").run(id).changes === 1;
  }

  /** Adds someone and returns their token. It is shown once and never stored. */
  addPerson(groupId, { name, email = null, role }) {
    const token = newToken();
    const id = randomUUID();
    this.db.prepare("INSERT INTO people (id, group_id, name, email, role, token_hash, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(id, groupId, name, email, role, hash(token), Date.now());
    return { id, name, role, token };
  }
  people(groupId) {
    return this.db.prepare("SELECT id, name, role, created_at AS joinedAt FROM people WHERE group_id = ? ORDER BY created_at").all(groupId);
  }
  /** Only ever removes someone from the group given, and never its owner. */
  removePerson(groupId, id) {
    return this.db.prepare("DELETE FROM people WHERE id = ? AND group_id = ? AND role <> 'owner'").run(id, groupId).changes === 1;
  }
  resetToken(personId) {
    const token = newToken();
    return this.db.prepare("UPDATE people SET token_hash = ? WHERE id = ?").run(hash(token), personId).changes === 1 ? token : null;
  }
  /** Who a token belongs to, with their group. Removed people simply aren't found. */
  whoIs(token) {
    if (!token?.startsWith("dd_")) return null;
    const person = this.db.prepare("SELECT id, group_id, name, role FROM people WHERE token_hash = ?").get(hash(token));
    return person ? { person, group: this.group(person.group_id) } : null;
  }
}
