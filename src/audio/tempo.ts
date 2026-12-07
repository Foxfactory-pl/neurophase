/**
 * Tempo map: BPM as a piecewise-linear function of track time.
 * Beat position is the integral of bpm/60 over time, so beats stay continuous through ramps.
 *
 * Example (manifest.json):  "tempo": [{ "t": 0, "bpm": 128 }, { "t": 600, "bpm": 134 }, { "t": 1500, "bpm": 140 }]
 * BPM is constant before the first and after the last point.
 */
export interface TempoPoint {
  t: number;
  bpm: number;
}

export class TempoMap {
  private pts: TempoPoint[];
  private beatAtPt: number[];

  constructor(points: TempoPoint[]) {
    if (!points.length) points = [{ t: 0, bpm: 120 }];
    this.pts = [...points].sort((a, b) => a.t - b.t);
    if (this.pts[0].t > 0) this.pts.unshift({ t: 0, bpm: this.pts[0].bpm });
    this.beatAtPt = [0];
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1];
      const b = this.pts[i];
      this.beatAtPt.push(this.beatAtPt[i - 1] + ((a.bpm + b.bpm) / 2 / 60) * (b.t - a.t));
    }
  }

  bpmAt(t: number): number {
    const p = this.pts;
    if (t <= p[0].t) return p[0].bpm;
    for (let i = 1; i < p.length; i++) {
      if (t < p[i].t) {
        const a = p[i - 1];
        const b = p[i];
        return a.bpm + ((b.bpm - a.bpm) * (t - a.t)) / (b.t - a.t);
      }
    }
    return p[p.length - 1].bpm;
  }

  beatAt(t: number): number {
    const p = this.pts;
    if (t <= 0) return (t * p[0].bpm) / 60;
    let i = 0;
    while (i + 1 < p.length && p[i + 1].t <= t) i++;
    const a = p[i];
    const dt = t - a.t;
    if (i + 1 >= p.length) return this.beatAtPt[i] + (a.bpm / 60) * dt;
    const b = p[i + 1];
    const slope = (b.bpm - a.bpm) / (b.t - a.t); // bpm per second
    return this.beatAtPt[i] + (a.bpm * dt + 0.5 * slope * dt * dt) / 60;
  }
}
