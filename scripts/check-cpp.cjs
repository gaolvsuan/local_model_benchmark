'use strict';
// Standalone, offline native check. Never compile a report or a model's patch.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {variantsFor}=require('../src/projects.cjs');

function approvedPrograms() {
  const q=require('../datasets/harness-repair.json').find(q=>q.id==='harness-55');
  const file='memory/estimate.cpp';
  const programs=[q.files[file],...variantsFor(q,file)];
  // Review all sources again if their checked-in content ever changes.
  assert.equal(createHash('sha256').update(JSON.stringify(programs)).digest('hex'),
    '876e5aaedd74f166b38dff6ef82b8c84fe97fd0ab475e818ab5f1715971e5be7',
    'Unexpected C++ source. Refusing to compile.');
  return programs;
}

function directories(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory())
    .map(d=>path.join(dir,d.name)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
}

function compiler(cwd) {
  if (process.platform!=='win32') {
    const command=['/usr/bin/c++','/usr/bin/clang++','/usr/bin/g++'].find(p=>fs.existsSync(p));
    if (!command) throw Error('A system C++ compiler is required');
    return {command,flags:['-std=c++17','-o','check'],binary:'check',
      env:{PATH:'/usr/bin:/bin',TMPDIR:cwd}};
  }
  const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean);
  const tools=roots.flatMap(root=>directories(path.join(root,'Microsoft Visual Studio')))
    .flatMap(directories).flatMap(dir=>directories(path.join(dir,'VC','Tools','MSVC')))
    .find(dir=>fs.existsSync(path.join(dir,'bin','Hostx64','x64','cl.exe')));
  const sdk=roots.flatMap(root=>directories(path.join(root,'Windows Kits','10','Include')))
    .find(dir=>fs.existsSync(path.join(dir,'ucrt','stdio.h')) &&
      fs.existsSync(path.join(dir,'..','..','Lib',path.basename(dir),'um','x64','kernel32.lib')));
  if (!tools || !sdk) throw Error('MSVC x64 build tools and the Windows SDK are required');
  const bin=path.join(tools,'bin','Hostx64','x64');
  const lib=path.join(sdk,'..','..','Lib',path.basename(sdk));
  const root=process.env.SystemRoot;
  // Supply only the toolchain environment. In particular do not inherit
  // CL, _CL_, LINK or a PATH that could inject other programs or options.
  return {command:path.join(bin,'cl.exe'),flags:['/nologo','/std:c++17','/MT','/EHsc','/Fecheck.exe'],
    binary:'check.exe',env:{SystemRoot:root,TMP:cwd,TEMP:cwd,
      PATH:[bin,path.join(root,'System32'),root].join(';'),
      INCLUDE:[path.join(tools,'include'),...['ucrt','shared','um'].map(d=>path.join(sdk,d))].join(';'),
      LIB:[path.join(tools,'lib','x64'),...['ucrt','um'].map(d=>path.join(lib,d,'x64'))].join(';')}};
}

const max=0xffffffff;
const hidden=[
  [0,max],[max,0],[1,1],[123,456],[65535,65537],[1,max],
  [65536,65536],[2147483649,2],[65536,65537],[max,max],[max,2],[1048576,8192],
];
const cases=[[524288,12288],...hidden].map(([a,b])=>({a,b,expected:BigInt(a)*BigInt(b)}));

function run() {
  if (process.argv.length!==2) throw Error('This bundled test accepts no arguments');
  const programs=approvedPrograms();
  const driver=[
    '#include <cstdio>',
    'int main() {',
    '  int failures = 0;',
    '  auto check = [&](std::uint32_t a, std::uint32_t b, std::uint64_t expected) {',
    '    bool pass = bytes(a,b) == expected;',
    '    std::putchar(pass ? \'+\' : \'-\');',
    '    if (!pass) ++failures;',
    '  };',
    ...cases.map(({a,b,expected})=>'  check('+a+'U, '+b+'U, '+expected+'ULL);'),
    '  return failures;',
    '}', '',
  ].join('\n');
  const temp=fs.realpathSync(os.tmpdir());
  const cwd=fs.mkdtempSync(path.join(temp,'bench-55-'));
  const baseline=cases.map(t=>t.expected>BigInt(max)?'-':'+').join('');
  let summary;
  try {
    const {command,flags,binary,env}=compiler(cwd);
    const opts={cwd,env,encoding:'utf8',shell:false,windowsHide:true,maxBuffer:65536};
    for (const [i,source] of programs.entries()) {
      fs.writeFileSync(path.join(cwd,'check.cpp'),source+'\n'+driver,'utf8');
      // Windows can retain a handle to a just-run executable. Avoid linking
      // over it when the next approved spelling is compiled.
      const target=binary.replace('check','check'+i);
      const build=spawnSync(command,[...flags.map(f=>f.replace(binary,target)),'check.cpp'],{...opts,timeout:30000});
      if (build.error) throw build.error;
      assert.equal(build.status,0,'C++ compilation failed\n'+build.stdout+build.stderr);
      const test=spawnSync(path.join(cwd,target),[],{...opts,timeout:5000});
      if (test.error) throw test.error;
      const expected=i===0?baseline:'+'.repeat(cases.length);
      assert.equal(test.stdout,expected,'Unexpected C++ case results for revision '+i);
      assert.equal(test.status,expected.split('-').length-1);
    }
    summary={task:'harness-55',compiler:path.basename(command),compiled:programs.length,
      hidden_cases:hidden.length,original_failures:baseline.split('-').length-1,
      passed_including_sample:cases.length};
  } finally {
    // MSVC can create its own subdirectories under TMP. Only remove the
    // disposable build directory created above, never a redirected path.
    assert.equal(fs.realpathSync(cwd),cwd);
    assert.equal(path.dirname(cwd),temp);
    assert.match(path.basename(cwd),/^bench-55-[a-zA-Z0-9]{6}$/);
    fs.rmSync(cwd,{recursive:true,maxRetries:10,retryDelay:100});
  }
  console.log(JSON.stringify(summary));
}
run();
