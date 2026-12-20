'use strict';

function round(file, material, task, expected) {
  return { file, material, task, expected };
}

function springStage() {
  const plant = { mass_kg: 2, damping_Ns_per_m: 6, stiffness_N_per_m: 4 };
  const { mass_kg: m, damping_Ns_per_m: c, stiffness_N_per_m: k } = plant;
  const delta = Math.sqrt(c * c - 4 * m * k);
  const poles = [(-c - delta) / (2 * m), (-c + delta) / (2 * m)];
  const target = { final_position_m: 0.75 };
  const xInf = target.final_position_m;
  const F = k * xInf;
  const a = xInf * poles[1] / (poles[0] - poles[1]);
  const b = -xInf - a;
  const sample = { interval_s: 'ln(2)', indices: [1, 2, 3, 4] };
  const position = [], velocity = [];
  for (const n of sample.indices) {
    const t = n * Math.LN2;
    const first = a * Math.exp(poles[0] * t);
    const second = b * Math.exp(poles[1] * t);
    position.push(xInf + first + second);
    velocity.push(poles[0] * first + poles[1] * second);
  }
  const energy = (k * position.at(-1) ** 2 + m * velocity.at(-1) ** 2) / 2;
  return {
    topic: '弹簧阻尼滑台的建模与阶跃响应',
    rounds: [
      round('stage.json', plant,
        '水平滑台以弹簧自然长度处为原点，向右为正。线性弹簧和黏性阻尼器并联连接滑台与固定墙，忽略其他摩擦。右向外力 F（N）作用于滑台，输出为位移 x（m）。由牛顿定律推导零初值传递函数 X(s)/F(s)。返回常数分子 num、首项归一的分母系数 den（按 s 降幂，含首项）及实极点 poles（单位 s⁻¹，从小到大）。',
        { num: 1 / m, den: [1, c / m, k / m], poles }),
      round('setpoint.json', target,
        '沿用该滑台。t=0 前滑台静止在原点，t=0 起施加恒定阶跃力使最终位移达到指定值。按上一轮从小到大的两极点 p1、p2 将响应写为 x(t)=x∞+a·exp(p1·t)+b·exp(p2·t)。返回阶跃幅值 force（N）、系数 coeff=[a,b]（m）和 t=0⁺ 的加速度 acc0（m/s²）。',
        { force: F, coeff: [a, b], acc0: F / m }),
      round('sample.json', sample,
        '按上轮阶跃和零初值，用连续时间解析解精确采样。t=n·interval_s，ln 为自然对数。依 indices 的顺序返回位移 position（m）和有符号速度 velocity（m/s）两个数组，另返回末采样点滑台动能与弹簧势能之和 energy（J，原点弹性势能为零）。',
        { position, velocity, energy }),
    ],
  };
}

function thirdOrderLoop() {
  const plant = { plant_gain: 4, pole_rates_per_s: [1, 3], trial_K: 1 };
  const [a, b] = plant.pole_rates_per_s;
  const c2 = a + b, c1 = a * b, c0 = plant.plant_gain * plant.trial_K;
  const upper = c2 * c1 / plant.plant_gain;
  const simulation = { K: plant.trial_K, step_height: 1, h_s: 0.25, indices: [3, 4, 5, 6] };
  let y = 0, v = 0, acc = 0;
  const output = [], rate = [];
  const h = simulation.h_s;
  for (let n = 1; n <= simulation.indices.at(-1); n++) {
    const jerk = simulation.K * plant.plant_gain * (simulation.step_height - y) - c2 * acc - c1 * v;
    [y, v, acc] = [y + h * v, v + h * acc, acc + h * jerk];
    if (simulation.indices.includes(n)) {
      output.push(y);
      rate.push(v);
    }
  }
  return {
    topic: '三阶反馈环的劳斯判据与动态响应',
    rounds: [
      round('loop.json', plant,
        '连续对象 G(s)=g/[s(s+a)(s+b)]，g 为 plant_gain，[a,b] 为 pole_rates_per_s，s 按秒计。采用单位负反馈，输入对象的信号为 K(r−y)，参考 r 与输出 y 已归一化。取 K=trial_K，返回首一闭环特征多项式系数 poly 和标准劳斯表首列 routh（均按 s³ 至 s⁰ 排列，各行不额外缩放），以及闭环是否渐近稳定的布尔值 stable。',
        { poly: [1, c2, c1, c0], routh: [1, c2, c1 - c0 / c2, c0], stable: c1 * c2 > c0 && c0 > 0 }),
      round('boundary.json', { varied_parameter: 'K', domain: 'all real numbers' },
        '固定对象与反馈结构，用劳斯判据求实增益 K 使闭环渐近稳定的开区间，返回 bounds=[下界,上界]。在上界处将特征多项式因式分解，返回纯虚共轭极点的正角频率 omega（rad/s）和剩余实极点 realPole（s⁻¹，保留符号）。',
        { bounds: [0, upper], omega: Math.sqrt(c1), realPole: -c2 }),
      round('response.json', simulation,
        '按文件指定的 K，令 t≥0 时 r 恒为 step_height。由闭环方程建立状态 [y,v,a_y]=[输出,输出一阶导,输出二阶导]，t=0 三者均为零。按步长 h_s（秒）用显式欧拉法仿真，三项均用第 n 步旧值同时推进至 n+1，t_n=n·h_s。按 indices 顺序返回 output（y 数组）、rate（v 数组，s⁻¹），另返回末采样时刻的二阶导 acc（s⁻²）。',
        { output, rate, acc }),
    ],
  };
}

function saturatedPid() {
  const pid = { T_s: 0.5, Kp: 1.5, Ki_per_s: 1, Kd_s: 0.25, Kaw_per_s: 1.5, limits: [-1, 1] };
  const { T_s: T, Kp, Ki_per_s: Ki, Kd_s: Kd, Kaw_per_s: Kaw, limits: [lo, hi] } = pid;
  const initial = { y_minus1: 0, y0: 0, I0: 0, r0: 2, d0: 0, retention: 0.5 };
  const sequence = { k: [1, 2, 3, 4, 5], r: [2, 0.5, 0.5, 0.5, 0.5], d: [0, 0, 0.25, 0.25, 0.25] };
  let prev = initial.y_minus1, y = initial.y0, I = initial.I0;
  function advance(r, d) {
    const error = r - y;
    const q = Kp * error + I - Kd * (y - prev) / T;
    const u = Math.min(hi, Math.max(lo, q));
    I += T * (Ki * error + Kaw * (u - q));
    [prev, y] = [y, initial.retention * y + (1 - initial.retention) * (u - d)];
    return { q, u, I, y };
  }
  const first = advance(initial.r0, initial.d0);
  const output = [], actuator = [];
  for (const [j, r] of sequence.r.entries()) {
    const next = advance(r, sequence.d[j]);
    output.push(next.y);
    actuator.push(next.u);
  }
  return {
    topic: '离散 PID 的反算抗饱和与负载扰动',
    rounds: [
      round('pid.json', pid,
        '所有信号均归一化，T=T_s（秒）。令 e[k]=r[k]−y[k]。位置式 PID 的限幅前指令 q 用比例项、当前积分输出 I[k] 及对测量 y 的负微分项（后向差分）相加。将 q 截断到 limits=[下限,上限] 得 u。积分输出的变化率取 Ki·e+Kaw·(u−q)，用前向欧拉更新。返回 q[k]=w0·r[k]+w1·y[k]+w2·y[k−1]+I[k] 的 weights=[w0,w1,w2]，以及 I[k+1]−I[k]=a·e[k]+b·(u[k]−q[k]) 的 integral=[a,b]。',
        { weights: [Kp, -Kp - Kd / T, Kd / T], integral: [T * Ki, T * Kaw] }),
      round('start.json', initial,
        '对象已离散化，y[k+1]=retention·y[k]+(1−retention)·(u[k]−d[k])，d 为负载。y_minus1 表示 y[−1]，下标 0 表示 k=0。沿用上轮控制器，先用旧值算 q、限幅得 u，再同时更新 I 和 y。返回 k=0 时的 q、u 及更新后的 I1、y1，均为归一化标量。',
        { q: first.q, u: first.u, I1: first.I, y1: first.y }),
      round('load.json', sequence,
        '承接上轮的 I[1]、y[1] 和 y[0]，按同一时序与离散方程继续，数组 r、d 与 k 逐项对应。每步都进行限幅和反算更新。按 k 升序返回更新后的 output=[y[2],…,y[6]]、实际执行量 actuator=[u[1],…,u[5]]，以及末次更新后的积分输出 I6，均为归一化量。',
        { output, actuator, I6: I }),
    ],
  };
}

function polePlacement() {
  const plant = { mass_kg: 2, sample_s: 1 };
  const { mass_kg: m, sample_s: h } = plant;
  const bp = h * h / (2 * m), bv = h / m;
  const controlDet = -h * bv ** 2;
  const design = { desired_poles: [0.25, 0.5] };
  const [p, q] = design.desired_poles;
  const kp = (1 - p) * (1 - q) / (h * bv);
  const kv = (2 - p - q - bp * kp) / bv;
  const run = { position0_m: 4, velocity0_m_per_s: 0, steps: 4 };
  let x = run.position0_m, v = run.velocity0_m_per_s;
  const position = [], velocity = [], force = [];
  for (let k = 0; k < run.steps; k++) {
    const u = -kp * x - kv * v;
    [x, v] = [x + h * v + bp * u, v + bv * u];
    position.push(x);
    velocity.push(v);
    force.push(u);
  }
  return {
    topic: '采样力控系统的可控性与极点配置',
    rounds: [
      round('carriage.json', plant,
        '无摩擦水平小车由有符号的力 u（N）驱动，向右为正，无其他水平力。状态 X=[位置 x（m）,速度 v（m/s）]ᵀ。采样周期 sample_s 秒，每个区间内力零阶保持。精确离散化得 X[k+1]=A·X[k]+B·u[k]。返回 A（按行展开为一维数组）、B（从上到下）、可控性矩阵 [B,AB] 的行列式 detC 和是否完全可控的布尔值 controllable。',
        { A: [1, h, 0, 1], B: [bp, bv], detC: controlDet, controllable: controlDet !== 0 }),
      round('poles.json', design,
        '沿用上述离散对象，使用 u[k]=−K·X[k] 将闭环极点配置到 desired_poles。返回首一目标特征多项式 poly（按 z 降幂，含首项）、增益 K=[位置增益,速度增益]（依次为 N/m 和 N·s/m）和闭环状态矩阵 closed（按行展开为一维数组）。',
        { poly: [1, -p - q, p * q], K: [kp, kv], closed: [1 - bp * kp, h - bp * kv, -bv * kp, 1 - bv * kv] }),
      round('release.json', run,
        '以文件中的位置和速度为 k=0 初值，使用上轮反馈，无参考输入、限幅或扰动。每个采样点先计算力，再以该力保持一个采样周期，按精确离散方程推进。返回 position 和 velocity 两数组（分别为 k=1 至 steps 的位置 m 和速度 m/s）及 force 数组（k=0 至 steps−1 的力 N），均按时间递增并保留正负号。',
        { position, velocity, force }),
    ],
  };
}

function observer() {
  const plant = { A: [[0.75, 0.5], [0, 1]], B: [0.5, 0.25], C: [1, 0], sample_s: 1 };
  const { A: [[a, b], [, d]], B: [b1, b2] } = plant;
  const design = { error_poles: [-0.25, 0.5] };
  const [p, q] = design.error_poles;
  const l1 = a + d - p - q, l2 = (p * q - (a - l1) * d) / b;
  const run = { X0: [1, -0.5], estimate0: [0, 0], u: [1, 0, -1, 0], noise: [0, 0.25, 0, 0] };
  let [x, z] = run.X0, [xh, zh] = run.estimate0;
  const error1 = [], error2 = [], innovation = [];
  for (const [k, u] of run.u.entries()) {
    const residual = x + run.noise[k] - xh;
    [x, z] = [a * x + b * z + b1 * u, d * z + b2 * u];
    [xh, zh] = [a * xh + b * zh + b1 * u + l1 * residual, d * zh + b2 * u + l2 * residual];
    error1.push(x - xh);
    error2.push(z - zh);
    innovation.push(residual);
  }
  return {
    topic: '可观测性与带测量偏差的状态估计',
    rounds: [
      round('sensor.json', plant,
        '已知离散系统 X[k+1]=A·X[k]+B·u[k]，y[k]=C·X[k]。状态按第一、第二分量排列，B 为列向量，C 为行向量，采样周期单位为秒，信号均归一化。返回可观测性矩阵 O（从 C 起按幂次升序逐行堆叠，再按行展开为一维数组）、其行列式 detO 和是否完全可观测的布尔值 observable。',
        { O: [1, 0, a, b], detO: b, observable: b !== 0 }),
      round('estimator.json', design,
        '采用预测型观测器 H[k+1]=A·H[k]+B·u[k]+L·(y[k]−C·H[k])，H 表示估计状态。令误差 E=X−H。无噪声时将误差极点配置为 error_poles。返回首一目标特征多项式 poly（按 z 降幂，含首项）、增益 L（列向量从上到下）及满足 E[k+1]=M·E[k] 的矩阵 M（按行展开为一维数组）。',
        { poly: [1, -p - q, p * q], L: [l1, l2], M: [a - l1, b, -l2, d] }),
      round('measurements.json', run,
        '从真实状态 X0 和估计 estimate0 出发，u 与 noise 的数组下标均为 k=0,…,3。每步先按旧状态测得 y[k]=C·X[k]+noise[k]，计算新息 y[k]−C·H[k]，再按原离散方程和上轮观测器同时推进 X 与 H，二者使用同一个 u[k]。返回 E=X−H 的分量数组 error1、error2（各按 k=1,…,4 排列）、新息数组 innovation（k=0,…,3）及 estimate4=H[4]（第一、第二分量），均为归一化量。',
        { error1, error2, innovation, estimate4: [xh, zh] }),
    ],
  };
}

function finiteHorizon() {
  const plant = { A: 2, B: 1, Q: 1, R: 1, F: 1, N: 3 };
  const { A, B, Q, R, F, N } = plant;
  const P = [], K = [];
  P[N] = F;
  for (let k = N - 1; k >= 0; k--) {
    K[k] = A * B * P[k + 1] / (R + B * B * P[k + 1]);
    P[k] = Q + A * A * P[k + 1] - K[k] * A * B * P[k + 1];
  }
  const run = { x0: 5 };
  const state = [], input = [], stage = [];
  let x = run.x0;
  for (const gain of K) {
    const u = -gain * x;
    stage.push(Q * x ** 2 + R * u ** 2);
    x = A * x + B * u;
    state.push(x);
    input.push(u);
  }
  const terminal = F * x ** 2;
  const total = stage.reduce((sum, value) => sum + value, terminal);
  return {
    topic: '有限时域 LQR 的反向递推与前向代价',
    rounds: [
      round('regulator.json', plant,
        '无约束标量离散系统 x[k+1]=A·x[k]+B·u[k]，各量无量纲。最小化 J=Σ(k=0 至 N−1)(Q·x[k]²+R·u[k]²)+F·x[N]²。令最优剩余代价 V_k(x)=P[k]·x²，最优输入 u[k]=−K[k]·x[k]。将 k=2 的阶段代价加终端代价展开为 αx²+2βxu+γu²（x=x[2]，u=u[2]），配方后返回展开系数 form=[α,β,γ]、最优增益 K2 及代价系数 P2。',
        { form: [Q + F * A ** 2, F * A * B, R + F * B ** 2], K2: K[2], P2: P[2] }),
      round('backward.json', { remaining_steps: [1, 0] },
        '沿用同一代价与动力学，从 P[2] 开始按 remaining_steps 反向执行离散 Riccati 递推。按时间升序返回 P=[P[0],P[1]]、K=[K[0],K[1]] 以及对应的闭环系数 multiplier=[A−B·K[0],A−B·K[1]]。',
        { P: P.slice(0, 2), K: K.slice(0, 2), multiplier: K.slice(0, 2).map(gain => A - B * gain) }),
      round('forward.json', run,
        '用指定的 x[0] 和前三步最优增益作前向仿真。每步先以当前状态算 u[k] 和阶段代价，再按原离散方程推进。返回 state=[x[1],x[2],x[3]]、input=[u[0],u[1],u[2]]、stage（按 k=0,1,2 排列的阶段代价）、终端代价 terminal 及含终端项的总代价 total。用 P[0]·x[0]² 核对 total。所有量均无量纲。',
        { state, input, stage, terminal, total }),
    ],
  };
}

module.exports = [springStage(), thirdOrderLoop(), saturatedPid(), polePlacement(), observer(), finiteHorizon()];
