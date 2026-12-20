'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const cases=require('../src/control-advanced.cjs');
const answers=n=>cases[n-7].rounds.map(r=>r.expected);
const near=(actual,want)=>assert.ok(Math.abs(actual-want)<1e-12, actual+' ≠ '+want);

test('控制加赛 07–12 的题面、字段和数值格式',()=>{
  assert.equal(cases.length,6);
  for (const {rounds} of cases) {
    assert.equal(rounds.length,3);
    assert.equal(new Set(rounds.map(r=>r.file)).size,3);
    for (const {material,task,expected} of rounds) {
      assert.deepEqual(JSON.parse(JSON.stringify(material)),material);
      const keys=Object.keys(expected);
      assert.ok(keys.length>=2 && keys.length<=5);
      for (const key of keys) {
        assert.ok(task.includes(key),key);
        const v=expected[key];
        if (typeof v==='boolean') continue;
        for (const n of [].concat(v)) assert.ok(Number.isFinite(n) && !Object.is(n,-0));
      }
    }
    const trace=Object.values(rounds[2].expected).find(Array.isArray);
    assert.ok(trace.length>=3 && trace.length<=6);
  }
});

test('07 消去混合项后，欧拉增量满足二次型能量恒等式',()=>{
  const [open,control,{x,y,V4}]=answers(7);
  assert.deepEqual(open,{coeff:[-1,-4,1,2],V0:3/4,dV0:-3/2});
  assert.deepEqual(control,{K:1/2,lambda:2,bound:3/16,global:true});
  const energy=i=>x[i]**2/2+y[i]**2;
  near(energy(0),open.V0);
  for (let i=0;i<4;i++) {
    const dx=x[i+1]-x[i], dy=y[i+1]-y[i];
    near(4*dx,x[i]*(y[i]-1));
    near(8*dy,-4*y[i]-x[i]**2);
    near(energy(i+1)-energy(i),-(x[i]**2)/4-y[i]**2+dx*dx/2+dy*dy);
  }
  near(V4,energy(4));
});

test('08 由滑模面降阶方程验证外扰、穿越边界和控制量',()=>{
  const [design,layer,{s,u,x5}]=answers(8);
  assert.deepEqual(design,{s0:3/4,a:2,K:2});
  assert.deepEqual(layer,{phi:1/2,reach:1/6,steady:[1/8,1/16]});
  assert.equal(s[0],3/4);
  assert.equal(s[1],layer.phi);
  const loads=[0,-1/2,1/2,-1/2,-1/2];
  let x=1/4;
  for (let k=0;k<loads.length;k++) {
    const free=k===0?s[k]-1/4:s[k]/2;
    near(s[k+1],free+loads[k]/8);
    const velocity=s[k]-2*x;
    x=3*x/4+s[k]/8;
    near(u[k],8*(s[k+1]-2*x-velocity)-loads[k]);
  }
  near(x5,x);
});

test('09 由闭环误差方程和累计回归项验算自适应跟踪',()=>{
  const [design,update,{e,hat,u}]=answers(9);
  assert.deepEqual(design,{k:2,coeff:[-2,-1],u0:-2});
  assert.deepEqual(update,{b:2,C:-2,dhat0:4,guaranteed:false});
  // m(0)=r=1，所以各采样点 x=e+1。
  near(e[0],1);
  near(hat[0],0);
  for (let k=0;k<4;k++) {
    const x=e[k]+1;
    near(e[k+1],e[k]/2-(hat[k]-1)*x/4);
    near(hat[k+1],e.slice(0,k+1).reduce((sum,v)=>sum+v*(v+1)/2,0));
    near(u[k],4*(e[k+1]-e[k])-x);
  }
});

test('10 独立最小化末拍凸二次代价，核对滚动优化和水量守恒',()=>{
  const [prediction,plan,{x,u,total}]=answers(10);
  assert.deepEqual(prediction,{g:[2,0],M:[1,0,1,1],count:5});
  assert.deepEqual(plan,{costs:[10,21/4,17/4,3/2,5/4],pair:[1,2],gap:1/4});
  assert.notEqual(u[1],plan.pair[1]);
  const demand=[1,2,0,0,2];
  near(x[0],3);
  for (let k=0;k<4;k++) {
    const prev=k===0?0:u[k-1];
    const cost=a=>{
      const y=x[k]+a-demand[k], base=y-demand[k+1];
      const low=Math.max(0,a-1,-base), high=Math.min(2,a+1,4-base);
      if (Math.abs(a-prev)>1 || y<0 || y>4 || low>high) return Infinity;
      // 末拍连续最优值投影到可行整数区间。
      const b=Math.min(high,Math.max(low,Math.round((3-base)*4/5)));
      return 4*((y-3)**2+(base+b-3)**2)+a*a+b*b;
    };
    const costs=[0,1,2].map(cost);
    assert.equal(u[k],costs.indexOf(Math.min(...costs)));
    near(x[k+1]-x[k],u[k]-demand[k]);
  }
  near(total,7/4);
});

test('11 MATLAB 精确离散结果与连续解析阶跃响应逐点一致',()=>{
  const [{c,Ad,Bd},indices,{p,v,meanV}]=answers(11);
  assert.equal(c,-1);
  near(Ad[0],1);
  near(Ad[1]+Ad[3],1);
  near(Ad[2],0);
  near(Ad[3],1/Math.sqrt(Math.E));
  near(Bd[0]+Bd[1],0.5);
  near(Bd[1],Ad[1]);
  assert.equal(indices.first,2);
  assert.equal(indices.used,2);
  near(indices.time,1/2);
  for (let j=0;j<6;j++) {
    const t=j/2, tau=Math.max(0,t-1/2);
    const speed=Math.exp(-t)-2*Math.expm1(-tau);
    near(v[j],speed);
    near(p[j],1+2*tau-speed);
  }
  near(indices.state3[0],p[2]);
  near(indices.state3[1],v[2]);
  near(meanV,2*(p[5]-p[4]));
});

test('12 Simulink 用离散卷积验证延迟拍数、限幅切换与积分器输出',()=>{
  const [linear,clip,{x,u,count}]=answers(12);
  assert.deepEqual(linear,{F:[1/2,-1,1,0],G:[1,0],poly:[-1/2,1]});
  assert.deepEqual(clip,{w:[1,4,3],firstClip:1,clipped:2,after:[5/8,1/4]});
  assert.deepEqual(u,[1,2,2,-1,-1,-5/8]);
  assert.equal(count,4);
  for (let k=0;k<6;k++) {
    near(x[k],u.slice(0,k+1).reduce((sum,value,j)=>sum+value/2**(k-j+2),0));
  }
});
