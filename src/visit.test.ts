import { describe, expect, it } from 'vitest';
import { describeVisit } from './visit.ts';

const at = new Date('2026-12-05T10:00:00.000Z');

const visit = (url: string, headers: Record<string, string>) =>
  describeVisit(new Request(url, { headers }), at);

describe('describeVisit', () => {
  it('names the page, the time, and who visited', () => {
    const text = visit('https://notify.example.com/ping?key=k&page=%2Fabout', {
      'cf-connecting-ip': '203.0.113.7',
      'user-agent': 'Mozilla/5.0 (iPhone)',
      'accept-language': 'ar-SA,ar;q=0.9',
      referer: 'https://example.com/about',
    });

    expect(text).toBe(
      [
        'Visit',
        'Page: https://example.com/about',
        'Query: page=%2Fabout',
        'Time: 2026-12-05T10:00:00.000Z',
        'IP: 203.0.113.7',
        'Browser: Mozilla/5.0 (iPhone)',
        'Language: ar-SA,ar;q=0.9',
      ].join('\n')
    );
  });

  it('never repeats the ping key', () => {
    const text = visit('https://notify.example.com/ping?key=do-not-leak', {});

    expect(text).not.toContain('do-not-leak');
    expect(text).not.toContain('Query');
  });

  it('leaves out what the request does not carry', () => {
    expect(visit('https://notify.example.com/ping', {})).toBe(
      'Visit\nTime: 2026-12-05T10:00:00.000Z'
    );
  });

  it('clips a long header', () => {
    const text = visit('https://notify.example.com/ping', { 'user-agent': 'x'.repeat(2000) });

    expect(text).toContain(`Browser: ${'x'.repeat(300)}…`);
    expect(text).not.toContain('x'.repeat(301));
  });
});
