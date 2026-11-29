import type { DatabaseSync } from 'node:sqlite';
import type { AccountStore, StoredAccount, StoredLoginSession } from '../api.js';
import { transaction } from './transaction.js';

const columns = `tenant_id AS tenantId, account_id AS accountId, username,
  password_hash AS passwordHash, external_provider AS externalProvider,
  external_subject AS externalSubject, created_at AS createdAt`;
export function createAccountStore(database: DatabaseSync): AccountStore {
  function insertSession(session: StoredLoginSession, now: string, passwordHash: string | null) {
    database.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(now);
    return (
      database
        .prepare(
          `INSERT INTO account_sessions (token_hash, tenant_id, account_id, expires_at)
      SELECT ?, ?, ?, ? WHERE EXISTS (
        SELECT 1 FROM accounts WHERE tenant_id = ? AND account_id = ? AND password_hash IS ?
      )`,
        )
        .run(
          session.tokenHash,
          session.tenantId,
          session.accountId,
          session.expiresAt,
          session.tenantId,
          session.accountId,
          passwordHash,
        ).changes === 1
    );
  }
  return {
    async create(account) {
      return (
        database
          .prepare(
            `INSERT INTO accounts
        (tenant_id, account_id, username, password_hash, created_at, external_provider, external_subject)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .run(
            account.tenantId,
            account.accountId,
            account.username,
            account.passwordHash,
            account.createdAt,
            account.externalProvider ?? null,
            account.externalSubject ?? null,
          ).changes === 1
      );
    },
    async find(username) {
      return (
        (database
          .prepare(`SELECT ${columns} FROM accounts WHERE username = ?`)
          .get(username) as unknown as StoredAccount) ?? null
      );
    },
    async findExternal(provider, subject) {
      return (
        (database
          .prepare(
            `SELECT ${columns} FROM accounts WHERE external_provider = ? AND external_subject = ?`,
          )
          .get(provider, subject) as unknown as StoredAccount) ?? null
      );
    },
    async get(tenantId, accountId) {
      return (
        (database
          .prepare(`SELECT ${columns} FROM accounts WHERE tenant_id = ? AND account_id = ?`)
          .get(tenantId, accountId) as unknown as StoredAccount) ?? null
      );
    },
    async list() {
      return database
        .prepare(`SELECT ${columns} FROM accounts ORDER BY created_at, account_id`)
        .all() as unknown as StoredAccount[];
    },
    async displayName(tenantId, accountId) {
      const row = database
        .prepare('SELECT display_name FROM account_profiles WHERE tenant_id = ? AND account_id = ?')
        .get(tenantId, accountId);
      return row ? (row['display_name'] as string) : null;
    },
    async avatarDataUrl(tenantId, accountId) {
      const row = database
        .prepare('SELECT data_url FROM account_avatars WHERE tenant_id = ? AND account_id = ?')
        .get(tenantId, accountId);
      return row ? (row['data_url'] as string) : null;
    },
    async setAvatar(tenantId, accountId, dataUrl) {
      database
        .prepare(
          `
        INSERT INTO account_avatars (tenant_id, account_id, data_url) VALUES (?, ?, ?)
        ON CONFLICT (tenant_id, account_id) DO UPDATE SET data_url = excluded.data_url
      `,
        )
        .run(tenantId, accountId, dataUrl);
    },
    async setDisplayName(tenantId, accountId, displayName, expected) {
      if (expected !== undefined) {
        database
          .prepare(
            'UPDATE account_profiles SET display_name = ? WHERE tenant_id = ? AND account_id = ? AND display_name = ?',
          )
          .run(displayName, tenantId, accountId, expected);
        return;
      }
      database
        .prepare(
          `INSERT INTO account_profiles (tenant_id, account_id, display_name) VALUES (?, ?, ?)
        ON CONFLICT (tenant_id, account_id) DO UPDATE SET display_name = excluded.display_name`,
        )
        .run(tenantId, accountId, displayName);
    },
    async createSession(session, now, passwordHash) {
      return transaction(database, () => insertSession(session, now, passwordHash));
    },
    async changePassword({ expectedPasswordHash, passwordHash, session, now }) {
      return transaction(database, () => {
        const updated = database
          .prepare(
            `UPDATE accounts SET password_hash = ?
          WHERE tenant_id = ? AND account_id = ? AND password_hash = ?`,
          )
          .run(passwordHash, session.tenantId, session.accountId, expectedPasswordHash);
        if (updated.changes !== 1) return false;
        database
          .prepare('DELETE FROM account_sessions WHERE tenant_id = ? AND account_id = ?')
          .run(session.tenantId, session.accountId);
        return insertSession(session, now, passwordHash);
      });
    },
    async session(tokenHash, now) {
      return (
        (database
          .prepare(
            `SELECT ${columns} FROM accounts WHERE (tenant_id, account_id) IN
        (SELECT tenant_id, account_id FROM account_sessions WHERE token_hash = ? AND expires_at > ?)`,
          )
          .get(tokenHash, now) as unknown as StoredAccount) ?? null
      );
    },
    async revokeSession(tokenHash) {
      database.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(tokenHash);
    },
  };
}
