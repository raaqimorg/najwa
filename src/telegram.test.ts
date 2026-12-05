import { Duration, Effect, Fiber, Redacted } from 'effect';
import { TestClock } from 'effect/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PART_DELAY,
  MAX_PART_LENGTH,
  TelegramRefused,
  TelegramThrottled,
  assertAnswerOk,
  numberedPartsOf,
  sendParts,
  splitText,
} from './telegram.ts';

const bodyOf = (init: RequestInit | undefined) =>
  typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

const chat = { botToken: Redacted.make('123:secret-token'), id: '42' };

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const stubFetch = (...responses: ReadonlyArray<Response | Error>) => {
  const fetchMock = vi.fn<typeof globalThis.fetch>();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const sentTexts = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.map(([, init]) => bodyOf(init).text as string);

const withTestClock = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(effect);
      yield* TestClock.adjust(Duration.times(PART_DELAY, 10));
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()))
  );

const runToFailure = <A, E>(effect: Effect.Effect<A, E>) => withTestClock(Effect.flip(effect));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('splitText', () => {
  it('keeps a short text whole', () => {
    expect(splitText('hello', 10)).toEqual(['hello']);
  });

  it('breaks at the last newline in the limit', () => {
    expect(splitText('aaaa bb\ncccc', 10)).toEqual(['aaaa bb', 'cccc']);
  });

  it('breaks at the last space when no newline is near the limit', () => {
    expect(splitText('aaaaaa bbbbbb', 10)).toEqual(['aaaaaa', 'bbbbbb']);
  });

  it('cuts a word longer than the limit', () => {
    expect(splitText('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl']);
  });

  it('never cuts an emoji in half', () => {
    const parts = splitText('abcd😀efgh', 5);
    expect(parts).toEqual(['abcd', '😀efg', 'h']);
  });

  it('keeps every part within the limit and loses no text', () => {
    const text = Array.from({ length: 3000 }, (_, index) => `word${String(index)}`).join(' ');
    const parts = splitText(text, MAX_PART_LENGTH);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= MAX_PART_LENGTH)).toBe(true);
    expect(parts.join(' ')).toBe(text);
  });
});

describe('numberedPartsOf', () => {
  it('labels nothing when the text fits one message', () => {
    expect(numberedPartsOf('hello')).toEqual(['hello']);
  });

  it('labels each part when the text needs several messages', () => {
    const parts = numberedPartsOf(`${'a'.repeat(MAX_PART_LENGTH)}b`);
    expect(parts).toEqual([`Part 1/2\n\n${'a'.repeat(MAX_PART_LENGTH)}`, 'Part 2/2\n\nb']);
    expect(parts.every((part) => part.length <= 4096)).toBe(true);
  });
});

describe('assertAnswerOk', () => {
  it('accepts a sent message', async () => {
    await expect(
      Effect.runPromise(assertAnswerOk({ ok: true, result: {} }, 200))
    ).resolves.toBeUndefined();
  });

  it('fails with the reason Telegram gives', async () => {
    const answered = { ok: false, description: 'Bad Request: chat not found' };
    const refusal = await Effect.runPromise(Effect.flip(assertAnswerOk(answered, 400)));
    expect(refusal.reason).toBe('Bad Request: chat not found');
  });

  it('fails on an answer of another shape', async () => {
    const refusal = await Effect.runPromise(Effect.flip(assertAnswerOk('<html>', 502)));
    expect(refusal.reason).toBe('Telegram answered 502 with no JSON');
  });
});

describe('sendParts', () => {
  it('sends each part to the chat as plain text and says how many went out', async () => {
    const fetchMock = stubFetch(answer({ ok: true }), answer({ ok: true }));

    const sent = await withTestClock(sendParts(chat, ['one `x` \\ <b>', 'two']));

    expect(sent).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.telegram.org/bot123:secret-token/sendMessage'
    );
    const body = bodyOf(fetchMock.mock.calls[0]?.[1]);
    expect(body).toEqual({
      chat_id: '42',
      text: 'one `x` \\ <b>',
      link_preview_options: { is_disabled: true },
    });
    expect(body).not.toHaveProperty('parse_mode');
  });

  it('waits a second between parts', async () => {
    const fetchMock = stubFetch(answer({ ok: true }), answer({ ok: true }));

    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(sendParts(chat, ['one', 'two']));
        yield* TestClock.adjust(Duration.millis(999));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        yield* TestClock.adjust(Duration.millis(1));
        yield* Fiber.join(fiber);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      }).pipe(Effect.provide(TestClock.layer()))
    );
  });

  it('stops at the first refused part and says how many went out', async () => {
    const fetchMock = stubFetch(
      answer({ ok: true }),
      answer({ ok: false, description: 'Bad Request: chat not found' }, 400)
    );

    const failure = await runToFailure(sendParts(chat, ['one', 'two', 'three']));

    expect(failure).toBeInstanceOf(TelegramRefused);
    expect(failure).toMatchObject({ sentParts: 1, reason: 'Bad Request: chat not found' });
    expect(sentTexts(fetchMock)).toEqual(['one', 'two']);
  });

  it('passes on how long Telegram asks to wait', async () => {
    stubFetch(
      answer(
        {
          ok: false,
          description: 'Too Many Requests: retry after 7',
          parameters: { retry_after: 7 },
        },
        429
      )
    );

    const failure = await runToFailure(sendParts(chat, ['one']));

    expect(failure).toBeInstanceOf(TelegramThrottled);
    expect(failure).toMatchObject({ sentParts: 0, retryAfterSeconds: 7 });
  });

  it('reports an answer that is not JSON', async () => {
    stubFetch(new Response('<html>bad gateway</html>', { status: 502 }));

    const failure = await runToFailure(sendParts(chat, ['one']));

    expect(failure.reason).toBe('Telegram answered 502 with no JSON');
  });

  it('keeps the bot token out of a network error', async () => {
    stubFetch(
      new Error('fetch to https://api.telegram.org/bot123:secret-token/sendMessage failed')
    );

    const failure = await runToFailure(sendParts(chat, ['one']));

    expect(failure).toMatchObject({ sentParts: 0 });
    expect(failure.reason).not.toContain('secret-token');
    expect(failure.reason).toContain('bot<token>');
  });

  it('keeps the bot token out of its own printout', () => {
    expect(JSON.stringify(chat)).not.toContain('secret-token');
  });
});
