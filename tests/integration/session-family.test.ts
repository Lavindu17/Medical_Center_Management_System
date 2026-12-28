import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import { pool, query } from '@/lib/db';
import { AuthService } from '@/services/auth.service';
import { post } from './helpers';
import { tokenWith } from '../helpers/auth';
import { setCookies, state } from '../helpers/state';

// Family switching: one person acting in another's account. Signing out, or a password change, belongs to the real person.
afterAll(async () => { await pool.end(); });

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;
const now = () => Math.floor(Date.now() / 1000);
const insert = async (sql: string, params: unknown[]) => ((await query(sql, params)) as { insertId: number }).insertId;

const person = async (name: string, role = 'PATIENT') => {
    const id = await insert(`INSERT INTO users (email, password_hash, name, role, is_verified) VALUES (?, 'x', ?, ?, 1)`, [`s.${uniq()}@session.test`, name, role]);
    if (role === 'PATIENT') await query(`INSERT INTO patients (user_id, date_of_birth, gender, address) VALUES (?, '1990-01-01', 'MALE', 'x')`, [id]);
    return id;
};
const signOut = async () => (await import('@/app/api/auth/logout/route')).POST();

let parent: number, member: number, memberOwn: string, parentAsMember: string;
beforeEach(async () => {
    state.token = null;
    setCookies.length = 0;
    parent = await person('Parent');
    member = await person('Member');
    await query(`INSERT INTO family_links (primary_patient_id, linked_patient_id) VALUES (?, ?)`, [parent, member]);
    memberOwn = await tokenWith({ id: member, role: 'PATIENT', name: 'Member' }, now() - 30);
    parentAsMember = await tokenWith({ id: member, role: 'PATIENT', name: 'Member', actorId: parent, actorName: 'Parent' }, now() - 30);
});

describe('acting in a family member\'s account', () => {
    it('signing out does not sign the family member out of their own devices', async () => {
        const parentOwn = await tokenWith({ id: parent, role: 'PATIENT', name: 'Parent' }, now() - 30);
        state.token = parentAsMember;
        await signOut();
        expect(await AuthService.verifyToken(memberOwn)).toBeTruthy();
        expect(await AuthService.verifyToken(parentAsMember)).toBeNull();
        expect(await AuthService.verifyToken(parentOwn)).toBeNull();
    });

    it('ends when the real person changes their password or their account is deleted', async () => {
        expect(await AuthService.verifyToken(parentAsMember)).toBeTruthy();
        await query('UPDATE users SET password_changed_at = NOW() WHERE id = ?', [parent]);
        expect(await AuthService.verifyToken(parentAsMember)).toBeNull();
        await query('UPDATE users SET password_changed_at = NULL WHERE id = ?', [parent]);
        expect(await AuthService.verifyToken(parentAsMember)).toBeTruthy();
        await query('DELETE FROM users WHERE id = ?', [parent]);
        expect(await AuthService.verifyToken(parentAsMember)).toBeNull();
    });

    it('switching sets the same cookie protection as signing in, and returns no account internals', async () => {
        state.token = await tokenWith({ id: parent, role: 'PATIENT', name: 'Parent' }, now() - 30);
        const res = await (await import('@/app/api/auth/switch-account/route')).POST(post('/x', { target_user_id: member }));
        expect(res.status).toBe(200);
        expect(setCookies.at(-1)?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
        expect(Object.keys((await res.json()).user).sort()).toEqual(['email', 'id', 'name', 'role']);
    });
});

describe('someone given user management or access configuration through a profile', () => {
    const withGrants = async (grants: Record<string, [number, number, number, number]>) => {
        const id = await person('Manager', 'STAFF');
        const profile = await insert('INSERT INTO access_profiles (name) VALUES (?)', [`S ${uniq()}`]);
        for (const [resource, g] of Object.entries(grants)) {
            await query('INSERT INTO access_grants (profile_id, resource, can_view, can_add, can_change, can_approve) VALUES (?, ?, ?, ?, ?, ?)', [profile, resource, ...g]);
        }
        await query('INSERT INTO user_access_profiles (user_id, profile_id) VALUES (?, ?)', [id, profile]);
        state.token = await tokenWith({ id, role: 'STAFF', name: 'Manager' });
        return id;
    };

    it('can edit their own details, but not their own role', async () => {
        const id = await withGrants({ 'admin.users': [1, 1, 1, 0] });
        const { PUT } = await import('@/app/api/users/route');
        const me = { id, name: 'Manager Renamed', email: `m.${uniq()}@session.test` };
        expect((await PUT(post('/x', { ...me, role: 'STAFF' }, 'PUT'))).status).toBe(200);
        expect((await PUT(post('/x', { ...me, role: 'PHARMACIST' }, 'PUT'))).status).toBe(400);
    });

    it('is told what is wrong with a password they choose for a new account', async () => {
        await withGrants({ 'admin.users': [1, 1, 1, 0] });
        const { POST } = await import('@/app/api/users/route');
        const res = await POST(post('/x', { name: 'New Person', email: `n.${uniq()}@session.test`, password: 'secret1', role: 'PHARMACIST' }));
        expect(res.status).toBe(400);
        expect((await res.json()).message).toMatch(/at least 8 characters/);
    });

    it('cannot reset or refill the administrator role', async () => {
        await withGrants({ 'access.config': [1, 0, 1, 0] });
        const route = await import('@/app/api/admin/access/roles/[role]/route');
        const ctx = (role: string) => ({ params: Promise.resolve({ role }) });
        const req = new Request('http://localhost/x');
        expect((await route.DELETE(req, ctx('ADMIN'))).status).toBe(403);
        expect((await route.POST(req, ctx('ADMIN'))).status).toBe(403);
        expect((await route.POST(req, ctx('PHARMACIST'))).status).toBe(200);
    });
});
