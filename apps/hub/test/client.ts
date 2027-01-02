// A viewer of the state stream for tests: a real WebSocket client that keeps what it was sent.
import { parseHubMessage, PROTOCOL_VERSION, type ClientMessage, type HubMessage } from '@hearth/protocol';

interface Waiter {
  test: (message: HubMessage) => boolean;
  from: number;
  resolve: (message: HubMessage) => void;
}

export class Client {
  readonly inbox: HubMessage[] = [];
  readonly errors: string[] = [];
  /** Bytes of everything the hub has sent, as UTF-8. */
  bytes = 0;
  /** Resolves with the close code once the hub drops the connection. */
  readonly closed: Promise<number>;
  private readonly socket: WebSocket;
  private readonly waiters: Waiter[] = [];
  private settleClosed: (code: number) => void = () => undefined;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    this.closed = new Promise((resolve) => {
      this.settleClosed = resolve;
    });
    socket.addEventListener('message', (event) => {
      const text = String(event.data);
      this.bytes += Buffer.byteLength(text, 'utf8');
      const parsed = parseHubMessage(text);
      if (!parsed.ok) {
        this.errors.push(parsed.error);
        return;
      }
      this.inbox.push(parsed.value);
      const at = this.waiters.findIndex((w) => w.test(parsed.value));
      if (at >= 0) this.waiters.splice(at, 1)[0]?.resolve(parsed.value);
    });
    socket.addEventListener('close', (event) => this.settleClosed(event.code));
    socket.addEventListener('error', () => undefined);
  }

  static open(url: string): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolve(new Client(socket)), { once: true });
      socket.addEventListener('error', () => reject(new Error(`could not connect to ${url}`)), { once: true });
    });
  }

  /** Open a socket and say hello; resolves once the hub has welcomed it. */
  static async watch(url: string, clientId: string, options: { token?: string; code?: string; version?: number } = {}): Promise<Client> {
    const client = await Client.open(url);
    client.send({ type: 'hello', clientId, version: options.version ?? PROTOCOL_VERSION, token: options.token, code: options.code });
    await client.until((m) => m.type === 'welcome' || m.type === 'error');
    return client;
  }

  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  /** Send something exactly as written, well formed or not. */
  sendRaw(text: string): void {
    this.socket.send(text);
  }

  /** The next message that passes `test`, from those that arrived after inbox position `from` or later. */
  until(test: (message: HubMessage) => boolean, timeoutMs = 5000, from = 0): Promise<HubMessage> {
    const arrived = this.inbox.slice(from).find(test);
    if (arrived) return Promise.resolve(arrived);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = this.waiters.findIndex((w) => w.test === test && w.from === from);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error(`no such message within ${timeoutMs} ms; received ${this.inbox.map((m) => m.type).join(', ') || 'nothing'}`));
      }, timeoutMs);
      this.waiters.push({
        test,
        from,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  }

  drop(): void {
    this.socket.close();
  }
}
