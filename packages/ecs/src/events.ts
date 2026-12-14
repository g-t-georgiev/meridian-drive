/**
 * Typed event bus for things that happen once (a checkpoint passed, a crash, a gear
 * change), as opposed to state that systems read every tick. Event names are
 * SCREAMING_CASE, matching the convention of Georgi's earlier projects.
 */
export type EventMap = Record<string, unknown>;
type Handler<P> = (payload: P) => void;

export class EventBus<E extends EventMap> {
  private readonly handlers = new Map<keyof E, Set<Handler<never>>>();
  private queue: { name: keyof E; payload: unknown }[] = [];

  /** Subscribes; returns a function that unsubscribes. */
  on<K extends keyof E>(name: K, fn: Handler<E[K]>): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(fn as Handler<never>);
    return () => set!.delete(fn as Handler<never>);
  }

  /** Delivers now. */
  emit<K extends keyof E>(name: K, payload: E[K]): void {
    const set = this.handlers.get(name);
    if (!set) return;
    for (const fn of set) (fn as Handler<E[K]>)(payload);
  }

  /** Queues for delivery at the next `flush` (the scheduler flushes after each step). */
  post<K extends keyof E>(name: K, payload: E[K]): void {
    this.queue.push({ name, payload });
  }

  flush(): void {
    const q = this.queue;
    this.queue = [];
    for (const { name, payload } of q) this.emit(name, payload as E[typeof name]);
  }
}
