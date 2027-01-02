// Default notification transports (F7-02): in-app local accept, webhook POST with optional HMAC signing.
// Extracted from notify.ts (WU-074) so dual-sign rotation headers live beside the signing helper call sites.
// The webhook POST connects to the addresses the SSRF guard vetted at delivery time and to nothing else: the
// resolver is consulted once, its answer is checked, and the socket is bound to that very answer (WU-282, audit
// R1-AS-08). A fetch injected by a test keeps the earlier path.

import { request as httpRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { NotifyChannelKind } from '@hearth/protocol';
import { isBlockedAddress, type AddressLookup } from './webhookGuard.ts';
import type { NotifyTransport } from './notifyTypes.ts';
import { parseWebhookAck, readResponseSnippet, RESPONSE_BODY_LIMIT, WEBHOOK_ACK_MISSING_DETAIL } from './webhookReceipt.ts';
import {
  signWebhookPayload, WEBHOOK_KEY_ID_HEADER, WEBHOOK_NONCE_HEADER, WEBHOOK_PREV_KEY_ID_HEADER,
  WEBHOOK_PREV_SIGNATURE_HEADER, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TIMESTAMP_HEADER,
} from './webhookSign.ts';

export interface WebhookSigningKeyState {
  secret: string | Buffer;
  keyId?: string;
}

export interface DefaultTransportOptions {
  /** Test seam: with a fetch the webhook goes through it, as before WU-282. */
  fetch?: typeof fetch;
  /** Resolver consulted at delivery time when no fetch is injected; its answer is vetted and then connected to. */
  lookup?: AddressLookup;
  /** Local development only: private addresses may be reached. */
  allowPrivateTargets?: boolean;
  /** Clock in ms used for webhook timestamp headers. */
  now: () => number;
  /** Nonce generator for each signed request. */
  nonce: () => string;
  /** Active signing key (undefined disables signing headers). */
  currentSigning(): WebhookSigningKeyState | undefined;
  /** Previous signing key kept for the rotation transition window (WU-074); undefined when none. */
  previousSigning(): WebhookSigningKeyState | undefined;
  /** Require a 2xx JSON ack `{ ack: true, deliveryId }` matching the sent deliveryId (WU-084; default false). */
  requireAck?: boolean;
}

interface WebhookResponse {
  ok: boolean;
  status: number;
  body: string | undefined;
}

const BLOCKED_DETAIL = 'Webhook 目标解析到本机、内网或保留地址';

/** A `lookup` for the socket layer that answers with the vetted addresses only; the resolver is not asked again. */
const pinnedLookup = (addresses: readonly string[]): LookupFunction => (_hostname, options, callback) => {
  const entries = addresses.map((address) => ({ address, family: isIP(address) }));
  if (options.all === true) {
    callback(null, entries);
    return;
  }
  const first = entries[0];
  if (first === undefined) {
    callback(Object.assign(new Error('no vetted address'), { code: 'ENOTFOUND' }), '');
    return;
  }
  callback(null, first.address, first.family);
};

/**
 * Resolve the target once and vet the answer. The same list is returned for the connection, so a name that
 * answers differently to a second query (DNS rebinding) never reaches the socket.
 */
async function vettedAddresses(target: string, options: DefaultTransportOptions): Promise<{ problem?: string; addresses: readonly string[] }> {
  const hostname = new URL(target).hostname.replace(/^\[|\]$/g, '');
  let addresses: readonly string[];
  if (isIP(hostname) !== 0) {
    addresses = [hostname];
  } else {
    try {
      addresses = await (options.lookup ?? (async () => { throw new Error('no resolver'); }))(hostname);
    } catch {
      return { problem: 'Webhook 地址解析失败', addresses: [] };
    }
  }
  if (addresses.length === 0) return { problem: 'Webhook 地址解析失败', addresses };
  if (options.allowPrivateTargets !== true && addresses.some((address) => isBlockedAddress(address))) {
    return { problem: BLOCKED_DETAIL, addresses: [] };
  }
  return { addresses };
}

/** Read the first RESPONSE_BODY_LIMIT characters, then let the socket go; the status survives a broken body. */
const readIncoming = (response: IncomingMessage): Promise<WebhookResponse> =>
  new Promise((resolve) => {
    response.setEncoding('utf8');
    const status = response.statusCode ?? 0;
    let text = '';
    const finish = (): void => resolve({ ok: status >= 200 && status <= 299, status, body: text === '' ? undefined : text.slice(0, RESPONSE_BODY_LIMIT) });
    response.on('data', (chunk: string) => {
      text += chunk;
      if (text.length >= RESPONSE_BODY_LIMIT) response.destroy();
    });
    response.on('end', finish);
    response.on('error', () => resolve({ ok: status >= 200 && status <= 299, status, body: undefined }));
    response.on('close', finish);
  });

/** POST to the vetted addresses of `target`. TLS still verifies the URL's host name; only the TCP peer is pinned. */
async function postPinned(target: string, addresses: readonly string[], headers: Record<string, string>, body: string): Promise<WebhookResponse> {
  const url = new URL(target);
  const options: RequestOptions = { method: 'POST', headers, lookup: pinnedLookup(addresses), signal: AbortSignal.timeout(5000) };
  const ask = url.protocol === 'https:' ? httpsRequest(url, options) : httpRequest(url, options);
  return new Promise<WebhookResponse>((resolve, reject) => {
    ask.on('error', reject);
    ask.on('response', (response: IncomingMessage) => { readIncoming(response).then(resolve, reject); });
    ask.end(body);
  });
}

export function createDefaultTransport(
  kind: NotifyChannelKind, options: DefaultTransportOptions,
): NotifyTransport | undefined {
  if (kind === 'in_app') return () => true;
  if (kind !== 'webhook') return undefined;
  return async (message) => {
    if (message.target === undefined) return false;
    const fetcher = options.fetch;
    try {
      const deliveryId = `${message.at}|${message.alert.id}|${message.channel.id}|${message.escalation}`;
      const body = JSON.stringify({
        deliveryId,
        at: message.at, alert: message.alert, channel: message.channel.id,
        contact: message.contact ?? null, escalation: message.escalation,
      });
      const headers: Record<string, string> = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) };
      const current = options.currentSigning();
      if (current !== undefined) {
        const timestamp = Math.floor(options.now() / 1000).toString();
        const nonce = options.nonce();
        headers[WEBHOOK_TIMESTAMP_HEADER] = timestamp;
        headers[WEBHOOK_NONCE_HEADER] = nonce;
        if (current.keyId !== undefined) headers[WEBHOOK_KEY_ID_HEADER] = current.keyId;
        headers[WEBHOOK_SIGNATURE_HEADER] = signWebhookPayload(current.secret, timestamp, nonce, body);
        const previous = options.previousSigning();
        if (previous !== undefined) {
          if (previous.keyId !== undefined) headers[WEBHOOK_PREV_KEY_ID_HEADER] = previous.keyId;
          headers[WEBHOOK_PREV_SIGNATURE_HEADER] = signWebhookPayload(previous.secret, timestamp, nonce, body);
        }
      }
      let response: WebhookResponse;
      if (fetcher === undefined) {
        const vetted = await vettedAddresses(message.target, options);
        if (vetted.problem !== undefined) return { delivered: false, detail: vetted.problem };
        response = await postPinned(message.target, vetted.addresses, headers, body);
      } else {
        const raw = await fetcher(message.target, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(5000),
          redirect: 'error',
        });
        response = { ok: raw.ok, status: raw.status, body: await readResponseSnippet(raw) };
      }
      const ackOk = options.requireAck !== true || (response.ok && parseWebhookAck(response.body, deliveryId));
      return {
        delivered: response.ok && ackOk,
        responseStatus: response.status,
        ...(response.body === undefined ? {} : { responseBody: response.body }),
        ...(options.requireAck === true && response.ok && !ackOk ? { detail: WEBHOOK_ACK_MISSING_DETAIL } : {}),
      };
    } catch {
      return false;
    }
  };
}
