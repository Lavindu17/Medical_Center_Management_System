import { query } from '@/lib/db';

/**
 * A signed token proves who logged in, not that the account is still allowed in. This re-checks the
 * database so a deleted account, a changed role or a password change/reset ends existing sessions
 * immediately instead of after the token's 24 hours.
 *
 * When someone acts in a family member's account (`actorId`), both accounts must still be good: the session belongs to
 * the real person, so their password change or sign out ends it too.
 */
export async function isSessionCurrent(payload: { id?: unknown; role?: unknown; iat?: unknown; actorId?: unknown }): Promise<boolean> {
    if (typeof payload.id !== 'number') return false;
    const actorId = payload.actorId ?? payload.id;
    if (typeof actorId !== 'number') return false;

    let rows: any[];
    try {
        rows = await query<any[]>('SELECT id, role, UNIX_TIMESTAMP(password_changed_at) AS changed FROM users WHERE id IN (?, ?)', [payload.id, actorId]);
    } catch (err: any) {
        if (err?.errno !== 1054) throw err;
        // password_changed_at not migrated yet (18_schema_sync.sql): still enforce existence and role
        console.error('users.password_changed_at is missing - run 18_schema_sync.sql to enable session revocation.');
        rows = await query<any[]>('SELECT id, role, NULL AS changed FROM users WHERE id IN (?, ?)', [payload.id, actorId]);
    }

    const account = rows.find((r) => r.id === payload.id);
    if (!account || account.role !== payload.role) return false;
    if (!rows.some((r) => r.id === actorId)) return false;
    const { iat } = payload;
    return typeof iat !== 'number' || rows.every((r) => !r.changed || iat >= Math.floor(Number(r.changed)));
}

/**
 * Ends every session this person has (all devices): tokens issued before now stop working. Used by sign out, so a token
 * that was copied cannot be used after the real owner has signed out. Best effort: the cookie is cleared regardless.
 */
export async function revokeSessions(userId: number): Promise<void> {
    try {
        await query('UPDATE users SET password_changed_at = NOW() WHERE id = ?', [userId]);
    } catch (err) {
        console.error('Could not revoke sessions on sign out:', err);
    }
}
