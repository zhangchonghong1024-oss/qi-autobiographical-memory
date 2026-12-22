// Check a fixed list of independent examples without shell evaluation or downloads.
// The hash list detects accidental changes; an external trust decision is still required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';

const here=dirname(fileURLToPath(import.meta.url));
const lib='../src/autobiography';
const jobs=[
  [
    "sources",
    "source-check.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "locations",
    "trace-check.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "statements",
    "statement-check.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "meaning",
    "independent.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "sameEntry",
    "same-check.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "ordered",
    "check-pages.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "standing",
    "countercheck.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "across",
    "spread-check.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "boundaries",
    "span-check.mjs",
    "../src/autobiography"
  ],
  [
    "scenes",
    "span-scenes.mjs",
    "../src/autobiography"
  ],
  [
    "layout",
    "check-layout.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "reflection",
    "check-reflect.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "reconsider",
    "check-reconsider.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "weigh",
    "check-weigh.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "windows",
    "check-windows.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "mentions",
    "check-mentions.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "bookmarks",
    "check-bookmarks.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "fields",
    "check-fields.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "wording",
    "check-wording.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "together",
    "check-together.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "hours",
    "check-hours.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "routes",
    "vary.mjs",
    "../src/autobiography"
  ],
  [
    "plans",
    "check-plans.mjs",
    "../src/autobiography"
  ],
  [
    "names",
    "check-names.mjs",
    "../src/autobiography"
  ],
  [
    "answers",
    "check-answers.mjs",
    "../src/autobiography"
  ],
  [
    "direction",
    "check-direction.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "reread",
    "check-reread.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "after",
    "check-after.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "days",
    "check-days.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "conditions",
    "check-conditions.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "spans",
    "check-spans.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "voices",
    "check-voices.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "clocks",
    "check-clocks.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "overlap",
    "check-overlap.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "threeDays",
    "check-third-day.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "cueRanges",
    "check-overlap.mjs",
    "../src/autobiography/index.mjs",
    "fields"
  ],
  [
    "fromCues",
    "check-fields-from.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "start",
    "check-start.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "chosenEdition",
    "check-recall-edition.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "dialogue",
    "check-dialogue.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "filtered",
    "check-filter.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "letterBounds",
    "check-boundaries.mjs",
    "../src/autobiography/index.mjs"
  ],
  [
    "pathChoices",
    "check-choices.mjs",
    "../src/autobiography"
  ]
];
const read=(name)=>fs.readFileSync(join(here,name),'utf8');
const auxiliary=['du','cmrc']; // These two have their own external datasets.
function validate(name,table) {
  assert.match(name,/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/);
  const p=join(here,name);
  assert(!fs.lstatSync(p).isSymbolicLink()&&fs.statSync(p).isFile(),name);
  assert.equal(hash('sha256',fs.readFileSync(p)),table.get(name),name+' changed');
}
function check() {
  const list=new Map();
  for(const line of read('SHA256SUMS.txt').trimEnd().split('\n')) {
    const pair=/^([0-9a-f]{64})  ([^ ]+)$/.exec(line);
    assert(pair && !list.has(pair[2]),'invalid or duplicate filename');
    list.set(pair[2],pair[1]);
    validate(pair[2],list);
  }
  const names=jobs.map(([key])=>key);
  const commands=jobs.map(([,script,...args])=>['node',script,...args].join(' '));
  assert.equal(new Set(names).size,43,'missing or repeated result key');
  assert.equal(new Set(commands).size,43,'missing or repeated invocation');
  for(const name of ['verify-all.mjs','expected.json','README.md',...jobs.map(([,script])=>script)])
    assert(list.has(name),name+' missing from hash list');
  const block=read('README.md').split('\x60\x60\x60sh\n')[1].split('\n\x60\x60\x60')[0];
  assert.deepEqual(block.split('\n'),commands,'manual checklist has drifted');
  const text=read('expected.json'),results=JSON.parse(text);
  assert.equal(text,JSON.stringify(results,null,2)+'\n','ambiguous or unwritten expected results');
  assert.deepEqual(Object.keys(results).sort(),names.concat(auxiliary).sort(),'unpaired result key');
  return results;
}
const expected=check();
const folder=resolve(here,lib);
const pins={
  "assessment.mjs": "212c0defadfd194a6b0d06aabc1b568bc6f4eab218d869264f955dcf79028ce6",
  "benchmark-explore-zh.mjs": "cca7067ba247301991dc97564b4cea349d4bbd753efa0a546a27e22a83d91257",
  "bge-cpu.mjs": "5f71cc4adfc872f0c12361e9e55d7ad9f278374a99da307b1bf2e20ce2cdaf4e",
  "bge-pack.mjs": "6278fe1d935178e1bbf099b0d87aa34a8e60cd1065f33603f5360c1c21e90cb2",
  "bge-run.mjs": "036c6fa13e7d1353f9e3fdb30c3bf4566744c166794a5c0f6a1d8f29263816d3",
  "bge-text.mjs": "df4b05961654a25c3b43994657b7081a97aaba57841d6a6552435a8e526b09b9",
  "bookmarks.mjs": "b2176e413aeebec51be1b2b70f3eb22451a535bbd182b4f884ab87166123d4cc",
  "bookmarks.test.mjs": "e2d475e195c7fd3f8d7ddc9f23fac2e477d48be494231614a79b4f4e8ee69057",
  "build-lab.mjs": "32d32b8b36c4bec24b28c884b53aed054bcdd9d1e67fe2c9564088291b03c4af",
  "calibration.mjs": "2ffcde8103a8947212b83230fd554264d9eaf774d802c15e3ad75424c38e4f9d",
  "citations.mjs": "8d1461f7932de4308a91fcd945437653f09541547878a7f221860483628246c8",
  "connections.mjs": "8de686584ee71e29c0887f970b7fa3062048cdb0fb775569fac9f415b0c09a36",
  "connections.test.mjs": "238200ba8d401a97630d0d52124df973bed4bdc83b73445b51321a669658fb9e",
  "context.test.mjs": "8c8cbac1ee46da441de5a0316bb83008745d9cee6ef4166669463e174b11b4e3",
  "demo.html": "a67fd59a129aa804c34298b51d73e98bbb94041c4a01497971ab7fd024548374",
  "evidence-study.mjs": "34a7d399ea26bba100d079963098c5a9e76a35b02a49edbd5c1a6c18b94b53bc",
  "example.mjs": "24be71dd9b9dcedc3595651d6d9d4a7589d02e6fa5a078648bb10d9b038242bd",
  "excerpt.mjs": "e025f900eb2e70ba87cc50ce19eddf0257fca0e9d808eb4c6513ffd6058dbaa4",
  "excerpt.test.mjs": "9a894c0a119bec568a655a694098d0385ef1a8a03a2fbcf0076854a10f0dd8b7",
  "index.mjs": "fc7f1c8d69c2b2b006bed7adb28ea65a26daf648283d05de34bccf3a563a889d",
  "lab.html": "94434509cdd4df5397e4080dd5d62ee3f7eac10b7800367a88163ced16cebe6b",
  "lab.mjs": "fff7a39479d53549a358ab79434da585acef795a19ce21fe2a9b21db646f3ec5",
  "ledger.mjs": "bf30060fce70f7f029a080e768f3f0b3d5ffdd64581f77d3196d2751900aadbc",
  "ledger.test.mjs": "4577b4ed15b70434e4f4a3889da8746f55cf90df53050d62f96db675c509c142",
  "meaning.mjs": "bfe64b6468ac14673938dff10447720d813764415661f3d511c3c5637b37ee7d",
  "meaning.test.mjs": "7b5cd55199f943d1825325471b3e5bf33e45d2ac3d5250a84706be11be2e0536",
  "package.json": "2f445ca442bf8cb70d5a65cadab51d9861b00945011b7ba62e0bfee45973ebcb",
  "passage.mjs": "038b6703c4a88ec05fc2d92c9b89d3cc38b6548b54b900a4c098fb00ae85501b",
  "passage.test.mjs": "4433c49fc518b1e3f48a4e1e667174446abe1b418ce18a5848d26e2628469987",
  "README.md": "c1c02eb3eb07c12951e00a038356078de6443d5e84f28dd8977babe5b37e64bf",
  "recall.mjs": "a0d4c3cda3010a5972f756a60a68ced8180011b523713f3586bedb732df1cb26",
  "recall.test.mjs": "516ef88d32ba538fbea6c25ca2e1c061d41b3be33fb3e4a743204c2d72c0528f",
  "receipts.mjs": "0eaadd0c82df2d8c76b257cb55ca089e3eb545ae6f5114bb7a39acfb58c15ccb",
  "receipts.test.mjs": "c28c4799dc0a269a35d7c7d6ef625e73856e315d70f8decb28069e120e749de4",
  "reconsider.mjs": "fa73a95c271342725bdd3bed0340e663600f347e509989bbc64bffa38e8f2f79",
  "reconsider.test.mjs": "5b183a6bc7ba2e054275d12d7db27bf30e6e00e8b940b1cb5db871f812a6dc40",
  "reflection.mjs": "d8a49d53ecaa4978a2b92f26c274ca094524ae9f90b2542e7f58a5ddd68f5c33",
  "reflection.test.mjs": "367f9ebbc949eb7f058ee9e6a8f81e62499d8aa5f638204a94ef9c5132b98570",
  "reread.test.mjs": "39bdc7588896cd1a346f1779c90c62e32c38af0396a8afcfc7dde452e3fb6744",
  "revisit.mjs": "3dd8f928bc0abd3bcfbbcbd1a4e94e020adf78f7f0df87c6fc53d21b5c4b4c8e",
  "routes.mjs": "feec381f4ed67ee9ef6a06b1ec5d4d1c1813b8fd819cc0cd1e5fe95ef838a15f",
  "routes.test.mjs": "d1014ff6804ed112ee833d4faa18455c5ebbda575cb59804060ebed084934391",
  "sentences.mjs": "ede3bc3551b08d28c49bde6782241311253b09a1589b5c1a65fff2eba76875c5",
  "shared.mjs": "4ae9a469bd4c343f471dae2c25c95c3b7b4e2e98e61aead83cae33baa2eb2908",
  "shortlist.mjs": "f864271f8bf092a8c3001a9e4c044ba333e9df65541bca3fcd1456ed5fafaf5b",
  "snapshots.mjs": "0a96b3609e135fc1797b0fddafc2725040dec9bb77c247183442ae1b0ba2cd9b",
  "snapshots.test.mjs": "7db47f3ab5e1c658253f815e44d3d8fcdf9692d8a1862ef8df8141e4b516b696",
  "source.mjs": "906bbc67eb1b14f0446b8f13385aa13425cb433710c0784a195fce8ec13709df",
  "source.test.mjs": "9e33c1e2bd04631f8616c3e91c35a69c96d3c0c487eb5bbed0aab08f842e366f",
  "statements.mjs": "06d9dd12e1012d0639677b3efcfa541d5b18817a68f5b7cb979c0c59be783113",
  "statements.test.mjs": "aaea3cc9c83c9d67cb8f14b87c2650a9b3b4c7d23a2fb28008df2afa10f538ca",
  "weigh.mjs": "91d5d8ca608b2035c0b9d07ca9b4d3d9f2b61b87de32ec60eb32351cb0a81abe",
  "weigh.test.mjs": "5ad719d6661f44c291cb7e971c51efd68354fd073afcc9e20f8a61c07bd6d9e5",
  "wind-story.html": "01e6cf1bbb9e2dfe13fa0c5f6ffd0717dca0303af2e6adb453681ba14a3abfd4",
  "wind.html": "76c1596b39ab0246390b6d8c59de366959ac029188e909d408b5a3804cf194c0",
  "wind.mjs": "b8af14b4e62652e23a53c0f546f0ba45f484539720e9f38bb14b85e63fa2c417",
  "windows.test.mjs": "2d9871cf24383607407b12253bbd9275b07f6b289a0d95ae02ff1e59a8d1ad7a",
  "word-vectors.mjs": "c390f524cefaf4a100bcb08731f56777595710f479352837ed894273e6ad6886",
  "wording.mjs": "f9b7b8e0cab320a86efeb5dd5cc31c66b8ba3e16a6e779031573450ed03d2a2c"
};
for(const [name,ref]of Object.entries(pins)) {
  const file=join(['demo.html','wind-story.html'].includes(name) ? join(here,'../examples') : folder,name);
  assert(!fs.lstatSync(file).isSymbolicLink()&&fs.statSync(file).isFile(),name);
  assert.equal(hash('sha256',fs.readFileSync(file)),ref,'wrong source snapshot: '+name);
}
const args=process.argv.slice(2);
assert(args.length===0||(args.length===1&&args[0]==='--check'),'usage: node verify-all.mjs [--check]');
console.log('Checked '+jobs.length+' commands, their keys, both file lists and source bytes.');
if(!args.length) {
  let i=0;
  const env={};
  for (const name of ['SYSTEMROOT','WINDIR','SystemRoot']) if (process.env[name]) env[name]=process.env[name];
  for(const [key,script,...params]of jobs) {
    const child=spawnSync(process.execPath,['--no-warnings','--permission',
      '--allow-fs-read='+here,'--allow-fs-read='+folder,join(here,script),...params],
      {cwd:here,env,windowsHide:true,timeout:180000,encoding:'utf8',maxBuffer:2*1024*1024});
    if(child.error) throw child.error;
    assert.equal(child.status,0,script+' failed\n'+String(child.stderr).slice(-600));
    const value=JSON.parse(child.stdout);
    assert.deepEqual(value,expected[key],script+' differed from '+key);
    console.log(++i+'/'+jobs.length+'   '+key+'   OK');
  }
  console.log('All outputs match.');
}
