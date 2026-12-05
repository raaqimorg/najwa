import { Option, Predicate } from 'effect';

const MAX_VALUE_LENGTH = 300;

const clip = (value: string) =>
  value.length > MAX_VALUE_LENGTH ? `${value.slice(0, MAX_VALUE_LENGTH)}…` : value;

const linesOf = (label: string, value: Option.Option<string>) =>
  Option.match(
    Option.filter(value, (given) => given !== ''),
    {
      onNone: () => [],
      onSome: (given) => [`${label}: ${clip(given)}`],
    }
  );

const headerOf = (request: Request, name: string) =>
  Option.fromNullishOr(request.headers.get(name));

const countryOf = (request: Request) =>
  Option.filter(Option.fromNullishOr<unknown>(request.cf?.country), Predicate.isString);

const ipWithCountryOf = (request: Request) =>
  Option.map(headerOf(request, 'cf-connecting-ip'), (ip) =>
    Option.match(countryOf(request), {
      onNone: () => ip,
      onSome: (country) => `${ip} (${country})`,
    })
  );

export function describeVisit(request: Request, visitedAt: Date): string {
  const query = new URL(request.url).searchParams;
  query.delete('key');
  return [
    'Visit',
    ...linesOf('Page', headerOf(request, 'referer')),
    ...linesOf('Query', Option.some(query.toString())),
    `Time: ${visitedAt.toISOString()}`,
    ...linesOf('IP', ipWithCountryOf(request)),
    ...linesOf('Browser', headerOf(request, 'user-agent')),
    ...linesOf('Language', headerOf(request, 'accept-language')),
  ].join('\n');
}
