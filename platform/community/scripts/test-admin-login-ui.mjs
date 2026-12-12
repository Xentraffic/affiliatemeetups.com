import { chromium, devices } from '/home/remi/amu-home-redesign-20261125/src/platform/community/node_modules/playwright-core/index.mjs';
const BASE=process.env.BASE||'http://127.0.0.1:4861';
const b=await chromium.launch({executablePath:'/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',args:['--no-sandbox']});
let fail=0; const ok=(c,m)=>{console.log((c?'PASS  ':'FAIL  ')+m); if(!c)fail++;};
for (const [vn,opts] of [['desktop',{viewport:{width:1280,height:900}}],['mobile',devices['iPhone 13']]]) {
  const p=await (await b.newContext(opts)).newPage();
  await p.goto(BASE+'/community?view=admin',{waitUntil:'networkidle',timeout:45000});
  await p.waitForTimeout(1200);
  const v=await p.evaluate(()=>({
    champs:[...document.querySelectorAll('#admin-login input')].map(i=>i.name),
    bouton:!!document.querySelector('#admin-email-code'),
    etat:document.querySelector('#admin-email-status')?.textContent.trim()||null,
  }));
  ok(v.champs.includes('token')&&v.champs.includes('code')&&v.champs.includes('emailCode'),
     `[${vn}] les trois champs :: ${JSON.stringify(v.champs)}`);
  ok(v.bouton, `[${vn}] le bouton « Email me a code » est là`);
  ok(/five minutes/.test(v.etat||'')&&/works once/.test(v.etat||''), `[${vn}] la ligne d'état explique la règle :: « ${(v.etat||'').slice(0,70)} »`);
  // garde : sans identifiant, on ne demande rien au serveur
  let appels=0; p.on('request',r=>{ if(/admin\/login\/email/.test(r.url())) appels++; });
  await p.click('#admin-email-code'); await p.waitForTimeout(600);
  const apres=await p.evaluate(()=>document.querySelector('#admin-email-status')?.textContent.trim()||'');
  ok(appels===0, `[${vn}] sans identifiant, aucune requête n'est envoyée :: ${appels}`);
  ok(/credential first/.test(apres), `[${vn}] et on le dit :: « ${apres.slice(0,50)} »`);
  await p.context().close();
}
await b.close();
console.log(fail===0?'\nTOUT PASSE':`\n${fail} ÉCHEC(S)`);
process.exit(fail?1:0);
