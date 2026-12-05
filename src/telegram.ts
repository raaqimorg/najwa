import { Data, Duration, Effect, Option, Redacted, Schema } from 'effect';

export const MESSAGE_LENGTH = 4096;
export const MAX_PART_LENGTH = 4000;
export const PART_DELAY = Duration.seconds(1);

const SEND_TIMEOUT_MS = 10_000;

export type Chat = { readonly botToken: Redacted.Redacted; readonly id: string };

export class TelegramRefused extends Data.TaggedError('TelegramRefused')<{
  readonly sentParts: number;
  readonly reason: string;
}> {}

export class TelegramThrottled extends Data.TaggedError('TelegramThrottled')<{
  readonly sentParts: number;
  readonly reason: string;
  readonly retryAfterSeconds: number;
}> {}

class PartRefused extends Data.TaggedError('PartRefused')<{
  readonly reason: string;
  readonly retryAfterSeconds: Option.Option<number>;
}> {}

const answerSchema = Schema.Struct({
  ok: Schema.Boolean,
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.optionalKey(Schema.Struct({ retry_after: Schema.optionalKey(Schema.Number) })),
});

const breakOf = (text: string, maxLength: number) => {
  const half = Math.floor(maxLength / 2);
  for (const separator of ['\n', ' ']) {
    const index = text.lastIndexOf(separator, maxLength);
    if (index >= half) return { end: index, next: index + 1 };
  }
  const end = (text.codePointAt(maxLength - 1) ?? 0) > 0xff_ff ? maxLength - 1 : maxLength;
  return { end, next: end };
};

export function splitText(text: string, maxLength: number = MAX_PART_LENGTH): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > maxLength) {
    const { end, next } = breakOf(rest, maxLength);
    parts.push(rest.slice(0, end));
    rest = rest.slice(next);
  }
  if (rest !== '') parts.push(rest);
  return parts;
}

export function numberedPartsOf(text: string): string[] {
  const parts = splitText(text);
  if (parts.length === 1) return parts;
  return parts.map((part, index) => `Part ${String(index + 1)}/${String(parts.length)}\n\n${part}`);
}

const makePartRefused = (
  reason: string,
  retryAfterSeconds: Option.Option<number> = Option.none()
) => new PartRefused({ reason, retryAfterSeconds });

export const assertAnswerOk = (json: unknown, status: number) =>
  Effect.gen(function* () {
    const answer = yield* Effect.mapError(Schema.decodeUnknownEffect(answerSchema)(json), () =>
      makePartRefused(`Telegram answered ${String(status)} with no JSON`)
    );
    if (answer.ok) return;
    return yield* makePartRefused(
      answer.description ?? `Telegram answered ${String(status)}`,
      Option.fromNullishOr(answer.parameters?.retry_after)
    );
  });

const sendPart = (chat: Chat, text: string) =>
  Effect.gen(function* () {
    const token = Redacted.value(chat.botToken);
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: chat.id,
            text,
            link_preview_options: { is_disabled: true },
          }),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        }),
      catch: (cause) =>
        makePartRefused(
          (cause instanceof Error ? cause.message : String(cause)).replaceAll(token, '<token>')
        ),
    });
    const json = yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: () => makePartRefused(`Telegram answered ${String(response.status)} with no JSON`),
    });
    return yield* assertAnswerOk(json, response.status);
  });

const failureOf = (refusal: PartRefused, sentParts: number) =>
  Option.match(refusal.retryAfterSeconds, {
    onNone: () => new TelegramRefused({ sentParts, reason: refusal.reason }),
    onSome: (retryAfterSeconds) =>
      new TelegramThrottled({ sentParts, reason: refusal.reason, retryAfterSeconds }),
  });

export const sendParts = (chat: Chat, parts: ReadonlyArray<string>) =>
  Effect.forEach(
    parts,
    (part, index) =>
      Effect.gen(function* () {
        if (index > 0) yield* Effect.sleep(PART_DELAY);
        yield* Effect.mapError(sendPart(chat, part), (refusal) => failureOf(refusal, index));
      }),
    { discard: true }
  ).pipe(Effect.as(parts.length));
