'use strict';
// Read-only synthetic fixtures. No Store, model adapter or hardware probes.
const { profiles, categories, version, versions, settings, options, select, prompt,
  evaluateAnswer, summarize, ensure, sha } = require('./suite.cjs');
const { periodMs } = require('./energy.cjs');

const devices = [
  { profile:'4070-laptop', gpu:'NVIDIA GeForce RTX 4070 Laptop GPU', totalMiB:8192 },
  { profile:'5080-desktop', gpu:'NVIDIA GeForce RTX 5080', totalMiB:16384 },
];
const modes = ['standard','performance','deep','quick','local','context','harness'];
const models = [
  { name:'Luna 3B', mb:2090, ngl:28, vram:3280, strengths:['zh','instruction'] },
  { name:'Vega 4B', mb:2480, ngl:32, vram:3765, strengths:['en','math','science'] },
  { name:'Atlas 7B', mb:4450, ngl:33, vram:5601, strengths:['code','debug'] },
  { name:'Nova 8B', mb:5080, ngl:36, vram:6495, strengths:['logic','long','fact'] },
];
const perfOutput = Array.from({length:64},(_,i)=>i+1).join(' ');
const round = n => Math.round(n*100)/100;

// Keying decisions by question and model preserves the same answers in nested
// quick/standard/deep sets and on both GPUs. Only the timings depend on the GPU.
function abilityAnswer(q, model, index, trace) {
  const seed = parseInt(sha([model.name,q.id]).slice(0,8),16);
  const difficulty = { easy:12, medium:0, hard:-13 }[q.difficulty];
  const target = 58 + index*8 + difficulty + (model.strengths.includes(q.category) ? 13 : 0);
  const correct = seed%100 < target;
  let output = String([q.answer].flat()[0]);
  if (q.type === 'json') {
    let value = q.answer;
    if (!correct) value = Array.isArray(value) ? value.slice(1) : {};
    output = JSON.stringify(value);
  } else if (!correct) {
    if (q.type === 'choice') output = 'BCDA'['ABCD'.indexOf(output)];
    else if (q.type === 'number') output = String(round(Number(output)+1));
    else output = '答案是 ' + output;
  }
  // These synthetic counts illustrate subsets. Cache hits belong to input,
  // and reasoning tokens belong to completion, never add them twice.
  const inputTokens = 32 + Math.ceil(prompt(q).length * (q.category === 'en' ? 0.28 : 0.72));
  const cachedTokens = 8 + (seed >>> 8)%17;
  const reasoningTokens = 25 + (seed >>> 16)%94 + index*12;
  const tokens = reasoningTokens + Math.ceil(output.length*0.8);
  const [, , tps, promptTps] = trace.requests[seed % trace.requests.length];
  const ttftMs = round(45 + (inputTokens-cachedTokens)*1000/promptTps);
  const elapsedMs = Math.ceil(ttftMs + (tokens-1)*1000/tps);
  return { output, finishReason:'stop', inputTokens, cachedTokens, reasoningTokens, tokens,
    elapsedMs, ttftMs, tps, promptTps };
}
function performanceAnswer(q, trace, i) {
  const [elapsedMs, ttftMs, tps, promptTps] = trace.requests[i];
  const inputTokens = q.target - Math.min(512, q.target/4) + 47;
  return { output:perfOutput, finishReason:'length', inputTokens, tokens:settings.perfMax,
    cachedTokens:0, reasoningTokens:0, elapsedMs, ttftMs, tps, promptTps };
}

function contextAnswer(q, row, model, i, gpu, trace) {
  const ctx = q.ctxTarget, depth = Math.log2(ctx/131072);
  const a = { model:row.model, question:q.id, output:'', status:'ok' };
  if (depth > [[2,1,1,0],[3,3,2,1]][gpu][i]) {
    a.status = 'unsupported';
    a.error = i === 3 ? '模拟模型声明的窗口不足' : '模拟显存或内存预算不足';
  } else {
    const uncertain = i === 1 && depth === (gpu ? 3 : 1) && q.trial === 2;
    const answer = q.answer.slice();
    if (depth + q.trial > 3 + i % 2) answer[1]++;
    const [, , tps, promptTps] = trace.requests[16+q.trial];
    const preparedTokens = ctx - 750 - q.trial*11;
    const inputTokens = uncertain ? ctx/2 : preparedTokens + 29;
    const ttftMs = Math.ceil(inputTokens*1000/promptTps);
    Object.assign(a,{ output:JSON.stringify(answer), finishReason:'stop', tps,promptTps,ttftMs,
      runtime:{ctx,ngl:model.ngl,kvType:'f16'}, preparedTokens, inputTokens, inputTruncated:uncertain,
      cachedTokens:0, tokens:13, reasoningTokens:0, elapsedMs:Math.ceil(ttftMs+12000/tps) });
  }
  evaluateAnswer(q,a,version);
  return a;
}

function harnessAnswer(q,index,i,trace) {
  const events = [{tool:'list_files',path:'',ok:true},
    ...q.requiredReads.map(path=>({tool:'read_file',path,ok:true}))];
  if ((i+index)%(3+index)===0) events.splice(1,0,{tool:'read_file',path:'notes.txt',ok:false});
  if (q.write) events.push({tool:'write_json',ok:true,...q.write});
  const wrong = (i*5+index)%12 >= 6+index*1.6;
  if (wrong && i%3===1) events.splice(events.findIndex(e=>e.ok&&e.tool==='read_file'),1);
  if (wrong && i%3===2 && q.write) events.at(-1).value={};
  const turns = events.length+1, tokens = turns*(47-index*3)+17+i, inputTokens = (590+index*9)*turns+85*turns*(turns-1);
  const [, , tps, promptTps] = trace.requests[i];
  return {output:JSON.stringify(wrong && (i%3===0 || (i%3===2 && !q.write))?{}:q.answer),
    finishReason:'stop',inputTokens,tokens,cachedTokens:Math.floor(inputTokens*0.31),reasoningTokens:0,
    elapsedMs:Math.ceil(1900+1000*(tokens/tps+inputTokens*0.69/promptTps)),harness:{events,turns}};
}

function makeReport(device, mode, gpuIndex) {
  const perf = mode === 'performance';
  const config = options(mode === 'context' ? { profile:device.profile, mode, tiers:[131072,262144,524288,1048576] } :
    { profile:device.profile, mode, ctx:8192, repeats:5, thinking:!perf && mode!=='harness' });
  if (mode==='harness') config.dshVersion='0.3.0-rc.4';
  const questions = select(config);
  const total = questions.length * models.length;
  const job = { ...config, demo:true, source:'demo', imported:false, version, status:'completed',
    id:'demo-' + device.profile + '-' + mode, gpu:device.gpu, hardware:{totalMiB:device.totalMiB},
    created:new Date(Date.UTC(2026,11,19,16-modes.indexOf(mode),gpuIndex)).toISOString(),
    rows:[], total, done:total };
  const answers = [];
  for (const [index,model] of models.entries()) {
    const trace = traces[device.profile][index];
    const row = { model:'demo-model-' + (index+1), name:model.name, engine:'llama.cpp', quant:'Q4_K_M',
      sizeBytes:model.mb*1e6, status:'completed', total:questions.length,
      runtime:{ngl:model.ngl,kvType:'f16',ctx:config.ctx},
      metrics:{loadMs:1310 + index*392 - gpuIndex*580, vramMiB:model.vram + gpuIndex*1030,
        ramMiB:8460 + index*591 + gpuIndex*2500, gpuPct:[96,98,99,100][index]} };
    if (mode === 'context') delete row.runtime;
    const session = '00000000-0000-4000-8000-000000000' + (100 + gpuIndex*10 + index + modes.indexOf(mode)*100);
    let startMs = 0, tick = 0;
    const list = questions.map((q,i) => {
      if (mode === 'context') return contextAnswer(q,row,model,index,gpuIndex,trace);
      const result = perf ? performanceAnswer(q,trace,i) :
        mode === 'harness' ? harnessAnswer(q,index,i,trace) : abilityAnswer(q,model,index,trace);
      const durationMs = result.elapsedMs+1, samples = [];
      while (510 + tick*periodMs < startMs + durationMs) {
        // Longer ability runs reuse the simulated load pattern, keeping the
        // temperature near its plateau once the initial ramp has ended.
        const [power,temp] = trace.samples[tick % trace.samples.length];
        const plateau = trace.samples.at(-1)[1];
        samples.push([510 + tick*periodMs - startMs, power,
          tick < trace.samples.length ? temp : plateau+Math.round(2*Math.sin(tick/11))]);
        tick++;
      }
      const telemetry = { session, startMs, durationMs, powerSource:samples.length?'instant':null, samples };
      startMs += durationMs;
      const a = { ...result, telemetry, status:'ok', model:row.model, question:q.id };
      evaluateAnswer(q,a,job.version);
      return a;
    });
    summarize(row,list,job);
    job.rows.push(row);
    answers.push(...list);
  }
  return { demo:true, job, answers };
}

// Lazily materialize a fixed set. No caller-supplied identifier is evaluated
// as a real task ID, a model name or a path.
let cache;
function demoRequest(action) {
  if (!cache) {
    cache = new Map();
    for (const mode of modes) for (const [i,device] of devices.entries()) {
      const report = makeReport(device,mode,i);
      cache.set('demo/report/' + report.job.id,report);
    }
    cache.set('demo/state',{ demo:true, profiles, categories, version, versions, models:[],
      gpu:null, detected:null, hardware:{}, active:null, live:null, integrated:false,
      jobs:Array.from(cache.values(),report=>report.job) });
  }
  ensure(cache.has(action),'未找到演示记录',404);
  return structuredClone(cache.get(action));
}

// Synthetic series from the preview, ordered like models above. Each request
// stores [elapsed ms, TTFT ms, generation t/s, prefill t/s]. Samples store
// [board W, GPU °C] at 1 Hz. Scores and energy are calculated by the real suite.
const traces = {
  '4070-laptop':[
    { // Luna 3B
      requests:[
        [2162,135.44,62.79,2393.16],[2111,126.68,64.15,2464.38],[2079,158.81,66.23,2294.29],[2099,150.24,65.21,2301.37],
        [2057,145.17,66.55,2376.49],[2388,441.43,65.35,2226.07],[2476,418.89,61.82,2383.11],[2449,454.1,63.79,2281.51],
        [2478,426.5,61.99,2366.27],[2386,430.96,65.08,2319.02],[3876,1750.72,59.8,2202.24],[3724,1725.76,63.62,2196.39],
        [3762,1687.67,61.29,2279.09],[3761,1689.59,61.32,2270.07],[3760,1720.91,62.3,2219.75],[5710,3646.17,61.58,2159.32],
        [5673,3536.38,59.54,2228.38],[5667,3638.19,62.65,2171.69],[5796,3675.58,59.99,2143.18],[5942,3822.11,60.05,2075.93]
      ],
      samples:[
        [64.59,47],[68.23,49],[68.21,51],[66.9,53],[66.06,54],[63.5,56],[64.79,56],[61.75,58],[59.15,57],
        [58.93,57],[58.73,58],[61.52,59],[63.6,59],[68.61,59],[68.95,61],[82.35,61],[67.57,62],[49.14,62],
        [62.34,63],[64.95,63],[73.42,65],[65.21,65],[46.7,65],[72.59,65],[62.45,65],[65.93,65],[66.27,65],
        [80.12,66],[69.85,67],[69.77,68],[76.94,68],[73.67,68],[64.24,69],[65.88,69],[76.01,70],[75.78,70],
        [63.84,70],[48.81,70],[74.36,70],[77.66,71],[71.16,72],[69.33,73],[81.69,73],[78.63,73],[77.83,74],
        [66.07,74],[67.3,74],[78.15,75],[74.72,74],[73.47,75],[73.97,76],[66.62,75],[71.83,75],[82.2,76],
        [83.18,76],[80.17,77],[76.22,77],[64.19,76],[48.08,75],[75.39,76],[75.45,76],[76.37,75],[64.03,75],
        [64.76,74],[60.31,74],[79.73,74],[82.93,74],[82.87,75],[69.85,75],[67.12,76]
      ],
    },
    { // Vega 4B
      requests:[
        [2321,140.09,58.3,1948.55],[2322,137.73,58.23,2135.18],[2372,141.36,56.99,2072.56],[2291,169.92,59.93,2075.15],
        [2307,144.2,58.79,2101.16],[2819,492.47,54.67,1902.63],[2820,493.34,54.64,1917.77],[2751,478.76,56.01,2037.43],
        [2714,496.06,57.27,2006.35],[2712,497.56,57.35,1977.87],[4343,2061.48,55.66,1835.28],[4208,1960.91,56.6,1936.12],
        [4171,1950.17,57.26,1936.34],[4277,2049.89,57.08,1847.28],[4417,2065.47,54.03,1839.96],[6506,4062.22,52.07,1936.63],
        [6528,4245.25,55.67,1855.51],[6575,4283.77,55.47,1836.33],[6384,4109.29,55.91,1922.29],[6575,4175.23,53.02,1881.32]
      ],
      samples:[
        [75.73,48],[74.93,51],[73.22,53],[68.58,55],[51.88,55],[67.42,56],[67.38,57],[65.96,58],[65.59,58],
        [67.64,59],[67.86,60],[68.92,60],[72.72,61],[73.23,62],[72.41,63],[74.7,64],[69.23,65],[81.62,67],
        [68.92,68],[66.52,69],[68.34,69],[67.12,69],[53.58,68],[68.49,68],[71.13,68],[68.23,67],[87.14,68],
        [77.55,69],[74.59,69],[72.63,69],[80.56,70],[80.64,71],[70.27,72],[68.89,72],[83.36,73],[81.81,73],
        [72.66,74],[70.55,74],[83.12,73],[88.19,73],[79.1,74],[76.3,73],[68.48,72],[82.01,72],[66.55,71],
        [68.69,71],[71.03,71],[82.64,72],[84.57,73],[82.71,74],[84.86,75],[76.74,75],[75.23,75],[88.2,76],
        [88.77,76],[85.37,76],[81.84,76],[80.5,76],[71.43,76],[72.35,76],[85.01,75],[85.25,76],[86.08,76],
        [82.88,77],[74.52,77],[74.8,77],[71.02,76],[87.33,76],[83.2,77],[82.63,78],[77.95,78],[69.05,77],
        [69.62,77],[87.02,77],[86.38,77],[84.58,77],[85.53,78],[76.08,77],[74.98,76]
      ],
    },
    { // Atlas 7B
      requests:[
        [3056,161.87,43.9,1613.73],[3107,155.62,43.09,1600.58],[3078,160.2,43.53,1496.95],[3052,175.19,44.17,1605.48],
        [3049,168.42,44.13,1572.81],[3714,610.68,40.94,1496.01],[3698,652.14,41.74,1432.97],[3749,634.14,40.78,1481.17],
        [3695,614.14,41.24,1489.28],[3635,601.72,41.89,1561.91],[5566,2507.81,41.56,1507.03],[5790,2657.95,40.59,1402.69],
        [5824,2649.08,40,1416.97],[5672,2633.77,41.84,1426.12],[5732,2675.94,41.58,1392.23],[8802,5588.92,39.53,1406.25],
        [8607,5441.77,40.15,1444.95],[8548,5375.6,40.05,1457.48],[8522,5335.72,39.9,1472.76],[8755,5524.87,39.37,1415.63]
      ],
      samples:[
        [83.28,50],[82.76,51],[80.95,53],[76.56,55],[76.05,56],[75.35,57],[77.03,57],[79.2,58],[81.14,59],
        [82.19,60],[83.62,61],[79.63,62],[82.03,63],[83.39,64],[82.38,65],[94.71,66],[77.3,68],[73.46,68],
        [77.82,69],[88.58,69],[80.52,69],[82.91,69],[64.27,68],[82.08,68],[85.68,69],[82.6,70],[64.47,69],
        [81.91,69],[80.38,69],[77.74,69],[88.62,70],[75.74,71],[76.89,70],[79.89,71],[96.4,73],[100.44,73],
        [83.22,74],[85.61,74],[87.38,74],[78.47,73],[98.79,74],[97.45,74],[82.11,74],[78.04,74],[75.88,74],
        [92.5,75],[95.53,76],[98.65,77],[88.26,78],[84.45,78],[86.27,77],[97.03,77],[99.29,78],[100.23,78],
        [80.72,77],[81.97,76],[76.18,76],[90.7,75],[91.01,76],[81.16,76],[87.3,76],[88.68,76],[79.69,76],
        [99.03,77],[100.16,78],[97.24,78],[99.61,79],[96.97,80],[79.49,80],[75.54,79],[79.34,79],[93.98,79],
        [97.8,79],[99.81,80],[103.69,80],[100.39,80],[101.07,79],[84.15,79],[88.12,79],[87.28,80],[96.02,80],
        [93.36,81],[94.55,82],[89.87,82],[93,82],[85.8,82],[85.77,82],[88.83,82],[101.5,82],[98.55,82],
        [99.45,82],[98.45,82],[101.38,82],[96.36,82],[82.24,82],[78.57,82],[79.93,82],[96.62,82],[98.09,82],
        [101.06,83],[100.96,84],[99.83,83],[88.03,84],[85.69,84],[84.66,83],[64.88,81]
      ],
    },
    { // Nova 8B
      requests:[
        [3434,194.89,39.24,1388.56],[3654,201.99,36.82,1297.5],[3664,184.68,36.54,1392.68],[3592,208.43,37.56,1270.01],
        [3565,187.56,37.62,1327.44],[4126,668.82,36.74,1355.42],[4228,745.12,36.48,1253.3],[4235,709.41,36.02,1313.85],
        [4121,714.13,37.32,1318.06],[4238,716.86,36.1,1276.62],[6606,3088.36,36.13,1205.43],[6583,3075.12,36.21,1211.6],
        [6398,3006.36,37.48,1238.65],[6366,2893.6,36.6,1289.76],[6485,2913.44,35.61,1274.86],[9927,6229.13,34.38,1260.42],
        [9911,6360.95,35.81,1229.11],[9982,6324.27,34.73,1239.2],[10016,6534.04,36.49,1198.23],[9854,6227.14,35.03,1256.05]
      ],
      samples:[
        [85.41,50],[85.19,52],[80.77,54],[73.8,55],[74.63,55],[77.57,56],[82.64,57],[87.85,58],[90.98,59],
        [87.14,60],[65.11,61],[84.21,62],[82.73,63],[82.64,65],[96.92,67],[81.84,67],[77.26,68],[76.89,68],
        [96.96,68],[82.94,69],[88.84,69],[88.94,70],[105.13,70],[88.87,70],[86.04,71],[84.92,71],[100.35,71],
        [86.24,71],[82.13,72],[79.83,73],[75.32,72],[82.07,72],[85.77,73],[87.11,73],[72.25,73],[87.89,73],
        [88.67,73],[87.5,73],[84.09,73],[98.32,73],[101.78,74],[96,74],[83.48,74],[80.71,75],[85.95,75],
        [78.01,74],[105.28,75],[107.24,77],[107.14,78],[90.62,78],[88.12,78],[81.82,77],[101.1,77],[99.06,77],
        [100.49,78],[82.59,77],[81.87,77],[84.13,78],[80.08,76],[107.16,78],[105.35,79],[89.77,79],[90.15,80],
        [84.82,80],[63.22,79],[98.43,80],[99.51,80],[96.28,80],[81.6,80],[81.55,79],[86.67,79],[103.13,79],
        [104.66,79],[107.82,80],[109.96,80],[107.53,81],[100.36,81],[99.09,82],[84.75,81],[87.87,82],[86.54,81],
        [99.81,82],[96.31,82],[100.2,82],[103.99,82],[106,82],[110.49,82],[106.07,82],[89.26,81],[86.51,80],
        [85.91,80],[100.08,80],[101.57,80],[102.93,81],[97.92,81],[99.86,82],[98.42,82],[90,83],[89.64,82],
        [95.07,83],[95.85,83],[105.94,83],[98.93,83],[101.07,82],[100.84,82],[101.58,81],[98.35,81],[101.6,80],
        [83.91,80],[84.38,80],[91.79,81],[108.15,81],[107.53,82],[107.61,83],[104.14,84],[99.7,84],[99.63,84],
        [83.48,84],[84.13,83],[87.24,82],[89.23,81]
      ],
    }
  ],
  '5080-desktop':[
    { // Luna 3B
      requests:[
        [1077,107.48,131.34,4080.85],[1061,98.75,132.29,4043.22],[1032,89.05,135.07,3996.83],[1094,87.97,126.83,3752.39],
        [1056,111.92,134.61,3770.8],[1262,282.3,130.16,3851.03],[1241,271.66,131.33,3835.97],[1328,284.86,122.07,3755.79],
        [1295,293.71,126.99,3694.44],[1335,294.75,122.38,3761.2],[2029,1030.51,127.49,3697.21],[2114,1049.34,119.75,3625.06],
        [2114,1056.61,120.44,3615.24],[2093,1031.07,119.68,3779.15],[2113,1082.85,123.31,3612.61],[3256,2240.91,125.36,3574.27],
        [3323,2280.76,122.25,3481.31],[3315,2253.1,120.11,3541.86],[3198,2142.31,120.79,3686.66],[3273,2178.51,116.1,3678.13]
      ],
      samples:[
        [196.34,44],[193.54,47],[189.42,49],[193.96,51],[201.53,53],[227.91,56],[152.59,56],[146.92,56],[176.14,57],
        [183.94,58],[165.14,57],[141.19,55],[235.5,57],[198.18,58],[238.63,59],[207.19,59],[234.35,61],[198.93,61],
        [235.83,63],[202.83,64],[222.81,66],[190.27,66],[222.13,67],[215.21,68],[202.58,68],[166.59,67],[234.93,68],
        [240.66,68],[204.7,67],[240.17,67],[233.4,67],[210.44,67],[234.58,68],[232.61,69],[189.03,69],[224.13,70],
        [221.16,71],[225.37,71],[159.68,70]
      ],
    },
    { // Vega 4B
      requests:[
        [989,85.17,140.87,4126.26],[1037,98.24,135.86,3934.04],[1042,95.02,134.22,4010.07],[1015,100.85,139.15,4274.45],
        [1014,88.13,137.42,4289.58],[1197,265.17,136.44,4010.33],[1211,253.58,132.95,3943.69],[1186,273.63,139.64,4050.6],
        [1238,279.78,133.17,3948.4],[1197,257.04,135.65,4002.37],[1994,1001.7,128.31,3930.69],[1951,988.09,131.88,3917.03],
        [1962,1024.81,135.58,3800.82],[1920,969.99,134.37,3980.37],[2014,1063.27,133.95,3678.6],[3191,2230.76,132.4,3574.85],
        [3062,2078.77,129.56,3856.88],[3069,2065.4,126.75,3856.08],[3021,2043.14,130.37,3906.31],[3228,2210.02,124.75,3628.46]
      ],
      samples:[
        [190.71,45],[178.99,48],[181.72,50],[173.38,51],[176.28,53],[179.47,55],[205.11,57],[129.42,56],[168.78,56],
        [173.39,57],[171.74,57],[209.74,59],[196.36,59],[221.32,61],[186.42,62],[211.28,64],[175.83,64],[202.81,65],
        [181.55,65],[207.06,65],[176.51,65],[203.98,66],[198.34,66],[185.44,67],[212.2,66],[223.05,67],[194.76,66],
        [224.36,66],[216.58,66],[187.72,66],[211.07,67],[215.61,69],[179.35,69],[202.93,69],[203.62,69],[202.84,70],
        [176.78,70]
      ],
    },
    { // Atlas 7B
      requests:[
        [1423,98.88,96.27,3233.72],[1509,122.98,91.76,3258],[1387,93.44,98.41,3107.94],[1499,105.98,91.4,3185.71],
        [1409,99.12,97.03,3244.65],[1686,325.06,93.68,3183.12],[1717,319.23,91.21,3146.2],[1685,344.08,94.96,2968.98],
        [1712,317.53,91.25,3060.75],[1683,343.48,94.99,3032.22],[2638,1222.22,89.73,3085.02],[2690,1245.88,88.02,3024.25],
        [2678,1279.26,90.93,2997.97],[2679,1270.55,90.38,3037.55],[2717,1276.85,88.43,2960.9],[4018,2624.97,91.33,3033.55],
        [4184,2763.78,89.67,2852.96],[4201,2701.62,84.75,2920.03],[4300,2823.72,86.23,2809.31],[4072,2612.13,87.16,3009.02]
      ],
      samples:[
        [229.95,47],[198.38,49],[216.66,51],[208.08,52],[212.8,54],[165.28,54],[210.73,55],[254.4,56],[222.66,57],
        [223.98,59],[232.57,61],[243.28,62],[273.35,64],[229.42,65],[229.1,67],[166.55,65],[254.95,67],[220.81,68],
        [262.54,69],[264.19,70],[220.01,70],[253.35,71],[234.9,71],[175.34,69],[278.97,71],[242.47,70],[218.41,69],
        [267.87,70],[224.01,70],[252.11,71],[249.84,71],[264.53,72],[225.11,73],[264.25,74],[267.21,75],[262.95,75],
        [240.17,75],[276.57,75],[280.25,75],[285.03,76],[234.87,75],[216.82,74],[251.68,73],[254.89,73],[228.72,73],
        [171.1,72],[269.96,72],[267.73,73],[233.08,74],[237.48,74]
      ],
    },
    { // Nova 8B
      requests:[
        [1680,117.08,81.47,2616.12],[1684,132.29,81.87,2555.82],[1610,103.99,84.53,2558.52],[1681,128.87,81.98,2577.95],
        [1639,132.88,84.61,2585.64],[1972,365.03,79.28,2573.54],[1927,372.7,81.71,2610.14],[1933,378.15,81.84,2595.34],
        [2040,388.46,77.05,2564.71],[2025,392.4,77.96,2541.93],[3133,1479.21,76.91,2555.58],[3128,1492.82,77.69,2565.95],
        [3186,1531.63,76.97,2449.28],[3152,1542.25,78.94,2472.89],[3135,1550.39,80.26,2454.25],[4959,3257.71,74.85,2413.88],
        [4944,3216.05,73.63,2441.51],[4899,3278.09,78.37,2415.17],[4886,3154.78,73.48,2490.59],[5055,3368.68,75.47,2347.79]
      ],
      samples:[
        [225.55,47],[173.49,49],[219.49,51],[215.28,53],[218.52,55],[236.52,57],[235.49,58],[240.42,60],[281.71,62],
        [238.85,64],[280.86,66],[242.98,68],[282.32,70],[230.49,70],[268.61,71],[220.5,71],[257.29,71],[222.47,71],
        [280.57,72],[291.06,73],[245.89,72],[282.78,73],[291.99,73],[246.86,74],[237.25,72],[286.91,74],[249.7,74],
        [227.26,74],[263.34,74],[225.93,74],[229.42,74],[277.69,75],[251.07,75],[249.91,75],[297.54,75],[285.82,76],
        [292.45,76],[253.28,76],[254.85,75],[282.19,75],[275.67,76],[258.01,76],[227.96,76],[225.08,75],[282.56,76],
        [295.06,77],[284.65,78],[250.03,78],[203.33,77],[287.74,78],[299.05,79],[291.62,79],[242.55,78],[178.4,75],
        [269.28,75],[264.16,75],[278.48,76],[248.86,76],[195.64,74]
      ],
    }
  ],
};

module.exports = { demoRequest };
