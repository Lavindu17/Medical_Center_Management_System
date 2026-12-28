/// <reference types="vite/client" />
import { describe, it, expect } from 'vitest';
import nextConfig from '../next.config';
import { config as middlewareConfig } from '@/middleware';
import { SCREENS } from '@/lib/access/screens';

const pages = Object.keys(import.meta.glob('../src/app/**/page.tsx'))
    .map((f) => '/' + f.replace('../src/app/', '').replace(/\([^)]+\)\//g, '').replace(/\/?page\.tsx$/, ''));

/** Next's "/:role(a|b)/work" pattern as a regular expression (the only form used in next.config.ts). */
const matcher = (source: string) => new RegExp(`^${source.replace(/:\w+\(([^)]+)\)/g, '($1)')}$`);

describe('redirects of old addresses', () => {
    it('never cover a page that exists (it could not be opened)', async () => {
        const rules = await nextConfig.redirects!();
        const hidden = rules.flatMap((r) => pages.filter((p) => matcher(r.source).test(p)));
        expect(hidden).toEqual([]);
    });

    it('still take the old settings and work addresses to their new home', async () => {
        const rules = await nextConfig.redirects!();
        const target = (path: string) => rules.find((r) => matcher(r.source).test(path))?.destination;
        expect(target('/doctor/settings')).toBe('/staff/account');
        expect(target('/hr/account')).toBe('/staff/account');
        expect(target('/hr/work')).toBe('/staff/work');
    });
});

describe('sign-in is required', () => {
    it('for every section that has staff or patient pages', () => {
        const covered = middlewareConfig.matcher.map((m) => m.split('/')[1]);
        const sections = new Set([...SCREENS.map((s) => s.href.split('/')[1]), 'staff', 'patient']);
        expect([...sections].filter((s) => !covered.includes(s))).toEqual([]);
    });
});
