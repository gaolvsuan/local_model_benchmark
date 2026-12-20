'use strict';

function lyapunov() {
  const w=2, x0=1, y0=0.5, h=0.25;
  const V=(x,y)=>(x*x+w*y*y)/2;
  const K=1/w, lambda=2*Math.min(1,2), initialV=V(x0,y0);
  const x=[x0], y=[y0];
  for (let k=0;k<4;k++) {
    x.push(x[k]+h*(-x[k]+x[k]*y[k]));
    y.push(y[k]+h*(-2*y[k]-K*x[k]**2));
  }
  return {topic:'非线性反馈与 Lyapunov 稳定性',rounds:[
    {
      file:'nonlinear.json',
      material:{units:'t 用 s，x、y、u 无量纲，方程右端按每秒计',plant:['dx/dt = -x + x*y','dy/dt = -2*y + u'],
        energy:'V = (x^2 + w*y^2)/2',w,x0,y0},
      task:'把沿系统轨迹的 dV/dt 写成 A*x²+B*y²+C*x²*y+D*y*u。给出 coeff 数组 [A,B,C,D]、初值 V0 和初始输入 u=0 时的 dV0。dV0 表示导数，保留符号。',
      expected:{coeff:[-1,-2*w,1,w],V0:initialV,dV0:-x0*x0-2*w*y0*y0+x0*x0*y0}
    },
    {
      file:'feedback.json',
      material:{law:'u = -K*x^2',criterion:'对所有实数 x、y 消去 dV/dt 中的三次项',time:'ln(2) s'},
      task:'求反馈系数 K 和使 dV/dt ≤ -lambda*V 对所有状态成立的最大常数 lambda（每秒）。用 V(0)*exp(-lambda*t) 给出指定时刻的上界 bound。用布尔值 global 表示该连续闭环的原点是否全局渐近稳定。',
      expected:{K,lambda,bound:initialV*Math.exp(-lambda*Math.LN2),global:true}
    },
    {
      file:'integration.json',
      material:{step_s:h,steps:4,method:'显式欧拉，t[k]=k*step_s'},
      task:'从给定初值重新仿真闭环。每步用 x[k] 求 u[k]，再用同一时刻的 x[k]、y[k] 和 u[k] 同时推进两个状态。按 k=0…4 顺序给出 x、y 两个数组，并给出第 4 步后的 V4。',
      expected:{x,y,V4:V(x[4],y[4])}
    }
  ]};
}

function sliding() {
  const c=2, limit=0.5, rate=1.5, a=c, K=limit+rate, pole=4, phi=K/pole;
  const x0=0.25, v0=0.25, s0=v0+c*x0, h=0.125, d=[0,-0.5,0.5,-0.5,-0.5];
  const s=[s0], u=[];
  let x=x0, v=v0;
  for (const disturbance of d) {
    const input=-a*v-K*Math.min(1,Math.max(-1,(v+c*x)/phi));
    u.push(input);
    x+=h*v;
    v+=h*(input+disturbance);
    s.push(v+c*x);
  }
  return {topic:'滑模控制的边界层与抗扰',rounds:[
    {
      file:'motion.json',
      material:{units:'t 用 s，x 用 m，v 和 s 用 m/s，u 和 d 用 m/s²',
        plant:['dx/dt = v','dv/dt = u + d'],x0,v0,surface:'s = v + c*x',c,
        law:'u = -a*v - K*sat(s/phi)，phi > 0，sat(z) 将 z 截断到 [-1,1]',
        max_abs_d:limit,required_rate:rate},
      task:'求 s 的初值 s0。选择 a 消去 ds/dt 中单独的 v 项。要求在 |s|≥phi 时，对所有允许的外扰均有 d|s|/dt ≤ -required_rate，求最小 K。提交 s0、a（每秒）、K（m/s²）。',
      expected:{s0,a,K}
    },
    {
      file:'layer.json',
      material:{inside:'|s|<phi 时要求 ds/dt = -p*s + d',p_per_s:pole,constant_d:limit},
      task:'采用上轮最小 K，求边界层半宽 phi（m/s）。从给定初值出发，用上轮规定的到达速率估计首次达到 |s|≤phi 的时间上界 reach（s）。在外扰恒为 constant_d 时，求连续系统的稳态值 steady，按 [s,x] 顺序。',
      expected:{phi,reach:(Math.abs(s0)-phi)/rate,steady:[limit/pole,limit/(pole*c)]}
    },
    {
      file:'loads.json',
      material:{step_s:h,d,method:'显式欧拉，每个 d[k] 作用于第 k 个采样区间，首项 k=0'},
      task:'用此处的分段扰动替换恒定扰动，从原初值出发。每拍按旧状态求 s[k]、u[k]，再用 v[k] 和 u[k]+d[k] 分别同时推进 x、v。提交 s 数组（k=0…5）、u 数组（k=0…4）及终点位置 x5（m）。',
      expected:{s,u,x5:x}
    }
  ]};
}

function adaptive() {
  const x0=2, m0=1, theta=1, hat0=0, r0=1, gamma=2, h=0.25;
  const k=-Math.log(0.25)/Math.LN2, b=gamma, e=[x0-m0], hat=[hat0], u=[];
  let x=x0, m=m0;
  for (let n=0;n<4;n++) {
    u.push(-m+r0-k*e[n]-hat[n]*x);
    hat.push(hat[n]+h*b*e[n]*x);
    x+=h*(theta*x+u[n]);
    m+=h*(-m+r0);
    e.push(x-m);
  }
  return {topic:'自适应跟踪与参数估计',rounds:[
    {
      file:'reference.json',
      material:{units:'时间、状态、输入和参数均已无量纲化',
        plant:'dx/dt = theta*x + u，theta 是未知常数',model:'dm/dt = -m + r',
        errors:'e = x - m，q = hat - theta，hat 为 theta 的在线估计',
        law:'u = -m + r - k*e - hat*x',x0,m0,hat0,r0,
        target:'若估计始终准确，非零跟踪误差经过 ln(2) 个时间单位后变为原值的 1/4'},
      task:'由误差动态和目标求 k。将实际误差方程写成 de/dt = A*e + B*q*x，给出数组 coeff=[A,B]，并按给定初值和初始估计求控制输入 u0。',
      expected:{k,coeff:[-k,-1],u0:u[0]}
    },
    {
      file:'estimator.json',
      material:{candidate:'V = e^2/2 + q^2/(2*gamma)',gamma,update:'d(hat)/dt = b*e*x'},
      task:'选取 b 使 dV/dt 中的 e*q*x 项消失。给出 b、化简后 dV/dt = C*e² 的带符号系数 C 和估计值的初始导数 dhat0。参考输入允许恒为零，布尔值 guaranteed 表示能否对所有有界连续参考输入及所有初值保证 hat 收敛到 theta。',
      expected:{b,C:-k,dhat0:b*e[0]*x0,guaranteed:false}
    },
    {
      file:'tracking.json',
      material:{theta_for_plant_only:theta,constant_r:r0,step:h,steps:4,method:'显式欧拉'},
      task:'从原初值出发，真参数仅供被控对象使用。每拍先由 x[n]、m[n]、hat[n] 求 e[n] 和 u[n]，再按三个连续方程同时推进 x、m、hat。提交 e 和 hat 两个数组（均为 n=0…4），以及 u 数组（n=0…3）。',
      expected:{e,hat,u}
    }
  ]};
}

function predictive() {
  const x0=3, initialPump=0, d=[1,2,0,0,2], capacity=4, target=3, weight=0.25;
  const settings=[0,1,2], maxChange=1;
  const stage=(x,u)=>(x-target)**2+weight*u*u;
  const allowed=(x,u,prev)=>x>=0 && x<=capacity && Math.abs(u-prev)<=maxChange;
  function plans(x,prev,k) {
    const options=[];
    for (const a of settings) {
      const y=x+a-d[k];
      if (!allowed(y,a,prev)) continue;
      for (const b of settings) {
        const z=y+b-d[k+1];
        if (allowed(z,b,a)) options.push({pair:[a,b],cost:stage(y,a)+stage(z,b)});
      }
    }
    return options;
  }
  const x=[x0], u=[], initial=plans(x0,initialPump,0);
  let total=0;
  for (let k=0;k<d.length-1;k++) {
    const options=plans(x[k],u[k-1]??initialPump,k);
    const best=options.reduce((l,r)=>l.cost<=r.cost?l:r);
    u.push(best.pair[0]);
    x.push(x[k]+u[k]-d[k]);
    total+=stage(x[k+1],u[k]);
  }
  const ranked=initial.slice().sort((l,r)=>l.cost-r.cost);
  return {topic:'有约束水箱的滚动预测控制（MPC）',rounds:[
    {
      file:'tank.json',
      material:{units:'采样周期 1 s，x 为存水量，u、d 为每拍注水量和用水量，均用 L',
        balance:'x[k+1] = x[k] + u[k] - d[k]',x0,u_minus_1:initialPump,d_first_two:d.slice(0,2),
        limits:'每拍末 0≤x≤capacity，u 只能取 settings 中的值，|u[k]-u[k-1]|≤maxChange',capacity,settings,maxChange},
      task:'从 k=0 开始预测两拍，记 a=u[0]、b=u[1]。把 [x[1],x[2]]ᵀ 写成 g+M*[a,b]ᵀ，提交数组 g、按行展开的 M 和同时满足两拍全部约束的有序对 (a,b) 个数 count。用水量首项对应 k=0。',
      expected:{g:[x0-d[0],x0-d[0]-d[1]],M:[1,0,1,1],count:initial.length}
    },
    {
      file:'objective.json',
      material:{target,weight,stage:'L[k] = (x[k+1]-target)^2 + weight*u[k]^2',
        cost:'J[k] = L[k] + L[k+1]，无额外终端代价',ties:'同分先选 a 小者，再选 b 小者'},
      task:'在 k=0 枚举可行对，按 a 升序、同 a 时按 b 升序给出对应的 J[0] 数组 costs。给出使 J[0] 最小的 pair 数组 [a,b]，以及按代价从小到大排列后第二名减第一名的代价差 gap。',
      expected:{costs:initial.map(p=>p.cost),pair:ranked[0].pair,gap:ranked[1].cost-ranked[0].cost}
    },
    {
      file:'forecast.json',
      material:{d,execute_steps:4,horizon:2,forecast:'每次已知准确的 d[k] 和 d[k+1]，数组从 k=0 开始'},
      task:'从原初值按水量平衡式精确迭代。每拍基于当前水量及上拍实际注水量重新选最优对 [a,b]，仅执行 a。提交 x 数组（k=0…4）、u 数组（k=0…3）和实际运行代价 total，即四个已执行区间的 L[k] 之和。',
      expected:{x,u,total}
    }
  ]};
}

function matlab() {
  const Ts=0.5, a=Math.exp(-Ts), Ad=[1,1-a,0,a], Bd=[Ts-1+a,1-a];
  const p=[0], v=[1], u=Array.from({length:6},(_,k)=>k>=1?2:0);
  for (let k=0;k<5;k++) {
    p.push(p[k]+Ad[1]*v[k]+Bd[0]*u[k]);
    v.push(Ad[3]*v[k]+Bd[1]*u[k]);
  }
  return {topic:'MATLAB 状态空间离散化与阶跃采样',rounds:[
    {
      file:'continuous.json',
      material:{units:'t 用 s，x=[p;v]，位置 p 用 m，速度 v 用 m/s，输入 u 用 m/s²',
        equations:'dx/dt = A*x + B*u，y = C*x + D*u',
        matlab:'A = [0 1; 0 -1]; B = [0;1]; C = [1 0]; D = 0;\nTs = 0.5; G = ss(A,B,C,D);\nGd = c2d(G,Ts,\'zoh\');'},
      task:'按零阶保持精确离散化。先求满足 A²=c*A 的标量 c，再求 x[k+1]=Ad*x[k]+Bd*u[k] 的矩阵。提交 c、按行展开的 Ad 和按 [位置,速度] 顺序的 Bd 两个数组。',
      expected:{c:-1,Ad,Bd}
    },
    {
      file:'sample.json',
      material:{matlab:'k = 0:5; t = k*Ts;\nu = 2*double(k >= 1);\nX = zeros(2,numel(k)); X(:,1) = [0;1];',
        timing:'MATLAB 的第 j 列表示 k=j-1 处的状态，u(j) 在 [t(j),t(j)+Ts) 内保持。'},
      task:'求阶跃首次非零的 MATLAB 数组下标 first 和对应的时刻 time（s）。按上轮精确模型求两次更新后的 X(:,3)，提交数组 state3=[p,v]，以及进入该列的最后一次更新所用的输入下标 used。',
      expected:{first:u.findIndex(value=>value!==0)+1,time:Ts,state3:[p[2],v[2]],used:2}
    },
    {
      file:'loop.json',
      material:{matlab:'[Ad,Bd,Cd,Dd] = ssdata(Gd);\nfor j = 1:numel(k)\n    y(j) = Cd*X(:,j) + Dd*u(j);\n    if j < numel(k)\n        X(:,j+1) = Ad*X(:,j) + Bd*u(j);\n    end\nend'},
      task:'按程序从初始列开始，先输出，再更新到下一列。提交 p 数组（取 y）和 v 数组（取 X 第二行），都按 k=0…5 排列，含初值。另给出最后一段 [2,2.5] s 的平均速度 meanV（m/s），用该段位移除以时长。',
      expected:{p,v,meanV:(p[5]-p[4])/Ts}
    }
  ]};
}

function simulink() {
  const Ts=0.25, gain=4, x0=0, z0=0.75, lower=-1, upper=2;
  const x=[], u=[], w=[];
  let state=x0, delay=z0;
  for (let k=0;k<6;k++) {
    const r=k<3?1:0;
    w.push(gain*(r-delay));
    u.push(Math.max(lower,Math.min(upper,w[k])));
    const next=state+Ts*(-2*state+u[k]);
    delay=state;
    state=next;
    x.push(state);
  }
  const outside=value=>value<lower || value>upper;
  return {topic:'Simulink 离散积分器、延迟与饱和',rounds:[
    {
      file:'blocks.json',
      material:{Ts_s:Ts,units:'x、z、r 无量纲，w、u 及积分器输入按每秒计',x0,z0,
        integrator:'Discrete-Time Integrator，前向欧拉，增益 1，输入 -2*x + u，输出 x',
        delay:'Unit Delay 输入 x，输出 z，初始输出 z0',controller:'w = gain*(r-z)，暂取 u=w',gain,
        clock:'两模块同步采样，每拍先读取当前输出，拍末同时写入下一拍的状态。'},
      task:'以列向量 X=[x;z] 为状态，求无饱和时 X[k+1]=F*X[k]+G*r[k]。提交按行展开的 F、按 [x,z] 顺序的 G 及 F 的特征多项式 det(qI-F)=q²+c1*q+c0 的系数数组 poly=[c1,c0]。',
      expected:{F:[1-2*Ts,-gain*Ts,1,0],G:[gain*Ts,0],poly:[2*Ts-1,gain*Ts]}
    },
    {
      file:'limiter.json',
      material:{block:'在 w 与 u 之间加入 Saturation，低于 lower 输出 lower，高于 upper 输出 upper，其余输出 w',lower,upper,r_first_three:[1,1,1]},
      task:'从初值计算 k=0、1、2 三拍。先读 x[k] 和 z[k] 算控制量，积分器使用限幅后的 u[k]。给出限幅前 w 的三项数组、首次严格超出上下限的零基下标 firstClip、该拍实际输入 clipped 和该拍更新后的状态数组 after=[x,z]。',
      expected:{w:w.slice(0,3),firstClip:w.findIndex(outside),clipped:u[1],after:[x[1],x[0]]}
    },
    {
      file:'step_down.json',
      material:{time:'t[k] = k*Ts_s，k=0…5',reference:'k<3 时 r[k]=1，从 k=3 起 r[k]=0'},
      task:'保留限幅器，从原始初值执行六拍。延迟块每次保存本拍积分器更新前的输出。提交 x 数组（拍末 x[1]…x[6]，不含初值）、u 数组（拍内 u[0]…u[5]）和 w 严格超出上下限的总拍数 count。',
      expected:{x,u,count:w.filter(outside).length}
    }
  ]};
}

module.exports=[lyapunov(),sliding(),adaptive(),predictive(),matlab(),simulink()];
