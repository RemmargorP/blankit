import { beforeEach, describe, expect, it, vi } from 'vitest';
import sample from '../../backend/demo/board.example.json';

const USER = 'u'.repeat(43);
const ADMIN = 'a'.repeat(43);
let saved: Map<string, string>;
let calls: { path: string; headers: Record<string, string>; body?: string }[];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  saved = new Map();
  calls = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) });
  vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string>; body?: string }) => {
    const path = new URL(url).pathname;
    calls.push({ path, ...init });
    if (path === '/login') return JSON.parse(init.body!).password === 'right' ? reply(200, { code: USER }) : reply(401, { message: 'Wrong username or password' });
    const code = init.headers.Authorization?.slice(7);
    if (code === ADMIN) return reply(200, { ...sample, actor: { role: 'hub', entityId: 'hub-a', admin: true } });
    if (code === USER) return reply(200, { ...sample, actor: { role: 'volunteer', entityId: 'volunteer-a' } });
    return reply(403, { message: 'Forbidden' });
  });
});

const api = async () => (await import('./awsApi')).createAwsApi('https://api.test');

describe('signing in', () => {
  it('signs one person in, and keeps the code but not the password', async () => {
    const a = await api();
    expect(await a.auth!.signIn('asha', 'right')).toEqual([expect.objectContaining({ id: 'volunteer-a', role: 'volunteer' })]);
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(await a.listActors()).toHaveLength(1);
    expect([...saved.values()].join()).toContain(USER);
    expect([...saved.values()].join()).not.toContain('right');
    a.auth!.signOut();
    expect([await a.listActors(), saved.size]).toEqual([[], 0]);
  });

  it('refuses a wrong password', async () => {
    const a = await api();
    await expect(a.auth!.signIn('asha', 'wrong')).rejects.toThrow('Wrong username or password.');
    expect(await a.listActors()).toEqual([]);
  });

  it('gives everyone to the admin code, and only to the admin code', async () => {
    const a = await api();
    await expect(a.auth!.signInAdmin(USER)).rejects.toThrow('That isn’t the admin code.');
    expect(await a.listActors()).toEqual([]);
    const everyone = await a.auth!.signInAdmin(` ${ADMIN} `);
    expect(everyone).toHaveLength(22);
    expect(everyone.every((p) => p.admin)).toBe(true);
  });
});
