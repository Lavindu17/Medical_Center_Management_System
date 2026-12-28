import { NextResponse } from 'next/server';
import { z } from 'zod';
import { audit } from '@/lib/audit';
import { parseBody } from '@/lib/validate';
import { query } from '@/lib/db';
import { cookies } from 'next/headers';
import { AuthService } from '@/services/auth.service';

const switchSchema = z.object({
    target_user_id: z.coerce.number({ message: 'Target user ID required' }).int('Target user ID is invalid').positive('Target user ID is invalid'),
});

export async function POST(req: Request) {
    try {
        const cookieStore = await cookies();
        const token = cookieStore.get('token')?.value;
        if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
        
        const currentUser = await AuthService.verifyToken(token);
        if (!currentUser) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

        const body = await parseBody(req, switchSchema);
        if ('error' in body) return body.error;
        const { target_user_id } = body.data;

        // If they specify their own ID, somehow they want to switch to themselves? 
        // Just return success context without doing anything if it matches.
        if (currentUser.id === target_user_id) {
            return NextResponse.json({ message: 'Already operating as this user' });
        }

        // 1. Verify existence of the family link
        const links = await query<any[]>(`
            SELECT id FROM family_links 
            WHERE (primary_patient_id = ? AND linked_patient_id = ?) 
               OR (primary_patient_id = ? AND linked_patient_id = ?)
        `, [currentUser.id, target_user_id, target_user_id, currentUser.id]);

        if (links.length === 0) {
            return NextResponse.json({ message: 'Unauthorized. Accounts are not linked.' }, { status: 403 });
        }

        // 2. Fetch Target User Data
        const targets = await query<any[]>('SELECT * FROM users WHERE id = ?', [target_user_id]);
        if (targets.length === 0) {
            return NextResponse.json({ message: 'Target user not found' }, { status: 404 });
        }
        const targetUser = targets[0];

        // 3. Generate New JWT Token entirely scoped to target_user
        // By relying strictly on the bi-directional nature of 'family_links', 
        // the target_user can ALSO see currentUser in their family dashboard and switch back organically.
        // Remember the real person, unless they are switching back to their own account
        const humanId = Number((currentUser as any).actorId ?? currentUser.id);
        const humanName = (currentUser as any).actorName ?? currentUser.name;
        const newToken = await AuthService.generateToken(targetUser, humanId === targetUser.id ? undefined : { id: humanId, name: humanName });
        await audit(
            { id: Number(currentUser.id), role: String(currentUser.role), name: String(currentUser.name), actorId: (currentUser as any).actorId, actorName: (currentUser as any).actorName },
            { action: 'ACCOUNT_SWITCH', entity: 'SESSION', patientId: targetUser.id, details: { fromAccount: Number(currentUser.id), toAccount: targetUser.id } },
        );

        // 4. Set Cookie Overwrite
        cookieStore.set({
            name: 'token',
            value: newToken,
            httpOnly: true,
            sameSite: 'lax',
            path: '/',
            secure: process.env.NODE_ENV === 'production',
            maxAge: 60 * 60 * 24, // 1 day
        });

        return NextResponse.json({
            message: 'Switched context successfully',
            user: { id: targetUser.id, name: targetUser.name, email: targetUser.email, role: targetUser.role }
        });

    } catch (error) {
        console.error('Account Switch Error:', error);
        return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
    }
}
