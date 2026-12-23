/**
 * The events' screens: the events list (L, or the EVENTS button), a prompt near a start
 * marker, and the medal, inside the race's result card. `eventsReadout` turns the director's state
 * into plain values; `EventsHudView` draws them in the DOM.
 */
import { MEDAL_NAMES, type EventType, type Medal } from '@meridian/world-import/browser';
import { formatTime } from '../race/race.ts';
import type { EventDirector } from './director.ts';

export const TYPE_NAMES: Record<EventType, string> = {
  race: 'Street race',
  'time-attack': 'Time attack',
  circuit: 'Circuit',
  challenge: 'Challenge',
};

export interface EventRow {
  id: string;
  name: string;
  type: string;
  description: string;
  /** Best medal held. */
  medal: Medal;
  best?: string;
  /** Gold, silver and bronze times. */
  targets: string;
}

export interface EventsReadout {
  rows: EventRow[];
  /** "3 of 12 medals" style summary. */
  summary: string;
  /** Near a marker (not racing): the event there. */
  near?: { name: string; type: string; medal: Medal };
  /** With the race result of an event. */
  award?: { medal: Medal; line: string; next?: string; newMedal: boolean };
}

export interface EventsHudSink {
  show(readout: EventsReadout): void;
  /** Called with an event id when the player picks one in the list. */
  onPick?: (id: string) => void;
}

/** The list, the prompt near a marker within `nearRange` metres, and the award. */
export function eventsReadout(
  director: EventDirector,
  player: { x: number; z: number } | undefined,
  racing: boolean,
  nearRange = 60,
): EventsReadout {
  const rows = director.entries.map(({ event }): EventRow => {
    const p = director.progressOf(event.id);
    const m = event.medals;
    return {
      id: event.id,
      name: event.name,
      type: TYPE_NAMES[event.type],
      description: event.description ?? '',
      medal: p?.medal ?? 0,
      best: p?.best !== undefined ? formatTime(p.best) : undefined,
      targets: `🥇 ${formatTime(m.gold)} · 🥈 ${formatTime(m.silver)} · 🥉 ${formatTime(m.bronze)}`,
    };
  });
  const won = rows.reduce((n, r) => n + r.medal, 0);
  const near = !racing && player ? director.nearest(player.x, player.z, nearRange) : undefined;
  const a = racing ? director.lastAward : undefined;
  const entry = a && director.entries.find((e) => e.event.id === a.event);
  let award: EventsReadout['award'];
  if (a && entry) {
    const m = entry.event.medals;
    const goals: [Medal, number][] = [
      [1, m.bronze],
      [2, m.silver],
      [3, m.gold],
    ];
    const next = goals.find(([medal]) => medal > a.medal);
    award = {
      medal: a.medal,
      newMedal: a.newMedal,
      line:
        // The result above it already says whether time ran out.
        a.medal ? `${MEDAL_NAMES[a.medal]} medal` : 'No medal',
      next: next ? `${MEDAL_NAMES[next[0]]}: ${formatTime(next[1])}` : undefined,
    };
  }
  return {
    rows,
    summary: rows.length ? `${won} of ${rows.length * 3} stars` : 'No events in this world',
    near: near && {
      name: near.entry.event.name,
      type: TYPE_NAMES[near.entry.event.type],
      medal: director.progressOf(near.entry.event.id)?.medal ?? 0,
    },
    award,
  };
}

/** Stars as two spans: those won in gold, the rest dimmed. */
function starSpans(doc: Document, m: Medal, cls = 'stars'): HTMLSpanElement {
  const span = doc.createElement('span');
  span.className = cls;
  span.setAttribute('aria-label', `${m} of 3 stars`);
  const off = doc.createElement('span');
  off.className = 'off';
  off.textContent = '★'.repeat(3 - m);
  span.append('★'.repeat(m), off);
  return span;
}

const CSS = `
.events-button { position: fixed; right: 12px; top: 92px; font: 600 12px system-ui, sans-serif; padding: 6px 10px;
  border-radius: 6px; border: 1px solid #fff6; background: var(--hud-panel); color: var(--hud-text); cursor: pointer; }
.events-list { position: fixed; right: 12px; top: 124px; width: min(360px, 90vw); max-height: 70vh; overflow: auto;
  background: #0b0d10f0; color: var(--hud-text); border-radius: 8px; padding: 10px; font: 13px system-ui, sans-serif; }
.events-list h3 { margin: 0 0 6px; font-size: 14px; }
.events-list .summary { color: var(--hud-muted); font-size: 12px; margin-bottom: 8px; }
.events-list .row { padding: 8px; border-radius: 6px; cursor: pointer; }
.events-list .row:hover { background: #ffffff14; }
.events-list .row .title { display: flex; justify-content: space-between; font-weight: 600; }
.events-list .row .stars { color: var(--hud-gold); letter-spacing: 1px; }
.events-list .row .sub { color: var(--hud-muted); font-size: 12px; }
.events-near { position: fixed; left: 50%; bottom: 18%; transform: translateX(-50%); pointer-events: none;
  background: var(--hud-panel); color: var(--hud-text); padding: 8px 14px; border-radius: 8px; font: 14px system-ui, sans-serif;
  text-align: center; }
.events-near .stars { color: var(--hud-gold); }
.events-award { margin-top: 8px; font: 600 18px system-ui, sans-serif; }
.events-award .stars { display: inline-block; color: var(--hud-gold); font-size: 30px; letter-spacing: 2px; }
.events-award .next { font: 13px system-ui, sans-serif; color: var(--hud-muted); }
.events-award .new { color: var(--hud-good); }
.events-list .stars .off, .events-near .stars .off, .events-award .stars .off { color: #ffffff40; }
`;

export class EventsHudView implements EventsHudSink {
  onPick?: (id: string) => void;
  private readonly doc: Document;
  private readonly button: HTMLButtonElement;
  private readonly list: HTMLDivElement;
  private readonly near: HTMLDivElement;
  private readonly award: HTMLDivElement;
  private open = false;
  private shownList = '';
  private shownNear = '';
  private shownAward = '';

  /** `awardParent` is where the medal goes: the race result's card. */
  constructor(doc: Document, awardParent: HTMLElement) {
    this.doc = doc;
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.append(style);
    this.button = doc.createElement('button');
    this.button.className = 'events-button';
    this.button.textContent = 'EVENTS';
    this.button.addEventListener('click', () => this.toggle());
    this.list = doc.createElement('div');
    this.list.className = 'events-list';
    this.list.style.display = 'none';
    this.near = doc.createElement('div');
    this.near.className = 'events-near';
    // Hidden until there is something to say: show() only touches what changed.
    this.near.style.display = 'none';
    this.award = doc.createElement('div');
    this.award.className = 'events-award';
    this.award.style.display = 'none';
    awardParent.append(this.award);
    doc.body.append(this.button, this.list, this.near);
    doc.addEventListener('keydown', (e) => {
      if (e.code === 'KeyL' && !e.repeat) this.toggle();
    });
  }

  toggle(): void {
    this.open = !this.open;
    this.list.style.display = this.open ? '' : 'none';
  }

  show(r: EventsReadout): void {
    this.button.style.display = r.rows.length ? '' : 'none';
    const listKey = JSON.stringify([r.rows, r.summary]);
    if (listKey !== this.shownList) {
      this.shownList = listKey;
      const h = this.doc.createElement('h3');
      h.textContent = 'Events';
      const summary = this.doc.createElement('div');
      summary.className = 'summary';
      summary.textContent = r.summary;
      this.list.replaceChildren(
        h,
        summary,
        ...r.rows.map((row) => {
          const d = this.doc.createElement('div');
          d.className = 'row';
          const title = this.doc.createElement('div');
          title.className = 'title';
          const name = this.doc.createElement('span');
          name.textContent = row.name;
          title.append(name, starSpans(this.doc, row.medal));
          const sub = this.doc.createElement('div');
          sub.className = 'sub';
          sub.textContent = [row.type, row.best && `best ${row.best}`, row.description].filter(Boolean).join(' · ');
          const targets = this.doc.createElement('div');
          targets.className = 'sub';
          targets.textContent = row.targets;
          d.append(title, sub, targets);
          d.addEventListener('click', () => {
            this.onPick?.(row.id);
            if (this.open) this.toggle();
          });
          return d;
        }),
      );
    }
    const nearKey = r.near ? JSON.stringify(r.near) : '';
    if (nearKey !== this.shownNear) {
      this.shownNear = nearKey;
      this.near.style.display = r.near ? '' : 'none';
      if (r.near) {
        this.near.replaceChildren(
          `${r.near.type}: ${r.near.name} · drive into the marker to start `,
          starSpans(this.doc, r.near.medal),
        );
      }
    }
    const awardKey = r.award ? JSON.stringify(r.award) : '';
    if (awardKey !== this.shownAward) {
      this.shownAward = awardKey;
      this.award.style.display = r.award ? '' : 'none';
      if (r.award) {
        const line = (cls: string, text: string) => {
          const d = this.doc.createElement('div');
          d.className = cls;
          d.textContent = text;
          return d;
        };
        const big = this.doc.createElement('div');
        big.append(starSpans(this.doc, r.award.medal));
        this.award.replaceChildren(
          big,
          line(r.award.newMedal ? 'new' : '', r.award.newMedal ? `${r.award.line}: new!` : r.award.line),
          ...(r.award.next ? [line('next', `Next: ${r.award.next}`)] : []),
        );
      }
    }
  }
}
