// Bounded webhook response body reading (WU-056; extracted in WU-062 to keep notify.ts within size limits).

export const RESPONSE_BODY_LIMIT = 200;

/** Read at most RESPONSE_BODY_LIMIT characters from a webhook response body without buffering unbounded input. */
export const readResponseSnippet = async (response: Response): Promise<string | undefined> => {
  if (response.body === null) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < RESPONSE_BODY_LIMIT) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value !== undefined) text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } catch {
    return undefined;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream already closed.
    }
  }
  const snippet = text.trim().slice(0, RESPONSE_BODY_LIMIT);
  return snippet === '' ? undefined : snippet;
};

/** Detail recorded when an optional receiver ACK is required but missing or mismatched (WU-084). */
export const WEBHOOK_ACK_MISSING_DETAIL = 'Webhook 接收端未返回有效 ACK';

/**
 * True only when a 2xx webhook response body is a JSON object `{ ack: true, deliveryId }` whose deliveryId
 * equals the delivery id sent in the request body (WU-084). Empty, non-JSON, array and mismatched bodies fail.
 */
export function parseWebhookAck(body: string | undefined, expectedDeliveryId: string): boolean {
  if (body === undefined) return false;
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return record.ack === true && typeof record.deliveryId === 'string' && record.deliveryId === expectedDeliveryId;
  } catch {
    return false;
  }
}
