/**
 * Engine services (renderer, physics world, asset manager, audio, input, network) are
 * classes behind interfaces, registered once at startup and looked up by token. Systems
 * talk to services, never to each other.
 */
export interface Token<T> {
  readonly name: string;
  /** Type marker only; never set. */
  readonly _type?: T;
}

export const token = <T>(name: string): Token<T> => ({ name });

export class Services {
  private readonly map = new Map<Token<unknown>, unknown>();

  provide<T>(t: Token<T>, service: T): this {
    if (this.map.has(t)) throw new Error(`service ${t.name} is already provided`);
    this.map.set(t, service);
    return this;
  }

  /** Swaps a service that is already provided for a new one (a fresh physics world, say). */
  replace<T>(t: Token<T>, service: T): this {
    if (!this.map.has(t)) throw new Error(`service ${t.name} is not provided`);
    this.map.set(t, service);
    return this;
  }

  get<T>(t: Token<T>): T {
    if (!this.map.has(t)) throw new Error(`service ${t.name} is not provided`);
    return this.map.get(t) as T;
  }

  tryGet<T>(t: Token<T>): T | undefined {
    return this.map.get(t) as T | undefined;
  }

  has(t: Token<unknown>): boolean {
    return this.map.has(t);
  }
}
