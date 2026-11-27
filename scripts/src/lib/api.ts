import { apiUrl } from './env.js';

/** Minimal Flagsmith Admin API client. Paths are taken from fixtures/swagger.json. */
export class Api {
  constructor(private auth: string) {}

  static withToken(token: string) { return new Api(`Token ${token}`); }
  static withApiKey(key: string) { return new Api(`Api-Key ${key}`); }

  async req<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(apiUrl() + path.replace(/^\//, ''), {
      method,
      headers: { Authorization: this.auth, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? safeJson(text) : undefined;
    if (!res.ok) throw new ApiError(method, path, res.status, data ?? text);
    return data as T;
  }
  get = <T = any>(p: string) => this.req<T>('GET', p);
  post = <T = any>(p: string, b?: unknown) => this.req<T>('POST', p, b ?? {});
  patch = <T = any>(p: string, b: unknown) => this.req<T>('PATCH', p, b);

  /** GET a list endpoint, following `next` links for paginated responses. */
  async getAll<T = any>(path: string): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = path;
    while (next) {
      const page: T[] | { results: T[]; next: string | null } = await this.get(next);
      if (Array.isArray(page)) return page;
      out.push(...page.results);
      next = page.next ? page.next.replace(/^.*?\/api\/v1\//, '') : null;
    }
    return out;
  }
}

export class ApiError extends Error {
  constructor(public method: string, public path: string, public status: number, public body: unknown) {
    super(`${method} ${path} → ${status}: ${JSON.stringify(body).slice(0, 400)}`);
  }
}

/** Unauthenticated POST (signup / login). */
export async function publicPost<T = any>(path: string, body: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(apiUrl() + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: (text ? safeJson(text) : undefined) as T };
}

function safeJson(t: string) {
  try { return JSON.parse(t); } catch { return t; }
}
