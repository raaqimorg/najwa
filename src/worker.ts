import { Config, ConfigProvider, Console, Data, Effect, Option, Redacted, Schema } from 'effect';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bearerAuth } from 'hono/bearer-auth';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { timingSafeEqual } from 'hono/utils/buffer';
import { numberedPartsOf, sendParts } from './telegram.ts';
import type { Chat, TelegramRefused, TelegramThrottled } from './telegram.ts';
import { describeVisit } from './visit.ts';

export type Bindings = {
  readonly TELEGRAM_BOT_TOKEN?: string;
  readonly TELEGRAM_CHAT_ID?: string;
  readonly SEND_KEY?: string;
  readonly PING_KEY?: string;
};

class ChatUnconfigured extends Data.TaggedError('ChatUnconfigured') {}

class RouteOff extends Data.TaggedError('RouteOff') {}

class InvalidKey extends Data.TaggedError('InvalidKey') {}

class InvalidMessage extends Data.TaggedError('InvalidMessage') {}

class MessageTooLong extends Data.TaggedError('MessageTooLong')<{ readonly partCount: number }> {}

const settingOf = (name: keyof Bindings) =>
  Config.option(Config.String(name)).pipe(Config.map(Option.filter((value) => value !== '')));

const settingsFromEnv = Effect.gen(function* () {
  const token = yield* settingOf('TELEGRAM_BOT_TOKEN');
  const id = yield* settingOf('TELEGRAM_CHAT_ID');
  const chat = Option.zipWith(token, id, (given, chatId): Chat => ({
    botToken: Redacted.make(given),
    id: chatId,
  }));
  const sendKey = Option.map(yield* settingOf('SEND_KEY'), Redacted.make);
  const pingKey = Option.map(yield* settingOf('PING_KEY'), Redacted.make);
  return { chat, sendKey, pingKey };
});

type Settings = Effect.Success<typeof settingsFromEnv>;

type Environment = { Bindings: Bindings; Variables: { settings: Settings } };

const MAX_PARTS = 10;

const NOT_FOUND = { error: 'Not found' };

const CHAT_UNCONFIGURED = { error: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set' };

const BEARER_HINT = { error: 'Send the key as Authorization: Bearer <key>' };

const messageBodySchema = Schema.Struct({ message: Schema.String });

const runRoute = (program: Effect.Effect<Response>) => Effect.runPromise(program);

const chatOf = (c: Context<Environment>) =>
  Option.match(c.var.settings.chat, {
    onNone: () => Effect.fail(new ChatUnconfigured()),
    onSome: (chat) => Effect.succeed(chat),
  });

const messageOf = (c: Context<Environment>) =>
  Effect.gen(function* () {
    const json = yield* Effect.tryPromise({
      try: (): Promise<unknown> => c.req.json(),
      catch: () => new InvalidMessage(),
    });
    const body = yield* Effect.mapError(
      Schema.decodeUnknownEffect(messageBodySchema)(json),
      () => new InvalidMessage()
    );
    const message = body.message.trim();
    if (message === '') return yield* new InvalidMessage();
    return message;
  });

const refusalOf = (error: TelegramRefused | TelegramThrottled) => ({
  error: `Telegram refused part ${String(error.sentParts + 1)}: ${error.reason}`,
  sentParts: error.sentParts,
});

const handleSend = (c: Context<Environment>): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const chat = yield* chatOf(c);
    const parts = numberedPartsOf(yield* messageOf(c));
    if (parts.length > MAX_PARTS) return yield* new MessageTooLong({ partCount: parts.length });
    const sentCount = yield* sendParts(chat, parts);
    return c.json({ parts: sentCount }, 200);
  }).pipe(
    Effect.catchTags({
      ChatUnconfigured: () => Effect.succeed(c.json(CHAT_UNCONFIGURED, 500)),
      InvalidMessage: () =>
        Effect.succeed(c.json({ error: 'Send JSON with a non-empty "message" string' }, 400)),
      MessageTooLong: ({ partCount }) =>
        Effect.succeed(
          c.json(
            {
              error: `The message needs ${String(partCount)} parts; the limit is ${String(MAX_PARTS)}`,
            },
            413
          )
        ),
      TelegramRefused: (error) => Effect.succeed(c.json(refusalOf(error), 502)),
      TelegramThrottled: (error) =>
        Effect.sync(() => {
          c.header('Retry-After', String(error.retryAfterSeconds));
          return c.json(refusalOf(error), 429);
        }),
    })
  );

const sendVisit = (chat: Chat, visit: string) =>
  sendParts(chat, numberedPartsOf(visit)).pipe(
    Effect.asVoid,
    Effect.catch((error) => Console.error(`ping: Telegram refused the visit: ${error.reason}`))
  );

const handlePing = (c: Context<Environment>): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const pingKey = yield* Option.match(c.var.settings.pingKey, {
      onNone: () => Effect.fail(new RouteOff()),
      onSome: (key) => Effect.succeed(key),
    });
    const queryKey = c.req.query('key') ?? '';
    const isKeyCorrect = yield* Effect.promise(() =>
      timingSafeEqual(queryKey, Redacted.value(pingKey))
    );
    if (!isKeyCorrect) return yield* new InvalidKey();
    const chat = yield* chatOf(c);
    const visit = describeVisit(c.req.raw, new Date());
    const services = yield* Effect.context();
    yield* Effect.sync(() => {
      c.executionCtx.waitUntil(Effect.runPromiseWith(services)(sendVisit(chat, visit)));
    });
    return c.body(null, 204);
  }).pipe(
    Effect.catchTags({
      RouteOff: () => Effect.succeed(c.json(NOT_FOUND, 404)),
      InvalidKey: () => Effect.succeed(c.json({ error: 'Invalid key' }, 403)),
      ChatUnconfigured: () => Effect.succeed(c.json(CHAT_UNCONFIGURED, 500)),
    })
  );

const app = new Hono<Environment>();

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  Effect.runSync(Console.error(error));
  return c.json({ error: 'Internal server error' }, 500);
});

app.notFound((c) => c.json(NOT_FOUND, 404));

app.use(async (c, next) => {
  const provider = ConfigProvider.fromUnknown(c.env);
  c.set(
    'settings',
    Effect.runSync(Effect.provideService(settingsFromEnv, ConfigProvider.ConfigProvider, provider))
  );
  await next();
});

app.post(
  '/send',
  (c, next) => (Option.isNone(c.var.settings.sendKey) ? c.notFound() : next()),
  bearerAuth({
    verifyToken: (token, c: Context<Environment>) =>
      Option.match(c.var.settings.sendKey, {
        onNone: () => false,
        onSome: (key) => timingSafeEqual(token, Redacted.value(key)),
      }),
    noAuthenticationHeader: { message: BEARER_HINT },
    invalidAuthenticationHeader: { message: BEARER_HINT },
    invalidToken: { message: { error: 'Invalid key' } },
  }),
  (c) => runRoute(handleSend(c))
);

app.use('/ping', cors({ origin: '*', allowMethods: ['GET', 'POST'] }));

app.on(['GET', 'POST'], '/ping', (c) => runRoute(handlePing(c)));

export default app;
