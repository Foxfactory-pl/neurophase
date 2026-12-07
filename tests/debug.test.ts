import { describe, it, expect } from 'vitest';
import { isLocalHost } from '../src/debug';

describe('debug triggers host check', () => {
  it('accepts this machine', () => {
    for (const h of ['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.1.2.3', '[::1]', '::1']) expect(isLocalHost(h)).toBe(true);
  });
  it('rejects anything else, including production', () => {
    for (const h of ['games.foxfactory.pl', 'localhost.evil.com', '192.168.1.20', '10.0.0.5', '127.0.0.1.nip.io', '']) expect(isLocalHost(h)).toBe(false);
  });
});
