/**
 * The race HUD: the countdown, the running time, gate and lap counters and, at each gate,
 * the split against the personal best (green ahead, red behind); the result at the finish.
 * `raceReadout` turns the director's state into plain values; `RaceHudView` draws them in
 * the DOM (top centre), changing only text and classes each frame. Its result card has a
 * place for an event's medal (`award`), so the two read as one card.
 */
import type { RaceDirector } from './director.ts';
import { formatDelta, formatTime, type RaceEvent } from './race.ts';

export interface RaceReadout {
  /** Nothing to show: no course set up. */
  active: boolean;
  course: string;
  /** 3, 2, 1 during the countdown; 'GO' just after; '' otherwise. */
  lights: string;
  time: string;
  gates: string;
  laps?: string;
  best?: string;
  /** This frame's split deltas (seconds; negative = ahead of the best). */
  splits: number[];
  /** A countdown race: the time left on the clock. */
  clock?: string;
  /** Driving against the route. */
  wrongWay?: boolean;
  /** Off the route: whole seconds until the car is put back. */
  offRoute?: number;
  /** This frame's one-off notices: time added at a bonus gate, a reset. */
  notices: string[];
  result?: { time: string; best?: string; improved: boolean; delta?: string; timedOut?: boolean };
  /** Keys, and the courses there are. */
  hint: string;
}

export interface RaceHudSink {
  show(readout: RaceReadout): void;
}

export function raceReadout(
  director: Pick<RaceDirector, 'run' | 'course' | 'result' | 'events' | 'courses'>,
): RaceReadout {
  const hint = director.courses.length > 1 ? 'R restart · C next course · Esc leave' : 'R restart · Esc leave';
  const run = director.run;
  const course = director.course;
  if (!course) {
    return {
      active: false,
      course: '',
      lights: '',
      time: '',
      gates: '',
      splits: [],
      notices: [],
      hint: director.courses.length ? `R race: ${director.courses[0].name}` : '',
    };
  }
  const splits = director.events
    .filter((e): e is RaceEvent & { split: NonNullable<RaceEvent['split']> } => e.kind === 'gate' && !!e.split)
    .flatMap((e) => (e.split.delta === undefined ? [] : [e.split.delta / (run?.race.tickRate ?? 120)]));
  if (!run) {
    return {
      active: true,
      course: course.name,
      lights: '',
      time: 'getting ready…',
      gates: '',
      splits,
      notices: [],
      hint,
    };
  }
  const notices = director.events.flatMap((e) => {
    if (e.kind === 'reset')
      return [
        `${e.fell ? 'Off the map' : 'Off the route'}: back ${run.race.route ? 'on the road' : 'to the last gate'}`,
      ];
    if (e.kind === 'bonus' && e.split) {
      const bonus = course.gates[e.split.gate].bonus ?? 0;
      return [`+${bonus.toFixed(1)} s`];
    }
    return [];
  });
  const race = run.race;
  const sinceGo = race.ticks - race.countdownTicks;
  const lights =
    race.phase === 'countdown' ? String(race.countdown) : sinceGo >= 0 && sinceGo < race.tickRate ? 'GO' : '';
  const passed = race.splits.length;
  const r = director.result;
  return {
    active: true,
    course: course.name,
    lights,
    time: formatTime(race.raceTicks / race.tickRate),
    gates: `${Math.min(passed, race.gateCount)}/${race.gateCount}`,
    laps: course.kind === 'circuit' ? `lap ${Math.min(course.laps, race.laps.length + 1)}/${course.laps}` : undefined,
    best: run.best ? formatTime(run.best.ticks / run.best.tickRate) : undefined,
    splits,
    clock: race.clockTicks !== undefined ? formatTime(race.clockTicks / race.tickRate) : undefined,
    wrongWay: race.wrongWay || undefined,
    offRoute: race.offRoute,
    notices,
    result: r && {
      time: formatTime(r.time),
      best: r.best !== undefined ? formatTime(r.best) : undefined,
      improved: r.improved,
      delta: r.best !== undefined && !r.timedOut ? formatDelta(r.time - r.best) : undefined,
      timedOut: r.timedOut,
    },
    hint,
  };
}

const CSS = `
/* Text sits on dark panels: the sky and the streets behind it can be any brightness. */
.race { position: fixed; left: 50%; top: 12px; transform: translateX(-50%); pointer-events: none; text-align: center;
  width: max-content; max-width: 96vw;
  color: var(--hud-text); font-variant-numeric: tabular-nums; }
.race > div { width: fit-content; margin-inline: auto; border-radius: 8px; background: var(--hud-panel); }
.race .head { padding: 6px 16px 8px; }
.race .name { font-size: 12px; color: var(--hud-muted); }
.race .time { font: 600 30px/1.1 system-ui, sans-serif; }
.race .meta { font-size: 13px; }
.race .meta span + span { margin-left: 12px; }
.race .split, .race .notice { padding: 1px 10px; margin-top: 4px; }
.race .split { font: 600 18px/1.3 system-ui, sans-serif; min-height: 1.3em; opacity: 0; transition: opacity .3s; }
.race .split.show { opacity: 1; }
.race .split.ahead { color: var(--hud-good); }
.race .split.behind { color: var(--hud-bad); }
.race .lights { font: 800 96px/1 system-ui, sans-serif; margin-top: 16vh; padding: 6px 28px 12px; }
.race .lights.go { color: var(--hud-good); }
.race .result { margin-top: 6vh; padding: 14px 22px; }
.race .result .big { font: 700 34px/1.2 system-ui, sans-serif; }
.race .result .pb { color: var(--hud-good); font-weight: 600; }
.race .result .again { color: var(--hud-muted); margin-top: 8px; }
.race .hint { font-size: 12px; color: var(--hud-muted); margin-top: 4px; }
.race .clock { font: 700 22px/1.2 system-ui, sans-serif; color: var(--hud-gold); }
.race .clock.low { color: var(--hud-bad); }
.race .notice { font: 600 18px/1.3 system-ui, sans-serif; min-height: 1.3em; color: var(--hud-gold); opacity: 0; transition: opacity .3s; }
.race .notice.show { opacity: 1; }
.race .wrong { font: 800 34px/1.2 system-ui, sans-serif; color: var(--hud-bad); margin-top: 6vh; padding: 4px 18px; }
.race .result .out { color: var(--hud-bad); font-weight: 600; }
.race-hint { position: fixed; left: 50%; top: 12px; transform: translateX(-50%); font-size: 13px;
  pointer-events: none; padding: 4px 10px; border-radius: 8px; background: var(--hud-panel); color: var(--hud-text); }
`;

export class RaceHudView implements RaceHudSink {
  private readonly root: HTMLDivElement;
  private readonly idle: HTMLDivElement;
  private readonly name: HTMLDivElement;
  private readonly time: HTMLDivElement;
  private readonly meta: HTMLDivElement;
  private readonly split: HTMLDivElement;
  private readonly lights: HTMLDivElement;
  private readonly result: HTMLDivElement;
  private readonly resultLines: HTMLDivElement;
  /** In the result card, under the time: where an event's medal goes. */
  readonly award: HTMLDivElement;
  private readonly hint: HTMLDivElement;
  private readonly clock: HTMLDivElement;
  private readonly notice: HTMLDivElement;
  private readonly wrong: HTMLDivElement;
  private splitUntil = 0;
  private noticeUntil = 0;
  private readonly now: () => number;

  constructor(doc: Document, now = () => performance.now()) {
    this.now = now;
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.append(style);
    const div = (cls: string, parent: HTMLElement) => {
      const d = doc.createElement('div');
      d.className = cls;
      parent.append(d);
      return d;
    };
    this.idle = div('race-hint', doc.body);
    this.root = div('race', doc.body);
    const head = div('head', this.root);
    this.name = div('name', head);
    this.time = div('time', head);
    this.clock = div('clock', head);
    this.meta = div('meta', head);
    this.hint = div('hint', head);
    this.split = div('split', this.root);
    this.notice = div('notice', this.root);
    this.wrong = div('wrong', this.root);
    this.lights = div('lights', this.root);
    this.result = div('result', this.root);
    this.resultLines = div('lines', this.result);
    this.award = div('award', this.result);
    div('again', this.result).textContent = 'R to race again';
    // Nothing shows until the first readout (the page is up well before the game has loaded).
    this.root.style.display = this.idle.style.display = 'none';
  }

  show(r: RaceReadout): void {
    this.root.style.display = r.active ? '' : 'none';
    this.idle.style.display = r.active || !r.hint ? 'none' : '';
    if (!r.active) {
      this.idle.textContent = r.hint;
      return;
    }
    this.name.textContent = r.course;
    this.time.textContent = r.time;
    this.meta.textContent = [r.gates && `gate ${r.gates}`, r.laps, r.best && `best ${r.best}`]
      .filter(Boolean)
      .join('   ');
    this.hint.textContent = r.hint;
    const delta = r.splits[r.splits.length - 1];
    // A new attempt (counting down) clears the last attempt's split.
    if (/^\d$/.test(r.lights)) this.splitUntil = 0;
    if (delta !== undefined) {
      this.split.textContent = formatDelta(delta);
      this.split.className = `split show ${delta <= 0 ? 'ahead' : 'behind'}`;
      this.splitUntil = this.now() + 3000;
    } else if (this.now() > this.splitUntil) this.split.classList.remove('show');
    this.clock.style.display = r.clock ? '' : 'none';
    if (r.clock) {
      this.clock.textContent = `⏱ ${r.clock}`;
      this.clock.classList.toggle('low', parseFloat(r.clock) < 10 && !r.clock.includes(':'));
    }
    // Off the road matters more than which way: it ends in a reset.
    const warning = r.offRoute !== undefined ? `BACK TO THE ROAD: ${r.offRoute}` : r.wrongWay ? 'WRONG WAY' : '';
    this.wrong.textContent = warning;
    this.wrong.style.display = warning ? '' : 'none';
    if (r.notices.length) {
      this.notice.textContent = r.notices[r.notices.length - 1];
      this.notice.classList.add('show');
      this.noticeUntil = this.now() + 2500;
    } else if (this.now() > this.noticeUntil) this.notice.classList.remove('show');
    this.lights.textContent = r.lights;
    this.lights.className = `lights${r.lights === 'GO' ? ' go' : ''}`;
    this.lights.style.display = r.lights ? '' : 'none';
    this.result.style.display = r.result ? '' : 'none';
    // The result says it all, and on a phone it needs the room.
    this.split.style.display = this.notice.style.display = this.hint.style.display = r.result ? 'none' : '';
    if (r.result) {
      const lines: [string, string][] = r.result.timedOut
        ? [
            ['big', 'Out of time'],
            ['out', `${r.result.time} driven`],
          ]
        : [
            ['big', r.result.time],
            [
              r.result.improved ? 'pb' : '',
              r.result.improved
                ? r.result.best
                  ? `New personal best (${r.result.delta})`
                  : 'Personal best set'
                : `Best ${r.result.best} (${r.result.delta})`,
            ],
          ];
      this.resultLines.replaceChildren(
        ...lines.map(([cls, text]) => {
          const d = document.createElement('div');
          d.className = cls;
          d.textContent = text;
          return d;
        }),
      );
    }
  }
}
