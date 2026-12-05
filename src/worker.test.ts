import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PART_LENGTH } from './telegram.ts';
import app from './worker.ts';
import type { Bindings } from './worker.ts';

const bodyOf = (init: RequestInit | undefined) =>
  typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

const env: Bindings = {
  TELEGRAM_BOT_TOKEN: '123:secret-token',
  TELEGRAM_CHAT_ID: '42',
  SEND_KEY: 'send-key-0123456789',
  PING_KEY: 'ping-key',
};

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;

beforeEach(() => {
  fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(answer({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sentTexts = () => fetchMock.mock.calls.map(([, init]) => bodyOf(init).text as string);

const send = (body: unknown, headers: Record<string, string>, bindings: Bindings = env) =>
  app.request(
    '/send',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    bindings
  );

const authorizedHeaders = { authorization: `Bearer ${env.SEND_KEY ?? ''}` };

const ping = async (url: string, bindings: Bindings = env, init: RequestInit = {}) => {
  const waiting: Promise<unknown>[] = [];
  const context = {
    waitUntil: (promise: Promise<unknown>) => {
      waiting.push(promise);
    },
    passThroughOnException: () => {},
    props: {},
  };
  const response = await app.request(url, init, bindings, context);
  await Promise.all(waiting);
  return response;
};

describe('POST /send', () => {
  it('sends the message and says how many parts went out', async () => {
    const response = await send({ message: '  Deploy finished `main`  ' }, authorizedHeaders);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ parts: 1 });
    expect(sentTexts()).toEqual(['Deploy finished `main`']);
  });

  it('is off when SEND_KEY is not set', async () => {
    const response = await send({ message: 'hi' }, authorizedHeaders, { ...env, SEND_KEY: '' });

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is off when SEND_KEY is missing', async () => {
    const { SEND_KEY: _, ...withoutKey } = env;
    const response = await send({ message: 'hi' }, authorizedHeaders, withoutKey);

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a request with no key', async () => {
    const response = await send({ message: 'hi' }, {});

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: 'Send the key as Authorization: Bearer <key>',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a wrong key', async () => {
    const response = await send({ message: 'hi' }, { authorization: 'Bearer wrong-key' });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Invalid key' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['no message', {}],
    ['an empty message', { message: '   ' }],
    ['a message that is not text', { message: 42 }],
    ['a body that is not JSON', 'message=hi'],
  ])('refuses %s', async (_, body) => {
    const response = await send(body, authorizedHeaders);

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a message longer than ten parts', async () => {
    const response = await send(
      { message: 'a'.repeat(MAX_PART_LENGTH * 10 + 1) },
      authorizedHeaders
    );

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 500 when the Telegram settings are missing', async () => {
    const response = await send({ message: 'hi' }, authorizedHeaders, {
      ...env,
      TELEGRAM_CHAT_ID: '',
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set',
    });
  });

  it('answers 502 with the reason when Telegram refuses', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({ ok: false, description: 'Bad Request: chat not found' }, 400)
    );

    const response = await send({ message: 'hi' }, authorizedHeaders);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: 'Telegram refused part 1: Bad Request: chat not found',
      sentParts: 0,
    });
  });

  it('answers 429 with Retry-After when Telegram throttles the chat', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 9 } }, 429)
    );

    const response = await send({ message: 'hi' }, authorizedHeaders);

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('9');
  });

  it('allows no browser on another site to call it', async () => {
    const response = await app.request(
      '/send',
      {
        method: 'OPTIONS',
        headers: { origin: 'https://example.com', 'access-control-request-method': 'POST' },
      },
      env
    );

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('/ping', () => {
  it('sends the visit to the chat and answers 204', async () => {
    const response = await ping('https://notify.example.com/ping?key=ping-key', env, {
      headers: { 'cf-connecting-ip': '203.0.113.7', referer: 'https://example.com/about' },
    });

    expect(response.status).toBe(204);
    expect(sentTexts()).toHaveLength(1);
    expect(sentTexts()[0]).toContain('Page: https://example.com/about');
    expect(sentTexts()[0]).toContain('IP: 203.0.113.7');
    expect(sentTexts()[0]).not.toContain('ping-key');
  });

  it('takes a POST, as navigator.sendBeacon sends', async () => {
    const response = await ping('https://notify.example.com/ping?key=ping-key', env, {
      method: 'POST',
    });

    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lets any site call it', async () => {
    const response = await ping('https://notify.example.com/ping?key=ping-key', env, {
      headers: { origin: 'https://example.com' },
    });

    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('is off when PING_KEY is not set', async () => {
    const response = await ping('https://notify.example.com/ping?key=ping-key', {
      ...env,
      PING_KEY: '',
    });

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a wrong key', '?key=wrong'],
    ['no key', ''],
  ])('refuses %s', async (_, query) => {
    const response = await ping(`https://notify.example.com/ping${query}`);

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('logs a refused visit, since the visitor has already had the answer', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      answer({ ok: false, description: 'Forbidden: bot was blocked' }, 403)
    );

    const response = await ping('https://notify.example.com/ping?key=ping-key');

    expect(response.status).toBe(204);
    expect(log).toHaveBeenCalledWith(
      'ping: Telegram refused the visit: Forbidden: bot was blocked'
    );
  });
});

describe('any other route', () => {
  it('answers 404 in JSON', async () => {
    const response = await app.request('/', {}, env);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  });
});
