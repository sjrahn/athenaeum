// Interact with the release build only through the DOM. Use in-memory synthetic files for access tests.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [file, dir, samples, pair] = process.argv.slice(2);
if (!file || !dir || !samples || !pair) throw Error("Missing test inputs.");
const adapter = [
  process.execPath,
  join(import.meta.dir, "stdio.ts"),
  join(samples, "sample"),
  samples,
  join(pair, "household"),
  join(pair, "host"),
];
const inputs = join(import.meta.dir, "../../../testdata");
const list = (
  Bun.YAML.parse(readFileSync(join(inputs, "exemplars.yaml"), "utf8")) as Array<{ file: string; blake3: string; mime: string }>
).sort((a, b) => a.blake3.localeCompare(b.blake3));
const index = (name: string) => list.findIndex((r) => basename(r.file) === name);
const files = list.map((row) => row.blake3);
const steps: Array<{ js: string; wait: number }> = [];
let required = 0;
const run = (js: string, wait = 0.07) => steps.push({ js, wait });
const requireUI = (label: string, expr: string) => {
  required++;
  run(`check(${JSON.stringify(label)},()=>(${expr}))`, 0.005);
};
const show = (n: number, wait = 0.14) => run(`gotoID(${n});''`, wait);
const driver = String.raw`
window.q=s=>document.querySelector(s);
window.qa=s=>Array.from(document.querySelectorAll(s));
window.clickAt=s=>q(s)?.click();
window.hit=(k,i='')=>clickAt('[data-do="'+k+'"]'+(i===''?'':'[data-idx="'+i+'"]'));
window.view=k=>clickAt('[data-view="'+k+'"]');
window.change=(s,x,event='change')=>{q(s).value=x;q(s).dispatchEvent(new Event(event,{bubbles:true}))};
window.enter=s=>q(s).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true,bubbles:true}));
window.openAt=a=>{q('#find').value=a;enter('#find');q('#find').value=''};
window.gotoID=n=>{q('#toast').className='';openAt(files[n])};
window.addr=()=>q('.addressValue')?.title||'';
window.issues=[];
addEventListener('error',e=>issues.push(e.message));
addEventListener('unhandledrejection',e=>issues.push(String(e.reason)));
window.check=(name,test)=>{try{return (test()?'PASS ':'FAIL ')+name}catch(e){return 'FAIL '+name+' '+e.message}};
window.touch=(target,phase,x,y,shift=false)=>{
 const el=q(target),r=el.getBoundingClientRect();
 el.dispatchEvent(new PointerEvent('pointer'+phase,{clientX:r.left+x*r.width,clientY:r.top+y*r.height,button:0,buttons:phase==='up'?0:1,bubbles:true,cancelable:true,shiftKey:shift,pointerType:'mouse',pointerId:100}));
};
window.drag=(sel,x,y,a,b,shift)=>{touch(sel,'down',x,y,shift);touch(sel,'move',a,b,shift);touch(sel,'up',a,b,shift)};
window.yaml=()=>qa('.yamlrow code').map(n=>n.textContent).join('\n');
`;
run(`${driver}window.files=${JSON.stringify(files)};''`);
requireUI("finished bootstrap", "q('#boot').hidden&&parseInt(q('#filterTitle .count').innerText,10)===files.length");
requireUI(
  "opened local session and no embedded records",
  "!q('#u-index')&&!q('#u-hashes')&&q('#connect').innerText.includes('Live')&&q('#connect').innerText.includes('fixture-library')",
);
run("''", 0.7);
requireUI(
  "verified stream with time samples",
  "q('#player').src.startsWith(location.href+'api/v1/0/original/')&&q('#footer').innerText.includes('Verified')&&q('.waveform')&&q('#filmSource').naturalWidth>1000",
);
requireUI("on-demand thumbnail", "q('.librow img')?.naturalWidth>0");
run("hit('connect');''");
requireUI(
  "current instance and store connections",
  "qa('.instanceRow').length===1&&q('#dialog').innerText.includes('fixture-library')&&q('#dialog').innerText.includes('Connected')&&!q('#dialog [data-do=store]')",
);
run("window.initialLink=location.href;change('#sessionUrl','https://invalid.example/');q('#connectionForm button').click();''");
requireUI("session field accepts loopback URLs only", "!q('#urlProblem').hidden&&location.href===initialLink");
run("hit('close-dialog');hit('live-refresh');''", 0.28);
requireUI("refresh preserves active video", "q('#toast').innerText.includes('up to date')&&q('#player')");
let firstPdf = true;
for (const [n, r] of list.entries()) {
  const pdf = r.mime === "application/pdf";
  show(n, pdf && firstPdf ? 0.72 : pdf ? 0.21 : 0.11);
  if (pdf) firstPdf = false;
  requireUI(
    `fixture ${n}`,
    `addr().slice(6,70)===files[${n}]&&!q('#toast.on.warn')&&!q('#primary .empty')&&q('#notice').hidden&&!issues.length`,
  );
}
run("hit('sort');q('#sorter').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));''");
requireUI("keyboard navigation in menus", "document.activeElement===q('#menu button')");
run("q('#menu button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));''");
show(index("procedure.pdf"));
run("view('record');''");
requireUI("rendered scopes", "qa('.scopeTop').length>50");
run("qa('.scopeTop')[1].click();''", 0.28);
requireUI("open a recorded PDF crop", "addr().includes('?page=1&bbox=')&&!q('#box').hidden&&q('canvas#pageImage')?.width>500");
run("hit('list-type','words');clickAt('#hotspots button');''");
requireUI("page word", "q('#pageExtract p')?.innerText==='Calculation'");
run("hit('draw');drag('#spatial',.1,.1,.85,.7);''");
requireUI("PDF region drawn", "addr().includes('bbox=0.1,0.1,0.75,0.6')&&q('#pageExtract p').innerText.length>10");
run("hit('page',2);''", 0.29);
requireUI("PDF page changes", "addr().endsWith('?page=2')&&qa('#hotspots button').length>1");
show(index("sign.jpg"));
run("hit('draw');drag('#spatial',.1,.1,.7,.8);window.last=addr();hit('save-selection');hit('reset-address');''");
run("clickAt('[data-do=restore-note]');''", 0.18);
requireUI("save and restore normalized crop", "addr()===last&&addr().includes('bbox=0.1,0.1,0.6,0.7')");
run("clickAt('.addressValue');''");
requireUI(
  "raster regions offer inspection without an invalid file export",
  "q('#dialog [data-do=copy-command]')&&!q('#dialog [data-do=copy-export]')",
);
run("hit('close-dialog');''");
show(index("cottage-listing.html"));
run("clickAt('.pick[data-do=scope]');''", 0.17);
requireUI("HTML reading overlaps rendered content", "q('.piece.selected')&&addr().includes('bytes=')");
run("clickAt('.piece');hit('show-span');''");
requireUI("HTML source range", "q('#sourceText').selectionEnd>q('#sourceText').selectionStart");
run("q('#sourceText').setSelectionRange(0,9);q('#sourceText').dispatchEvent(new Event('select'));''");
requireUI("source selection updates address", "addr().includes('bytes=')&&q('[data-field=end]').value-q('[data-field=start]').value===9");
run("view('artifact');hit('read-view');hit('list-type','children');clickAt('.pick[data-do=member]');''", 0.25);
requireUI("inline image extracted", "q('#pageImage')?.naturalWidth>0&&addr().includes('?path=')");
show(index("amazon-twin.csv"));
run("clickAt('.csv td button[data-idx=\"1\"][data-col=\"2\"]');window.last=addr();openAt(last);''");
requireUI("table cell round trip", "addr()===last&&last.endsWith('?row=1&col=2')&&q('td .selected')");
run("hit('column',4);''");
requireUI("whole column", "addr().endsWith('?col=4')&&qa('.colHit').length>1");
show(index("agent-session.zip"));
run("clickAt('.memberrow');''", 0.32);
requireUI("Zstandard ZIP entry", "addr().includes('?path=')&&q('#notice').hidden&&q('#footer').innerText.includes('Verified')");
show(index("quay-chat.mbox"));
run("clickAt('.memberrow');''", 0.18);
requireUI("mail and body", "q('.envelope')&&q('.article p')&&q('#notice').hidden");
run("clickAt('#sideRows .pick');''", 0.16);
requireUI("nested mail part", "addr().includes('?path=')&&q('#footer').innerText.includes('Verified')");
run("hit('filters');q('#f-find').checked=true;hit('apply-filters');change('#find','DSC00001.ARW','input');''", 0.4);
requireUI("nested filename search", "qa('.librow').length===1&&q('.librow').innerText.includes('card-dump.zip')");
run("hit('filters');q('#f-text').checked=true;hit('apply-filters');change('#find','no parking','input');''", 0.5);
requireUI("instance reading search", "qa('.librow').some(x=>x.innerText.includes('sign.jpg'))");
run("clickAt('.librow');''", 0.25);
requireUI("matched reading opens its rendered record", "q('.paper')?.innerText.toLowerCase().includes('no parking')");
run("hit('filters');hit('clear-filters');hit('clear-search');''");
const clip = index("phone-clip.3gp");
show(clip);
run("drag('#rails',.2,.5,.8,.5,true);clickAt('.track');hit('draw');drag('#spatial',.1,.1,.85,.8);window.last=addr();openAt(last);''", 0.22);
requireUI(
  "track, interval and frame round trip",
  "addr()===last&&last.includes('path=0&t=0.2,0.8&bbox=')&&q('.track.sel')&&!q('#box').hidden",
);
run("clickAt('.addressValue');''");
requireUI("timed tracks have a file export", "q('#dialog [data-do=copy-export]')&&q('#exactAddress').value===last");
run("hit('close-dialog');change('[data-field=in]','99:70');''");
requireUI("invalid time rejected", "q('#toast.on.warn')&&addr()===last");
run("view('record');clickAt('[data-pane=metadata]');''");
requireUI("untrusted data stays text", "!window.unsafe&&!q('#primary img')&&q('#details').textContent.includes('<img src=')");
run("view('yaml');''", 0.15);
run("window.raw=yaml();change('#yaml-search','intrinsics','input');enter('#yaml-search');''");
requireUI("YAML find", "q('mark').textContent==='intrinsics'&&raw.startsWith('intrinsics:')&&raw.endsWith('\\n')");
run("hit('yaml-wrap');''");
requireUI("wrapping preserves source", "!q('.sourceCode').classList.contains('wrapped')&&yaml()===raw");
run("view('artifact');hit('reset-address');''");
run("view('yaml');hit('more');hit('refresh');''", 0.32);
requireUI("reload exact YAML in place", "yaml()===raw&&q('#footer').innerText.includes('Live record')");
requireUI("no silent JS error", "issues.length===0&&!window.unsafe");
run("hit('connect');change('#sessionUrl','http://127.0.0.1:8840/'+'8'.repeat(32)+'/');q('#connectionForm button').click();''", 1.15);
required++;
run(
  `document.querySelector('#connect')?.innerText.includes('household')&&location.pathname==='/'+'8'.repeat(32)+'/'&&document.querySelector('#footer').innerText.includes('Verified')?'PASS switched instance and opened a verified original':'FAIL did not switch instance'`,
  0.05,
);
const binary = join(dir, "wk"),
  actions = join(dir, "actions.json");
writeFileSync(actions, JSON.stringify(steps));
function invoke(cmd: string, argv: string[]) {
  const proc = spawnSync(cmd, argv, {
    cwd: dir,
    env: { ...process.env, HOME: dir, TMPDIR: dir },
    encoding: "utf-8",
    timeout: 150_000,
  });
  if (proc.stderr) console.error(proc.stderr.trim().slice(-1450));
  if (proc.error) throw proc.error;
  assert.equal(proc.status, 0);
  return proc.stdout;
}
invoke("clang", [
  "-framework",
  "Cocoa",
  "-framework",
  "WebKit",
  "-Wno-deprecated-declarations",
  join(import.meta.dir, "webkit.m"),
  "-o",
  binary,
]);
const report = invoke(binary, [realpathSync(file), actions, "1440", "900", ...adapter])
  .trim()
  .split("\n");
console.log("WebKit live", report.filter((l) => l.startsWith("PASS ")).length, "/", required);
for (const line of report) if (!line.startsWith("PASS ")) console.error(line.slice(0, 200));
assert.equal(report.filter((l) => l.startsWith("PASS ")).length, required);

for (const [width, height] of [
  [360, 780],
  [768, 960],
  [1024, 740],
  [1280, 710],
] as const) {
  const narrow = width <= 1110,
    small = width <= 790;
  const probes = [
    {
      js: `${driver}window.fits=a=>a.every(s=>{let el=q(s);return el&&el.scrollWidth<=el.clientWidth+1&&el.clientWidth>0});''`,
    },
    { js: `check("toolbar and media",()=>fits(['#toolbar','#primary','.transport','.timestrip'])&&!!q('#player'))` },
    { js: narrow ? "hit('right');''" : "''" },
    { js: "check('inspector',()=>fits(['#inspector','#address','.paneTabs']))" },
    { js: small ? "hit('dismiss');hit('left');''" : "hit('dismiss');''" },
    { js: "check('library',()=>fits(['#library','.libcontrols','#results']))" },
    { js: "hit('dismiss');view('record');''" },
    { js: "check('record',()=>fits(['#toolbar','#primary','.paper']))" },
    { js: "view('yaml');''" },
    { js: "check('YAML',()=>fits(['.yamlBar','#primary','.sourceCode']))" },
  ];
  writeFileSync(actions, JSON.stringify(probes));
  const res: string[] = invoke(binary, [realpathSync(file), actions, String(width), String(height), ...adapter])
    .trim()
    .split("\n");
  const pass = res.filter((l) => l.startsWith("PASS "));
  console.log(`${width}×${height}`, "layout", pass.length, "/ 5");
  for (const line of res) if (line.startsWith("FAIL")) console.error(line);
  assert.equal(pass.length, 5);
}
