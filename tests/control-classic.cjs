'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cases = require('../src/control-classic.cjs');

function near(actual, expected) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-11, `${actual} != ${expected}`);
}

function answers(index) {
  return cases[index].rounds.map(r => r.expected);
}

test('classic control: six serializable cases, numeric trajectories and finite answer fields', () => {
  assert.equal(cases.length, 6);
  assert.deepEqual(JSON.parse(JSON.stringify(cases)), cases);
  for (const { rounds } of cases) {
    assert.equal(rounds.length, 3);
    assert.equal(new Set(rounds.map(r => r.file)).size, 3);
    for (const { file, material, task, expected } of rounds) {
      assert.match(file, /^[a-z0-9_]+\.json$/);
      assert.ok(Object.keys(material).length);
      const keys = Object.keys(expected);
      assert.ok(keys.length >= 2 && keys.length <= 5);
      for (const key of keys) {
        assert.ok(task.includes(key), key);
        const value = expected[key];
        if (typeof value === 'boolean') continue;
        for (const v of [value].flat()) {
          assert.ok(Number.isFinite(v) && !Object.is(v, -0));
        }
      }
    }
    const first = Object.values(rounds[2].expected)[0];
    assert.ok(Array.isArray(first) && first.length >= 3 && first.length <= 6);
  }
});

test('01: equilibrium, initial conditions and squared-exponential displacement', () => {
  const [model, step, sim] = answers(0);
  assert.deepEqual(model, { num: 0.5, den: [1, 3, 2], poles: [-2, -1] });
  const [a, b] = step.coeff;
  near(step.force, 4 * 0.75);
  near(0.75 + a + b, 0);
  near(-2 * a - b, 0);
  near(step.acc0, 4 * a + b);
  for (let n = 1; n <= 4; n++) {
    const w = 2 ** -n;
    near(sim.position[n - 1], 0.75 * (1 - w) ** 2);
    near(sim.velocity[n - 1], 1.5 * w * (1 - w));
  }
  near(sim.energy, 2 * (675 / 1024) ** 2 + (45 / 512) ** 2);
});

test('02: imaginary-axis factorization and output-only difference equation', () => {
  const [trial, edge, sim] = answers(1);
  assert.deepEqual(trial, { poly: [1, 4, 3, 4], routh: [1, 4, 2, 4], stable: true });
  assert.deepEqual(edge.bounds, [0, 3]);
  assert.ok(edge.omega > 0);
  near(edge.realPole, -4);
  near(edge.omega ** 2, 3);
  near(-edge.realPole * edge.omega ** 2, 4 * edge.bounds[1]);

  // Eliminate both derivative states using D = 4(z-1) in D³ + 4D² + 3D + 4.
  const y = [0, 0, 0];
  for (let n = 0; n <= 5; n++) {
    y.push(2 * y[n + 2] - 19 / 16 * y[n + 1] + y[n] / 8 + 1 / 16);
  }
  assert.deepEqual(sim.output, y.slice(3, 7));
  assert.deepEqual(sim.rate, y.slice(3, 7).map((v, j) => 4 * (y[j + 4] - v)));
  near(sim.acc, 16 * (y[8] - 2 * y[7] + y[6]));
});

test('03: reconstruct actuation from the plant and sum anti-windup corrections', () => {
  const [pid, start, sim] = answers(2);
  assert.deepEqual(pid, { weights: [1.5, -2, 0.5], integral: [0.5, 0.75] });
  assert.deepEqual(start, { q: 3, u: 1, I1: -0.5, y1: 0.5 });
  const y = [0, start.y1, ...sim.output];
  const u = [start.u, ...sim.actuator];
  let errorSum = 0, correction = 0;
  for (let k = 0; k < 6; k++) {
    const r = k < 2 ? 2 : 0.5;
    const d = k < 3 ? 0 : 0.25;
    near(2 * y[k + 1] - y[k] + d, u[k]);
    const raw = 1.5 * r - 2 * y[k] + 0.5 * (y[k - 1] ?? 0) + errorSum / 2 + correction * 0.75;
    if (k < 2) {
      assert.ok(raw > 1);
      near(u[k], 1);
    } else {
      assert.ok(Math.abs(raw) < 1);
      near(u[k], raw);
    }
    errorSum += r - y[k];
    correction += u[k] - raw;
  }
  near(correction, -2.5);
  near(sim.I6, errorSum / 2 + 0.75 * correction);
});

test('04: verify controllability, pole placement and exact momentum balance', () => {
  const [model, design, sim] = answers(3);
  assert.deepEqual(model.A, [1, 1, 0, 1]);
  assert.deepEqual(model.B, [0.25, 0.5]);
  near(model.detC, 0.25 * 0.5 - 0.75 * 0.5);
  assert.equal(model.controllable, true);
  const [a, b, c, d] = design.closed;
  assert.deepEqual(design.poly, [1, -0.75, 0.125]);
  near(a + d, 0.75);
  near(a * d - b * c, 0.125);
  const [kp, kv] = design.K;
  assert.deepEqual(design.closed, [1 - kp / 4, 1 - kv / 4, -kp / 2, 1 - kv / 2]);
  const x = [4, ...sim.position], v = [0, ...sim.velocity];
  for (let k = 0; k < 4; k++) {
    near(x[k + 1], 9 * 0.5 ** (k + 1) - 5 * 0.25 ** (k + 1));
    near(x[k + 1] - x[k], (v[k + 1] + v[k]) / 2);
    near(2 * (v[k + 1] - v[k]), sim.force[k]);
  }
});

test('05: independent error propagation with a single measurement impulse', () => {
  const [model, design, sim] = answers(4);
  assert.deepEqual(model, { O: [1, 0, 0.75, 0.5], detO: 0.5, observable: true });
  assert.deepEqual(design.poly, [1, -0.25, -0.125]);
  const [a, b, c, d] = design.M;
  near(a + d, 0.25);
  near(a * d - b * c, -0.125);
  assert.deepEqual(design.L, [0.75 - a, -c]);
  near(b, 0.5);
  near(d, 1);
  let e1 = 1, e2 = -0.5;
  for (let k = 0; k < 4; k++) {
    const noise = k === 1 ? 0.25 : 0;
    near(sim.innovation[k], e1 + noise);
    [e1, e2] = [-0.75 * e1 + 0.5 * e2 - 1.5 * noise, -1.25 * e1 + e2 - 1.25 * noise];
    near(sim.error1[k], e1);
    near(sim.error2[k], e2);
  }
  // The true terminal state follows from A^4 X0 + (A^3 - A) B.
  near(sim.estimate4[0] + e1, -47 / 128);
  near(sim.estimate4[1] + e2, -0.5);
});

test('06: Bellman identities, trajectory and unconstrained first-order optimality', () => {
  const [last, previous, sim] = answers(5);
  assert.deepEqual(last.form, [5, 2, 2]);
  const P = [...previous.P, last.P2, 1], K = [...previous.K, last.K2];
  const x = [5, ...sim.state];
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    const u = sim.input[k];
    near(u, -K[k] * x[k]);
    near(u + P[k + 1] * x[k + 1], 0);
    near(x[k + 1] - u, 2 * x[k]);
    if (k < 2) near(previous.multiplier[k], x[k + 1] / x[k]);
    near(sim.stage[k], x[k] ** 2 + u ** 2);
    near(P[k] * x[k] ** 2, sim.stage[k] + P[k + 1] * x[k + 1] ** 2);
    sum += sim.stage[k];
  }
  near(sim.terminal, x[3] ** 2);
  near(sim.total, sum + sim.terminal);
  near(sim.total, 25 * P[0]);
  near(sim.total, 105);
});
