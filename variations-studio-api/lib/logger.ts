import { headers } from 'next/headers';

export const REQUEST_ID_HEADER = 'x-request-id';

type LogLevel = 'info' | 'warn' | 'error';

function currentRequestId(): string | undefined {
  try {
    return headers().get(REQUEST_ID_HEADER) ?? undefined;
  } catch {
    return undefined;
  }
}

export function log(
  level: LogLevel,
  msg: string,
  fields: Record<string, unknown> = {}
): void {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    msg,
    request_id: currentRequestId(),
    ...fields,
  });
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}
